import Decimal from 'decimal.js';
import { and, eq, sql } from 'drizzle-orm';
import {
  businesses,
  businessSettings,
  chartOfAccounts,
  contacts,
  customerPaymentAllocations,
  customerPayments,
  deliveryNoteLines,
  deliveryNotes,
  posRegisters,
  posSessions,
  products,
  salesInvoiceLines,
  salesInvoicePayments,
  salesInvoices,
  salesOrderLines,
  salesOrders,
  salesQuotationLines,
  salesQuotations,
  salesReturnLines,
  salesReturns,
  stockDocuments,
  warehouses,
} from '../../db/schema.ts';
import { nextDocumentNumber, type DbTx } from './sequence.ts';
import { postJournalEntry } from './accounting-engine.ts';
import { issueFromWarehouse, receiveIntoWarehouse } from './inventory-engine.ts';
import { getAccountByCode, loadTaxRateMap } from './procurement-engine.ts';
import { writeAuditLog } from '../audit.ts';

Decimal.set({ precision: 28, rounding: Decimal.ROUND_HALF_UP });

export class SalesError extends Error {
  status: number;
  constructor(message: string, status = 400) {
    super(message);
    this.status = status;
  }
}

export function calcSalesLineTotals(
  quantity: string | number | Decimal,
  unitPrice: string | number | Decimal,
  discountPercent: string | number | Decimal,
  taxRate: string | number | Decimal,
  taxInclusive: boolean,
) {
  const qty = new Decimal(quantity);
  const price = new Decimal(unitPrice);
  const discPct = new Decimal(discountPercent || 0);
  const rate = new Decimal(taxRate || 0);

  if (qty.lte(0)) throw new SalesError('Quantity must be greater than zero.');
  if (price.isNegative()) throw new SalesError('Unit price cannot be negative.');
  if (discPct.isNegative() || discPct.gt(100)) {
    throw new SalesError('Discount percent must be between 0 and 100.');
  }

  const gross = qty.times(price).toDecimalPlaces(4);
  const discountAmount = gross.times(discPct).div(100).toDecimalPlaces(4);
  const afterDisc = gross.minus(discountAmount).toDecimalPlaces(4);

  if (taxInclusive && rate.gt(0)) {
    const divisor = new Decimal(1).plus(rate.div(100));
    const net = afterDisc.div(divisor).toDecimalPlaces(4);
    const taxAmount = afterDisc.minus(net).toDecimalPlaces(4);
    return { qty, price, discPct, rate, gross, discountAmount, net, taxAmount, total: afterDisc };
  }

  const net = afterDisc;
  const taxAmount = net.times(rate).div(100).toDecimalPlaces(4);
  const total = net.plus(taxAmount).toDecimalPlaces(4);
  return { qty, price, discPct, rate, gross, discountAmount, net, taxAmount, total };
}

function defaultAccountCodeForMethod(method: string): string {
  switch (method) {
    case 'CASH':
      return '1000';
    case 'MOBILE_MONEY':
      return '1020';
    case 'BANK_TRANSFER':
    case 'CARD':
    case 'CHEQUE':
    default:
      return '1010';
  }
}

export interface SalesLineInput {
  salesOrderLineId?: string | null;
  productId: string;
  description?: string | null;
  quantity: string | number;
  unitPrice?: string | number | null;
  discountPercent?: string | number | null;
  taxCodeId?: string | null;
}

export interface TenderPaymentInput {
  paymentMethod: 'CASH' | 'MOBILE_MONEY' | 'BANK_TRANSFER' | 'CARD' | 'CHEQUE';
  accountId?: string | null;
  amount: string | number;
  reference?: string | null;
}

/**
 * Create a Sales Quotation or Proforma Invoice.
 */
export async function createSalesQuotation(
  tx: DbTx,
  params: {
    businessId: string;
    branchId?: string | null;
    warehouseId?: string | null;
    customerId: string;
    docType: 'QUOTATION' | 'PROFORMA';
    quoteDate: string;
    validUntil?: string | null;
    taxInclusive?: boolean;
    salesRepUserId?: string | null;
    terms?: string | null;
    notes?: string | null;
    lines: SalesLineInput[];
    actorUserId: string;
    actorEmail: string;
  },
) {
  if (params.lines.length === 0) throw new SalesError('Add at least one line item.');

  const [customer] = await tx
    .select()
    .from(contacts)
    .where(and(eq(contacts.id, params.customerId), eq(contacts.businessId, params.businessId)))
    .limit(1);
  if (!customer || customer.contactType === 'SUPPLIER') {
    throw new SalesError('Select a valid customer contact.', 400);
  }

  let branchId = params.branchId ?? null;
  if (params.warehouseId) {
    const [wh] = await tx
      .select()
      .from(warehouses)
      .where(and(eq(warehouses.id, params.warehouseId), eq(warehouses.businessId, params.businessId)))
      .limit(1);
    if (!wh) throw new SalesError('Selected warehouse does not belong to this business.', 400);
    branchId = branchId ?? wh.branchId;
  }

  const taxMap = await loadTaxRateMap(
    tx,
    params.businessId,
    params.lines.map((l) => l.taxCodeId),
  );
  const taxInclusive = Boolean(params.taxInclusive);

  let subtotal = new Decimal(0);
  let totalDiscount = new Decimal(0);
  let totalTax = new Decimal(0);
  let totalAmount = new Decimal(0);

  const prepared: Array<{
    productId: string;
    description: string;
    calc: ReturnType<typeof calcSalesLineTotals>;
    taxCodeId: string | null;
  }> = [];

  for (const line of params.lines) {
    const [prod] = await tx
      .select()
      .from(products)
      .where(and(eq(products.id, line.productId), eq(products.businessId, params.businessId)))
      .limit(1);
    if (!prod) throw new SalesError('One or more products do not belong to this business.', 400);

    const effectiveTaxId = line.taxCodeId ?? prod.taxCodeId ?? null;
    const rate = effectiveTaxId ? (taxMap.get(effectiveTaxId) ?? new Decimal(0)) : new Decimal(0);
    const price = line.unitPrice !== undefined && line.unitPrice !== null ? line.unitPrice : prod.sellingPrice;
    const calc = calcSalesLineTotals(line.quantity, price, line.discountPercent ?? 0, rate, taxInclusive);

    subtotal = subtotal.plus(calc.gross);
    totalDiscount = totalDiscount.plus(calc.discountAmount);
    totalTax = totalTax.plus(calc.taxAmount);
    totalAmount = totalAmount.plus(calc.total);
    prepared.push({
      productId: prod.id,
      description: (line.description && line.description.trim()) || prod.name,
      calc,
      taxCodeId: effectiveTaxId,
    });
  }

  const seqType = params.docType === 'PROFORMA' ? 'PROFORMA' : 'QUOTATION';
  const seqPrefix = params.docType === 'PROFORMA' ? 'PI-' : 'QT-';
  const seqLabel = params.docType === 'PROFORMA' ? 'Proforma Invoice' : 'Quotation';
  const quoteNumber = await nextDocumentNumber(tx, params.businessId, seqType, seqPrefix, seqLabel);

  const [quotation] = await tx
    .insert(salesQuotations)
    .values({
      businessId: params.businessId,
      branchId,
      warehouseId: params.warehouseId ?? null,
      customerId: customer.id,
      docType: params.docType,
      quoteNumber,
      quoteDate: params.quoteDate,
      validUntil: params.validUntil ?? null,
      status: 'DRAFT',
      taxInclusive,
      subtotal: subtotal.toFixed(4),
      discountAmount: totalDiscount.toFixed(4),
      taxAmount: totalTax.toFixed(4),
      totalAmount: totalAmount.toFixed(4),
      salesRepUserId: params.salesRepUserId ?? params.actorUserId,
      terms: params.terms ?? null,
      notes: params.notes ?? null,
      createdBy: params.actorUserId,
    })
    .returning();

  for (const item of prepared) {
    await tx.insert(salesQuotationLines).values({
      quotationId: quotation.id,
      businessId: params.businessId,
      productId: item.productId,
      description: item.description,
      quantity: item.calc.qty.toFixed(6),
      unitPrice: item.calc.price.toFixed(6),
      discountPercent: item.calc.discPct.toFixed(4),
      taxCodeId: item.taxCodeId,
      taxRate: item.calc.rate.toFixed(4),
      taxAmount: item.calc.taxAmount.toFixed(4),
      lineSubtotal: item.calc.net.toFixed(4),
      lineTotal: item.calc.total.toFixed(4),
    });
  }

  await writeAuditLog(
    {
      businessId: params.businessId,
      branchId,
      userId: params.actorUserId,
      userEmail: params.actorEmail,
      module: 'sales',
      entityType: params.docType === 'PROFORMA' ? 'proforma_invoice' : 'sales_quotation',
      entityId: quotation.id,
      action: 'CREATE',
      summary: `Created ${seqLabel} ${quoteNumber} for ${customer.name} (${totalAmount.toFixed(2)})`,
      afterData: { quoteNumber, docType: params.docType, totalAmount: totalAmount.toFixed(4) },
    },
    tx,
  );

  return quotation;
}

/**
 * Convert a Quotation / Proforma into a Sales Order atomically.
 */
export async function convertQuotationToOrder(
  tx: DbTx,
  params: {
    businessId: string;
    quotationId: string;
    warehouseId: string;
    expectedDeliveryDate?: string | null;
    actorUserId: string;
    actorEmail: string;
  },
) {
  const [quote] = await tx
    .select()
    .from(salesQuotations)
    .where(and(eq(salesQuotations.id, params.quotationId), eq(salesQuotations.businessId, params.businessId)))
    .limit(1);
  if (!quote) throw new SalesError('Quotation not found.', 404);
  if (quote.status === 'CONVERTED' || quote.status === 'REJECTED') {
    throw new SalesError(`Cannot convert quotation in status "${quote.status}".`, 409);
  }

  const [wh] = await tx
    .select()
    .from(warehouses)
    .where(and(eq(warehouses.id, params.warehouseId), eq(warehouses.businessId, params.businessId)))
    .limit(1);
  if (!wh) throw new SalesError('Selected warehouse does not belong to this business.', 400);

  const lines = await tx
    .select()
    .from(salesQuotationLines)
    .where(eq(salesQuotationLines.quotationId, quote.id));

  const orderNumber = await nextDocumentNumber(tx, params.businessId, 'SALES_ORDER', 'SO-', 'Sales Order');
  const today = new Date().toISOString().slice(0, 10);

  const [order] = await tx
    .insert(salesOrders)
    .values({
      businessId: params.businessId,
      branchId: wh.branchId,
      warehouseId: wh.id,
      customerId: quote.customerId,
      quotationId: quote.id,
      orderNumber,
      orderDate: today,
      expectedDeliveryDate: params.expectedDeliveryDate ?? null,
      status: 'CONFIRMED',
      taxInclusive: quote.taxInclusive,
      subtotal: quote.subtotal,
      discountAmount: quote.discountAmount,
      taxAmount: quote.taxAmount,
      totalAmount: quote.totalAmount,
      salesRepUserId: quote.salesRepUserId ?? params.actorUserId,
      notes: `Converted from ${quote.quoteNumber}`,
      confirmedBy: params.actorUserId,
      confirmedAt: new Date(),
      createdBy: params.actorUserId,
    })
    .returning();

  for (const l of lines) {
    await tx.insert(salesOrderLines).values({
      salesOrderId: order.id,
      businessId: params.businessId,
      productId: l.productId,
      description: l.description,
      quantity: l.quantity,
      unitPrice: l.unitPrice,
      discountPercent: l.discountPercent,
      taxCodeId: l.taxCodeId,
      taxRate: l.taxRate,
      taxAmount: l.taxAmount,
      lineSubtotal: l.lineSubtotal,
      lineTotal: l.lineTotal,
    });
  }

  await tx
    .update(salesQuotations)
    .set({ status: 'CONVERTED', updatedAt: new Date() })
    .where(eq(salesQuotations.id, quote.id));

  await writeAuditLog(
    {
      businessId: params.businessId,
      branchId: wh.branchId,
      userId: params.actorUserId,
      userEmail: params.actorEmail,
      module: 'sales',
      entityType: 'sales_order',
      entityId: order.id,
      action: 'CREATE',
      summary: `Converted ${quote.quoteNumber} into Sales Order ${orderNumber}`,
      afterData: { quotationNumber: quote.quoteNumber, orderNumber, totalAmount: order.totalAmount },
    },
    tx,
  );

  return order;
}

/**
 * Create a direct Sales Order.
 */
export async function createSalesOrder(
  tx: DbTx,
  params: {
    businessId: string;
    warehouseId: string;
    customerId: string;
    orderDate: string;
    expectedDeliveryDate?: string | null;
    customerReference?: string | null;
    shippingAddress?: string | null;
    taxInclusive?: boolean;
    notes?: string | null;
    lines: SalesLineInput[];
    actorUserId: string;
    actorEmail: string;
  },
) {
  if (params.lines.length === 0) throw new SalesError('Add at least one line item.');

  const [customer] = await tx
    .select()
    .from(contacts)
    .where(and(eq(contacts.id, params.customerId), eq(contacts.businessId, params.businessId)))
    .limit(1);
  if (!customer || customer.contactType === 'SUPPLIER') {
    throw new SalesError('Select a valid customer contact.', 400);
  }

  const [wh] = await tx
    .select()
    .from(warehouses)
    .where(and(eq(warehouses.id, params.warehouseId), eq(warehouses.businessId, params.businessId)))
    .limit(1);
  if (!wh) throw new SalesError('Selected warehouse does not belong to this business.', 400);

  const taxMap = await loadTaxRateMap(
    tx,
    params.businessId,
    params.lines.map((l) => l.taxCodeId),
  );
  const taxInclusive = Boolean(params.taxInclusive);

  let subtotal = new Decimal(0);
  let totalDiscount = new Decimal(0);
  let totalTax = new Decimal(0);
  let totalAmount = new Decimal(0);

  const prepared: Array<{
    productId: string;
    description: string;
    calc: ReturnType<typeof calcSalesLineTotals>;
    taxCodeId: string | null;
  }> = [];

  for (const line of params.lines) {
    const [prod] = await tx
      .select()
      .from(products)
      .where(and(eq(products.id, line.productId), eq(products.businessId, params.businessId)))
      .limit(1);
    if (!prod) throw new SalesError('One or more products do not belong to this business.', 400);

    const effectiveTaxId = line.taxCodeId ?? prod.taxCodeId ?? null;
    const rate = effectiveTaxId ? (taxMap.get(effectiveTaxId) ?? new Decimal(0)) : new Decimal(0);
    const price = line.unitPrice !== undefined && line.unitPrice !== null ? line.unitPrice : prod.sellingPrice;
    const calc = calcSalesLineTotals(line.quantity, price, line.discountPercent ?? 0, rate, taxInclusive);

    subtotal = subtotal.plus(calc.gross);
    totalDiscount = totalDiscount.plus(calc.discountAmount);
    totalTax = totalTax.plus(calc.taxAmount);
    totalAmount = totalAmount.plus(calc.total);
    prepared.push({
      productId: prod.id,
      description: (line.description && line.description.trim()) || prod.name,
      calc,
      taxCodeId: effectiveTaxId,
    });
  }

  const orderNumber = await nextDocumentNumber(tx, params.businessId, 'SALES_ORDER', 'SO-', 'Sales Order');

  const [order] = await tx
    .insert(salesOrders)
    .values({
      businessId: params.businessId,
      branchId: wh.branchId,
      warehouseId: wh.id,
      customerId: customer.id,
      orderNumber,
      orderDate: params.orderDate,
      expectedDeliveryDate: params.expectedDeliveryDate ?? null,
      customerReference: params.customerReference ?? null,
      status: 'DRAFT',
      taxInclusive,
      subtotal: subtotal.toFixed(4),
      discountAmount: totalDiscount.toFixed(4),
      taxAmount: totalTax.toFixed(4),
      totalAmount: totalAmount.toFixed(4),
      salesRepUserId: params.actorUserId,
      shippingAddress: params.shippingAddress ?? null,
      notes: params.notes ?? null,
      createdBy: params.actorUserId,
    })
    .returning();

  for (const item of prepared) {
    await tx.insert(salesOrderLines).values({
      salesOrderId: order.id,
      businessId: params.businessId,
      productId: item.productId,
      description: item.description,
      quantity: item.calc.qty.toFixed(6),
      unitPrice: item.calc.price.toFixed(6),
      discountPercent: item.calc.discPct.toFixed(4),
      taxCodeId: item.taxCodeId,
      taxRate: item.calc.rate.toFixed(4),
      taxAmount: item.calc.taxAmount.toFixed(4),
      lineSubtotal: item.calc.net.toFixed(4),
      lineTotal: item.calc.total.toFixed(4),
    });
  }

  await writeAuditLog(
    {
      businessId: params.businessId,
      branchId: wh.branchId,
      userId: params.actorUserId,
      userEmail: params.actorEmail,
      module: 'sales',
      entityType: 'sales_order',
      entityId: order.id,
      action: 'CREATE',
      summary: `Created Sales Order ${orderNumber} for ${customer.name} (${totalAmount.toFixed(2)})`,
      afterData: { orderNumber, totalAmount: totalAmount.toFixed(4) },
    },
    tx,
  );

  return order;
}

/**
 * Post a Delivery Note (DN):
 *  - Deducts tracked stock via FIFO/WAC engine
 *  - Posts GL COGS recognition: Dr 5000 Cost of Goods Sold / Cr 1200 Merchandise Inventory
 *  - Updates Sales Order delivered quantities and status
 */
export async function postDeliveryNote(
  tx: DbTx,
  params: {
    businessId: string;
    warehouseId: string;
    customerId: string;
    salesOrderId?: string | null;
    deliveryDate: string;
    driverName?: string | null;
    vehicleNumber?: string | null;
    deliveryAddress?: string | null;
    notes?: string | null;
    lines: Array<{
      salesOrderLineId?: string | null;
      productId: string;
      quantity: string | number;
      notes?: string | null;
    }>;
    actorUserId: string;
    actorEmail: string;
  },
) {
  if (params.lines.length === 0) throw new SalesError('Add at least one product to dispatch.');

  const [biz] = await tx.select().from(businesses).where(eq(businesses.id, params.businessId)).limit(1);
  if (!biz) throw new SalesError('Business not found.', 404);
  const [settings] = await tx
    .select()
    .from(businessSettings)
    .where(eq(businessSettings.businessId, params.businessId))
    .limit(1);
  const allowNegativeStock = settings?.allowNegativeStock ?? false;
  const valuationMethod = (biz.inventoryValuationMethod === 'WEIGHTED_AVERAGE' ? 'WEIGHTED_AVERAGE' : 'FIFO') as
    | 'FIFO'
    | 'WEIGHTED_AVERAGE';

  const [wh] = await tx
    .select()
    .from(warehouses)
    .where(and(eq(warehouses.id, params.warehouseId), eq(warehouses.businessId, params.businessId)))
    .limit(1);
  if (!wh) throw new SalesError('Warehouse not found.', 400);

  const [customer] = await tx
    .select()
    .from(contacts)
    .where(and(eq(contacts.id, params.customerId), eq(contacts.businessId, params.businessId)))
    .limit(1);
  if (!customer) throw new SalesError('Customer not found.', 400);

  const deliveryNumber = await nextDocumentNumber(tx, params.businessId, 'DELIVERY_NOTE', 'DN-', 'Delivery Note');

  const [stockDoc] = await tx
    .insert(stockDocuments)
    .values({
      businessId: params.businessId,
      branchId: wh.branchId,
      warehouseId: wh.id,
      docNumber: deliveryNumber,
      docType: 'STOCK_ISSUE',
      status: 'POSTED',
      transactionDate: params.deliveryDate,
      reference: `Delivery to ${customer.name}`,
      notes: params.notes ?? null,
      totalValue: '0.0000',
      postedBy: params.actorUserId,
      createdBy: params.actorUserId,
    })
    .returning();

  const [dn] = await tx
    .insert(deliveryNotes)
    .values({
      businessId: params.businessId,
      branchId: wh.branchId,
      warehouseId: wh.id,
      customerId: customer.id,
      salesOrderId: params.salesOrderId ?? null,
      deliveryNumber,
      deliveryDate: params.deliveryDate,
      driverName: params.driverName ?? null,
      vehicleNumber: params.vehicleNumber ?? null,
      deliveryAddress: params.deliveryAddress ?? customer.address ?? null,
      status: 'POSTED',
      stockDocumentId: stockDoc.id,
      notes: params.notes ?? null,
      dispatchedBy: params.actorUserId,
    })
    .returning();

  let totalCogs = new Decimal(0);

  for (const line of params.lines) {
    const [prod] = await tx
      .select()
      .from(products)
      .where(and(eq(products.id, line.productId), eq(products.businessId, params.businessId)))
      .limit(1);
    if (!prod) throw new SalesError('Product not found.', 400);

    const qty = new Decimal(line.quantity);
    if (qty.lte(0)) throw new SalesError(`Dispatch quantity for "${prod.name}" must be greater than zero.`);

    let unitCost = new Decimal(0);
    let lineCost = new Decimal(0);

    if (prod.trackInventory && prod.productType !== 'SERVICE') {
      const issued = await issueFromWarehouse(tx, {
        businessId: params.businessId,
        warehouseId: wh.id,
        productId: prod.id,
        productName: prod.name,
        stockDocumentId: stockDoc.id,
        movementType: 'SALES_DELIVERY',
        quantity: qty,
        allowNegativeStock,
        valuationMethod,
        reference: deliveryNumber,
        actorUserId: params.actorUserId,
      });
      unitCost = issued.effectiveUnitCost;
      lineCost = issued.totalCost;
      totalCogs = totalCogs.plus(lineCost);
    }

    await tx.insert(deliveryNoteLines).values({
      deliveryNoteId: dn.id,
      businessId: params.businessId,
      salesOrderLineId: line.salesOrderLineId ?? null,
      productId: prod.id,
      quantity: qty.toFixed(6),
      unitCost: unitCost.toFixed(6),
      lineCostValue: lineCost.toFixed(4),
      notes: line.notes ?? null,
    });

    if (line.salesOrderLineId) {
      await tx.execute(
        sql`UPDATE sales_order_lines SET qty_delivered = qty_delivered + ${qty.toFixed(6)}::numeric WHERE id = ${line.salesOrderLineId} AND business_id = ${params.businessId}`,
      );
    }
  }

  let journalEntryId: string | null = null;
  if (totalCogs.gt(0)) {
    const cogsAcc = await getAccountByCode(tx, params.businessId, '5000');
    const invAcc = await getAccountByCode(tx, params.businessId, '1200');
    const je = await postJournalEntry(tx, {
      businessId: params.businessId,
      branchId: wh.branchId,
      entryDate: params.deliveryDate,
      sourceModule: 'SALES',
      sourceType: 'DELIVERY_NOTE',
      sourceId: dn.id,
      reference: deliveryNumber,
      description: `Delivery Note ${deliveryNumber} COGS — ${customer.name}`,
      actorUserId: params.actorUserId,
      actorEmail: params.actorEmail,
      lines: [
        {
          accountId: cogsAcc.id,
          contactId: customer.id,
          description: `${deliveryNumber} cost of goods sold`,
          debit: totalCogs.toFixed(4),
          credit: '0.0000',
        },
        {
          accountId: invAcc.id,
          contactId: customer.id,
          description: `${deliveryNumber} inventory dispatched`,
          debit: '0.0000',
          credit: totalCogs.toFixed(4),
        },
      ],
    });
    journalEntryId = je.id;
  }

  await tx
    .update(stockDocuments)
    .set({ totalValue: totalCogs.toFixed(4), journalEntryId })
    .where(eq(stockDocuments.id, stockDoc.id));

  const [updatedDn] = await tx
    .update(deliveryNotes)
    .set({ totalCogsValue: totalCogs.toFixed(4), journalEntryId })
    .where(eq(deliveryNotes.id, dn.id))
    .returning();

  if (params.salesOrderId) {
    const soLines = await tx
      .select()
      .from(salesOrderLines)
      .where(eq(salesOrderLines.salesOrderId, params.salesOrderId));
    const allDeliv = soLines.every((l) => new Decimal(l.qtyDelivered).gte(new Decimal(l.quantity)));
    const anyDeliv = soLines.some((l) => new Decimal(l.qtyDelivered).gt(0));
    if (anyDeliv) {
      await tx
        .update(salesOrders)
        .set({ status: allDeliv ? 'DELIVERED' : 'PARTIALLY_DELIVERED', updatedAt: new Date() })
        .where(eq(salesOrders.id, params.salesOrderId));
    }
  }

  await writeAuditLog(
    {
      businessId: params.businessId,
      branchId: wh.branchId,
      userId: params.actorUserId,
      userEmail: params.actorEmail,
      module: 'sales',
      entityType: 'delivery_note',
      entityId: dn.id,
      action: 'CREATE',
      summary: `Posted Delivery Note ${deliveryNumber} for ${customer.name} (COGS: ${totalCogs.toFixed(2)})`,
      afterData: { deliveryNumber, totalCogs: totalCogs.toFixed(4), journalEntryId },
    },
    tx,
  );

  return updatedDn;
}

/**
 * Unified transactional posting engine for BOTH Sales Invoices and POS Receipts.
 * Handles:
 *  - Idempotency protection (safe offline POS replay)
 *  - Credit limit enforcement on open AR balances
 *  - Automatic FIFO/WAC inventory deduction (skipped if deliveryNoteId already deducted)
 *  - Multi-tender split payments & change calculation
 *  - Balanced Double-Entry GL posting (Cash/Bank/MobileMoney/AR, Sales Revenue, Output VAT, COGS, Inventory)
 *  - Live POS session counter updates
 */
export async function postSalesInvoiceOrPosSale(
  tx: DbTx,
  params: {
    businessId: string;
    warehouseId: string;
    customerId?: string | null;
    salesOrderId?: string | null;
    deliveryNoteId?: string | null;
    posRegisterId?: string | null;
    posSessionId?: string | null;
    saleChannel: 'SALES' | 'POS';
    invoiceDate: string;
    dueDate?: string | null;
    taxInclusive?: boolean;
    isGiftReceipt?: boolean;
    idempotencyKey?: string | null;
    terms?: string | null;
    notes?: string | null;
    lines: SalesLineInput[];
    payments?: TenderPaymentInput[];
    actorUserId: string;
    actorEmail: string;
  },
) {
  if (params.lines.length === 0) throw new SalesError('Add at least one item to sell.');

  // Idempotency guard against duplicate posting / offline POS retry
  if (params.idempotencyKey) {
    const [existing] = await tx
      .select()
      .from(salesInvoices)
      .where(
        and(eq(salesInvoices.businessId, params.businessId), eq(salesInvoices.idempotencyKey, params.idempotencyKey)),
      )
      .limit(1);
    if (existing) {
      return { invoice: existing, deduplicated: true };
    }
  }

  const [biz] = await tx.select().from(businesses).where(eq(businesses.id, params.businessId)).limit(1);
  if (!biz) throw new SalesError('Business not found.', 404);
  const [settings] = await tx
    .select()
    .from(businessSettings)
    .where(eq(businessSettings.businessId, params.businessId))
    .limit(1);
  const allowNegativeStock = settings?.allowNegativeStock ?? false;
  const valuationMethod = (biz.inventoryValuationMethod === 'WEIGHTED_AVERAGE' ? 'WEIGHTED_AVERAGE' : 'FIFO') as
    | 'FIFO'
    | 'WEIGHTED_AVERAGE';

  const [wh] = await tx
    .select()
    .from(warehouses)
    .where(and(eq(warehouses.id, params.warehouseId), eq(warehouses.businessId, params.businessId)))
    .limit(1);
  if (!wh) throw new SalesError('Selected warehouse does not belong to this business.', 400);

  // Validate customer (optional only for paid walk-in POS sales)
  let customer: typeof contacts.$inferSelect | null = null;
  if (params.customerId) {
    const [found] = await tx
      .select()
      .from(contacts)
      .where(and(eq(contacts.id, params.customerId), eq(contacts.businessId, params.businessId)))
      .limit(1);
    if (!found || found.contactType === 'SUPPLIER') {
      throw new SalesError('Select a valid customer contact.', 400);
    }
    customer = found;
  }

  // Validate POS session if provided
  let posSession: typeof posSessions.$inferSelect | null = null;
  if (params.posSessionId) {
    const lockedSess = await tx.execute(
      sql`SELECT id, status, register_id, opening_float, cash_sales_total, non_cash_sales_total, credit_sales_total, cash_returns_total, transactions_count FROM pos_sessions WHERE id = ${params.posSessionId} AND business_id = ${params.businessId} FOR UPDATE`,
    );
    if (lockedSess.rows.length === 0) throw new SalesError('POS session not found.', 404);
    const sRow = lockedSess.rows[0] as Record<string, unknown>;
    if (String(sRow['status']) !== 'OPEN') {
      throw new SalesError('This POS session is already closed. Open a new session before checking out.', 409);
    }
    const [fullSess] = await tx.select().from(posSessions).where(eq(posSessions.id, params.posSessionId)).limit(1);
    posSession = fullSess;
  }

  // Validate Delivery Note link (prevents double stock deduction)
  let linkedDn: typeof deliveryNotes.$inferSelect | null = null;
  if (params.deliveryNoteId) {
    const [dn] = await tx
      .select()
      .from(deliveryNotes)
      .where(and(eq(deliveryNotes.id, params.deliveryNoteId), eq(deliveryNotes.businessId, params.businessId)))
      .limit(1);
    if (!dn) throw new SalesError('Delivery Note not found.', 404);
    linkedDn = dn;
  }

  const taxMap = await loadTaxRateMap(
    tx,
    params.businessId,
    params.lines.map((l) => l.taxCodeId),
  );
  const taxInclusive = params.taxInclusive ?? biz.taxInclusiveDefault;

  // Compute totals with Decimal precision
  let grossSubtotal = new Decimal(0);
  let totalDiscount = new Decimal(0);
  let netRevenue = new Decimal(0);
  let totalTax = new Decimal(0);
  let totalAmount = new Decimal(0);

  const linePrep: Array<{
    product: typeof products.$inferSelect;
    salesOrderLineId: string | null;
    description: string;
    taxCodeId: string | null;
    calc: ReturnType<typeof calcSalesLineTotals>;
  }> = [];

  for (const line of params.lines) {
    const [prod] = await tx
      .select()
      .from(products)
      .where(and(eq(products.id, line.productId), eq(products.businessId, params.businessId)))
      .limit(1);
    if (!prod) throw new SalesError('One or more products do not belong to this business.', 400);

    const effectiveTaxId = line.taxCodeId ?? prod.taxCodeId ?? null;
    const rate = effectiveTaxId ? (taxMap.get(effectiveTaxId) ?? new Decimal(0)) : new Decimal(0);
    const price = line.unitPrice !== undefined && line.unitPrice !== null ? line.unitPrice : prod.sellingPrice;
    const calc = calcSalesLineTotals(line.quantity, price, line.discountPercent ?? 0, rate, taxInclusive);

    grossSubtotal = grossSubtotal.plus(calc.gross);
    totalDiscount = totalDiscount.plus(calc.discountAmount);
    netRevenue = netRevenue.plus(calc.net);
    totalTax = totalTax.plus(calc.taxAmount);
    totalAmount = totalAmount.plus(calc.total);

    linePrep.push({
      product: prod,
      salesOrderLineId: line.salesOrderLineId ?? null,
      description: (line.description && line.description.trim()) || prod.name,
      taxCodeId: effectiveTaxId,
      calc,
    });
  }

  grossSubtotal = grossSubtotal.toDecimalPlaces(4);
  totalDiscount = totalDiscount.toDecimalPlaces(4);
  netRevenue = netRevenue.toDecimalPlaces(4);
  totalTax = totalTax.toDecimalPlaces(4);
  totalAmount = totalAmount.toDecimalPlaces(4);

  // Validate tender payments & compute applied amount, balanceDue, and changeGiven
  const rawPayments = params.payments ?? [];
  let totalTendered = new Decimal(0);
  let remainingToApply = totalAmount;
  let cashApplied = new Decimal(0);
  let nonCashApplied = new Decimal(0);

  const resolvedPayments: Array<{
    paymentMethod: TenderPaymentInput['paymentMethod'];
    accountId: string;
    tendered: Decimal;
    applied: Decimal;
    reference: string | null;
  }> = [];

  for (const p of rawPayments) {
    const amt = new Decimal(p.amount || 0).toDecimalPlaces(4);
    if (amt.lte(0)) continue;
    totalTendered = totalTendered.plus(amt);

    let accountId = p.accountId ?? null;
    if (accountId) {
      const [acc] = await tx
        .select({ id: chartOfAccounts.id })
        .from(chartOfAccounts)
        .where(and(eq(chartOfAccounts.id, accountId), eq(chartOfAccounts.businessId, params.businessId)))
        .limit(1);
      if (!acc) throw new SalesError('Selected payment account does not belong to this business.', 400);
    } else {
      const acc = await getAccountByCode(tx, params.businessId, defaultAccountCodeForMethod(p.paymentMethod));
      accountId = acc.id;
    }

    const applied = Decimal.min(remainingToApply, amt).toDecimalPlaces(4);
    remainingToApply = remainingToApply.minus(applied).toDecimalPlaces(4);
    if (p.paymentMethod === 'CASH') cashApplied = cashApplied.plus(applied);
    else nonCashApplied = nonCashApplied.plus(applied);

    resolvedPayments.push({
      paymentMethod: p.paymentMethod,
      accountId,
      tendered: amt,
      applied,
      reference: p.reference ?? null,
    });
  }

  const amountPaid = totalAmount.minus(remainingToApply).toDecimalPlaces(4);
  const balanceDue = remainingToApply;
  const changeGiven = Decimal.max(0, totalTendered.minus(totalAmount)).toDecimalPlaces(4);

  if (balanceDue.gt(0) && !customer) {
    throw new SalesError('Select a customer account for credit or partially paid sales.', 400);
  }

  // Enforce customer credit limit on credit balance
  if (balanceDue.gt(0) && customer) {
    const creditLimit = new Decimal(customer.creditLimit || '0');
    if (creditLimit.gt(0)) {
      const balRes = await tx.execute(
        sql`SELECT COALESCE(SUM(balance_due), 0)::text AS open_ar FROM sales_invoices WHERE business_id = ${params.businessId} AND customer_id = ${customer.id} AND status <> 'VOIDED'`,
      );
      const currentAr = new Decimal((balRes.rows[0] as { open_ar: string })?.open_ar ?? '0');
      const projected = currentAr.plus(balanceDue);
      if (projected.gt(creditLimit)) {
        throw new SalesError(
          `Credit limit exceeded for "${customer.name}". Limit: ${creditLimit.toFixed(2)}, Open Balance: ${currentAr.toFixed(2)}, New Invoice Due: ${balanceDue.toFixed(2)}.`,
          409,
        );
      }
    }
  }

  const seqType = params.saleChannel === 'POS' ? 'POS_RECEIPT' : 'SALES_INVOICE';
  const seqPrefix = params.saleChannel === 'POS' ? 'RCP-' : 'INV-';
  const seqLabel = params.saleChannel === 'POS' ? 'POS Receipt' : 'Sales Invoice';
  const invoiceNumber = await nextDocumentNumber(tx, params.businessId, seqType, seqPrefix, seqLabel);

  const dueDate =
    params.dueDate ||
    (() => {
      const d = new Date(`${params.invoiceDate}T00:00:00Z`);
      d.setUTCDate(d.getUTCDate() + (balanceDue.gt(0) && customer ? customer.paymentTermsDays || 30 : 0));
      return d.toISOString().slice(0, 10);
    })();

  // Create stock document & deduct inventory if not already delivered on a DN
  let stockDocumentId: string | null = linkedDn?.stockDocumentId ?? null;
  let totalCogs = new Decimal(linkedDn?.totalCogsValue ?? '0');
  const lineCosts: Array<{ unitCost: Decimal; cogsAmount: Decimal }> = [];

  if (!linkedDn) {
    const hasStockItems = linePrep.some((l) => l.product.trackInventory && l.product.productType !== 'SERVICE');
    if (hasStockItems) {
      const [sd] = await tx
        .insert(stockDocuments)
        .values({
          businessId: params.businessId,
          branchId: wh.branchId,
          warehouseId: wh.id,
          docNumber: invoiceNumber,
          docType: 'STOCK_ISSUE',
          status: 'POSTED',
          transactionDate: params.invoiceDate,
          reference: `${params.saleChannel} ${invoiceNumber}`,
          totalValue: '0.0000',
          postedBy: params.actorUserId,
          createdBy: params.actorUserId,
        })
        .returning();
      stockDocumentId = sd.id;
    }

    totalCogs = new Decimal(0);
    for (const item of linePrep) {
      if (item.product.trackInventory && item.product.productType !== 'SERVICE' && stockDocumentId) {
        const issued = await issueFromWarehouse(tx, {
          businessId: params.businessId,
          warehouseId: wh.id,
          productId: item.product.id,
          productName: item.product.name,
          stockDocumentId,
          movementType: params.saleChannel === 'POS' ? 'POS_SALE' : 'SALES_INVOICE',
          quantity: item.calc.qty,
          allowNegativeStock,
          valuationMethod,
          reference: invoiceNumber,
          actorUserId: params.actorUserId,
        });
        totalCogs = totalCogs.plus(issued.totalCost);
        lineCosts.push({ unitCost: issued.effectiveUnitCost, cogsAmount: issued.totalCost });
      } else {
        lineCosts.push({ unitCost: new Decimal(0), cogsAmount: new Decimal(0) });
      }
    }
  } else {
    for (let i = 0; i < linePrep.length; i++) {
      lineCosts.push({ unitCost: new Decimal(0), cogsAmount: new Decimal(0) });
    }
  }

  // Build balanced GL Journal Entry
  const revAcc = await getAccountByCode(tx, params.businessId, '4000');
  const vatOutAcc = await getAccountByCode(tx, params.businessId, '2100');
  const arAcc = await getAccountByCode(tx, params.businessId, '1100');
  const jLines: Array<{ accountId: string; contactId: string | null; description: string; debit: string; credit: string }> = [];

  for (const pay of resolvedPayments) {
    if (pay.applied.gt(0)) {
      jLines.push({
        accountId: pay.accountId,
        contactId: customer?.id ?? null,
        description: `${invoiceNumber} ${pay.paymentMethod}${pay.reference ? ` (${pay.reference})` : ''}`,
        debit: pay.applied.toFixed(4),
        credit: '0.0000',
      });
    }
  }

  if (balanceDue.gt(0)) {
    jLines.push({
      accountId: arAcc.id,
      contactId: customer?.id ?? null,
      description: `${invoiceNumber} credit sale receivable — ${customer?.name ?? ''}`,
      debit: balanceDue.toFixed(4),
      credit: '0.0000',
    });
  }

  if (netRevenue.gt(0)) {
    jLines.push({
      accountId: revAcc.id,
      contactId: customer?.id ?? null,
      description: `${invoiceNumber} sales revenue`,
      debit: '0.0000',
      credit: netRevenue.toFixed(4),
    });
  }

  if (totalTax.gt(0)) {
    jLines.push({
      accountId: vatOutAcc.id,
      contactId: customer?.id ?? null,
      description: `${invoiceNumber} Output VAT`,
      debit: '0.0000',
      credit: totalTax.toFixed(4),
    });
  }

  if (!linkedDn && totalCogs.gt(0)) {
    const cogsAcc = await getAccountByCode(tx, params.businessId, '5000');
    const invAcc = await getAccountByCode(tx, params.businessId, '1200');
    jLines.push(
      {
        accountId: cogsAcc.id,
        contactId: customer?.id ?? null,
        description: `${invoiceNumber} cost of goods sold`,
        debit: totalCogs.toFixed(4),
        credit: '0.0000',
      },
      {
        accountId: invAcc.id,
        contactId: customer?.id ?? null,
        description: `${invoiceNumber} inventory issued`,
        debit: '0.0000',
        credit: totalCogs.toFixed(4),
      },
    );
  }

  const je = await postJournalEntry(tx, {
    businessId: params.businessId,
    branchId: wh.branchId,
    entryDate: params.invoiceDate,
    sourceModule: params.saleChannel,
    sourceType: params.saleChannel === 'POS' ? 'POS_RECEIPT' : 'SALES_INVOICE',
    reference: invoiceNumber,
    description: `${seqLabel} ${invoiceNumber} — ${customer?.name ?? 'Walk-in Customer'}`,
    idempotencyKey: params.idempotencyKey ? `JE:${params.idempotencyKey}` : null,
    actorUserId: params.actorUserId,
    actorEmail: params.actorEmail,
    lines: jLines,
  });

  if (!linkedDn && stockDocumentId) {
    await tx
      .update(stockDocuments)
      .set({ totalValue: totalCogs.toFixed(4), journalEntryId: je.id })
      .where(eq(stockDocuments.id, stockDocumentId));
  }

  const paymentType = balanceDue.eq(0) ? 'CASH' : amountPaid.eq(0) ? 'CREDIT' : 'MIXED';
  const status = balanceDue.eq(0) ? 'PAID' : amountPaid.eq(0) ? 'POSTED' : 'PARTIALLY_PAID';
  const qrPayload =
    settings?.enableInvoiceQrCodes !== false
      ? `MUTAMARK|TIN:${biz.tinNumber ?? 'N/A'}|DOC:${invoiceNumber}|DATE:${params.invoiceDate}|TOTAL:${totalAmount.toFixed(2)}|VAT:${totalTax.toFixed(2)}|CURR:${biz.baseCurrency}`
      : null;

  const [invoice] = await tx
    .insert(salesInvoices)
    .values({
      businessId: params.businessId,
      branchId: wh.branchId,
      warehouseId: wh.id,
      customerId: customer?.id ?? null,
      customerNameSnapshot: customer?.name ?? 'Walk-in Customer',
      salesOrderId: params.salesOrderId ?? linkedDn?.salesOrderId ?? null,
      deliveryNoteId: linkedDn?.id ?? null,
      posRegisterId: params.posRegisterId ?? posSession?.registerId ?? null,
      posSessionId: posSession?.id ?? null,
      invoiceNumber,
      saleChannel: params.saleChannel,
      paymentType,
      invoiceDate: params.invoiceDate,
      dueDate,
      status,
      taxInclusive,
      subtotal: grossSubtotal.toFixed(4),
      discountAmount: totalDiscount.toFixed(4),
      taxAmount: totalTax.toFixed(4),
      totalAmount: totalAmount.toFixed(4),
      totalCogs: totalCogs.toFixed(4),
      amountPaid: amountPaid.toFixed(4),
      balanceDue: balanceDue.toFixed(4),
      amountTendered: totalTendered.toFixed(4),
      changeGiven: changeGiven.toFixed(4),
      isGiftReceipt: Boolean(params.isGiftReceipt),
      qrPayload,
      idempotencyKey: params.idempotencyKey ?? null,
      salesRepUserId: params.actorUserId,
      stockDocumentId,
      journalEntryId: je.id,
      terms: params.terms ?? null,
      notes: params.notes ?? null,
      createdBy: params.actorUserId,
    })
    .returning();

  for (let i = 0; i < linePrep.length; i++) {
    const item = linePrep[i];
    const cost = lineCosts[i];
    await tx.insert(salesInvoiceLines).values({
      invoiceId: invoice.id,
      businessId: params.businessId,
      salesOrderLineId: item.salesOrderLineId,
      productId: item.product.id,
      description: item.description,
      quantity: item.calc.qty.toFixed(6),
      unitPrice: item.calc.price.toFixed(6),
      discountPercent: item.calc.discPct.toFixed(4),
      taxCodeId: item.taxCodeId,
      taxRate: item.calc.rate.toFixed(4),
      taxAmount: item.calc.taxAmount.toFixed(4),
      lineSubtotal: item.calc.net.toFixed(4),
      lineTotal: item.calc.total.toFixed(4),
      unitCost: cost.unitCost.toFixed(6),
      cogsAmount: cost.cogsAmount.toFixed(4),
    });

    if (item.salesOrderLineId) {
      await tx.execute(
        sql`UPDATE sales_order_lines SET qty_invoiced = qty_invoiced + ${item.calc.qty.toFixed(6)}::numeric WHERE id = ${item.salesOrderLineId} AND business_id = ${params.businessId}`,
      );
    }
  }

  for (const pay of resolvedPayments) {
    if (pay.applied.gt(0)) {
      await tx.insert(salesInvoicePayments).values({
        invoiceId: invoice.id,
        businessId: params.businessId,
        paymentMethod: pay.paymentMethod,
        accountId: pay.accountId,
        amount: pay.applied.toFixed(4),
        reference: pay.reference,
      });
    }
  }

  // Update linked DN / SO statuses
  if (linkedDn) {
    await tx
      .update(deliveryNotes)
      .set({ status: 'INVOICED' })
      .where(eq(deliveryNotes.id, linkedDn.id));
  }
  const soId = params.salesOrderId ?? linkedDn?.salesOrderId;
  if (soId) {
    const soLines = await tx
      .select()
      .from(salesOrderLines)
      .where(eq(salesOrderLines.salesOrderId, soId));
    if (soLines.length > 0 && soLines.every((l) => new Decimal(l.qtyInvoiced).gte(new Decimal(l.quantity)))) {
      await tx
        .update(salesOrders)
        .set({ status: 'INVOICED', updatedAt: new Date() })
        .where(eq(salesOrders.id, soId));
    }
  }

  // Update live POS session totals
  if (posSession) {
    const newCash = new Decimal(posSession.cashSalesTotal).plus(cashApplied).toDecimalPlaces(4);
    const newNonCash = new Decimal(posSession.nonCashSalesTotal).plus(nonCashApplied).toDecimalPlaces(4);
    const newCredit = new Decimal(posSession.creditSalesTotal).plus(balanceDue).toDecimalPlaces(4);
    const newExpected = new Decimal(posSession.openingFloat)
      .plus(newCash)
      .minus(new Decimal(posSession.cashReturnsTotal))
      .toDecimalPlaces(4);
    await tx
      .update(posSessions)
      .set({
        cashSalesTotal: newCash.toFixed(4),
        nonCashSalesTotal: newNonCash.toFixed(4),
        creditSalesTotal: newCredit.toFixed(4),
        expectedClosingCash: newExpected.toFixed(4),
        transactionsCount: posSession.transactionsCount + 1,
      })
      .where(eq(posSessions.id, posSession.id));
  }

  await writeAuditLog(
    {
      businessId: params.businessId,
      branchId: wh.branchId,
      userId: params.actorUserId,
      userEmail: params.actorEmail,
      module: params.saleChannel === 'POS' ? 'pos' : 'sales',
      entityType: params.saleChannel === 'POS' ? 'pos_receipt' : 'sales_invoice',
      entityId: invoice.id,
      action: 'CREATE',
      summary: `Posted ${seqLabel} ${invoiceNumber} for ${invoice.customerNameSnapshot} — Total ${totalAmount.toFixed(2)}`,
      afterData: {
        invoiceNumber,
        saleChannel: params.saleChannel,
        totalAmount: totalAmount.toFixed(4),
        amountPaid: amountPaid.toFixed(4),
        balanceDue: balanceDue.toFixed(4),
        journalEntryId: je.id,
      },
    },
    tx,
  );

  return { invoice, deduplicated: false };
}

/**
 * Post a Sales Return / Credit Note (CN):
 *  - Optional restock into warehouse via FIFO/WAC engine
 *  - Reverses Sales Revenue (4100), Output VAT (2100), and COGS/Inventory if restocked
 *  - Reduces invoice balanceDue (CREDIT_ACCOUNT) or refunds cash/bank/mobile money
 */
export async function postSalesReturn(
  tx: DbTx,
  params: {
    businessId: string;
    warehouseId: string;
    salesInvoiceId: string;
    posSessionId?: string | null;
    returnDate: string;
    reason: string;
    restock: boolean;
    refundMethod: 'CREDIT_ACCOUNT' | 'CASH' | 'MOBILE_MONEY' | 'BANK_TRANSFER';
    lines: Array<{
      productId: string;
      quantity: string | number;
      unitPrice: string | number;
      unitCost?: string | number;
      taxCodeId?: string | null;
      notes?: string | null;
    }>;
    actorUserId: string;
    actorEmail: string;
  },
) {
  if (params.lines.length === 0) throw new SalesError('Add at least one item to return.');

  const [inv] = await tx
    .select()
    .from(salesInvoices)
    .where(and(eq(salesInvoices.id, params.salesInvoiceId), eq(salesInvoices.businessId, params.businessId)))
    .limit(1);
  if (!inv) throw new SalesError('Referenced sales invoice not found.', 404);

  if (params.refundMethod === 'CREDIT_ACCOUNT' && !inv.customerId) {
    throw new SalesError('Walk-in cash sales must be refunded via Cash, Mobile Money, or Bank Transfer.', 400);
  }

  const [wh] = await tx
    .select()
    .from(warehouses)
    .where(and(eq(warehouses.id, params.warehouseId), eq(warehouses.businessId, params.businessId)))
    .limit(1);
  if (!wh) throw new SalesError('Warehouse not found.', 400);

  const taxMap = await loadTaxRateMap(
    tx,
    params.businessId,
    params.lines.map((l) => l.taxCodeId),
  );

  const returnNumber = await nextDocumentNumber(tx, params.businessId, 'CREDIT_NOTE', 'CN-', 'Credit Note / Sales Return');

  let stockDocumentId: string | null = null;
  if (params.restock) {
    const [sd] = await tx
      .insert(stockDocuments)
      .values({
        businessId: params.businessId,
        branchId: wh.branchId,
        warehouseId: wh.id,
        docNumber: returnNumber,
        docType: 'GOODS_RECEIPT',
        status: 'POSTED',
        transactionDate: params.returnDate,
        reference: `Return of ${inv.invoiceNumber}`,
        notes: params.reason,
        totalValue: '0.0000',
        postedBy: params.actorUserId,
        createdBy: params.actorUserId,
      })
      .returning();
    stockDocumentId = sd.id;
  }

  const [ret] = await tx
    .insert(salesReturns)
    .values({
      businessId: params.businessId,
      branchId: wh.branchId,
      warehouseId: wh.id,
      customerId: inv.customerId,
      salesInvoiceId: inv.id,
      posSessionId: params.posSessionId ?? null,
      returnNumber,
      returnDate: params.returnDate,
      reason: params.reason,
      restock: params.restock,
      refundMethod: params.refundMethod,
      status: 'POSTED',
      stockDocumentId,
      createdBy: params.actorUserId,
    })
    .returning();

  let netSubtotal = new Decimal(0);
  let totalTax = new Decimal(0);
  let totalCredit = new Decimal(0);
  let totalRestockedCost = new Decimal(0);

  for (const line of params.lines) {
    const [prod] = await tx
      .select()
      .from(products)
      .where(and(eq(products.id, line.productId), eq(products.businessId, params.businessId)))
      .limit(1);
    if (!prod) throw new SalesError('Product not found.', 400);

    const rate = line.taxCodeId ? (taxMap.get(line.taxCodeId) ?? new Decimal(0)) : new Decimal(0);
    const calc = calcSalesLineTotals(line.quantity, line.unitPrice, 0, rate, inv.taxInclusive);
    netSubtotal = netSubtotal.plus(calc.net);
    totalTax = totalTax.plus(calc.taxAmount);
    totalCredit = totalCredit.plus(calc.total);

    const unitCost = new Decimal(line.unitCost !== undefined ? line.unitCost : prod.costPrice || '0');
    if (params.restock && prod.trackInventory && prod.productType !== 'SERVICE' && stockDocumentId) {
      const rec = await receiveIntoWarehouse(tx, {
        businessId: params.businessId,
        warehouseId: wh.id,
        productId: prod.id,
        stockDocumentId,
        movementType: 'SALES_RETURN',
        quantity: calc.qty,
        unitCost,
        reference: returnNumber,
        actorUserId: params.actorUserId,
      });
      totalRestockedCost = totalRestockedCost.plus(rec.totalCost);
    }

    await tx.insert(salesReturnLines).values({
      returnId: ret.id,
      businessId: params.businessId,
      productId: prod.id,
      quantity: calc.qty.toFixed(6),
      unitPrice: calc.price.toFixed(6),
      unitCost: unitCost.toFixed(6),
      taxCodeId: line.taxCodeId ?? null,
      taxRate: calc.rate.toFixed(4),
      taxAmount: calc.taxAmount.toFixed(4),
      lineTotal: calc.total.toFixed(4),
      notes: line.notes ?? null,
    });
  }

  const retAcc = await getAccountByCode(tx, params.businessId, '4100');
  const vatOutAcc = await getAccountByCode(tx, params.businessId, '2100');
  const creditAccCode =
    params.refundMethod === 'CREDIT_ACCOUNT' ? '1100' : defaultAccountCodeForMethod(params.refundMethod);
  const settleAcc = await getAccountByCode(tx, params.businessId, creditAccCode);

  const jLines: Array<{ accountId: string; contactId: string | null; description: string; debit: string; credit: string }> = [
    {
      accountId: retAcc.id,
      contactId: inv.customerId,
      description: `${returnNumber} sales return allowance`,
      debit: netSubtotal.toFixed(4),
      credit: '0.0000',
    },
  ];
  if (totalTax.gt(0)) {
    jLines.push({
      accountId: vatOutAcc.id,
      contactId: inv.customerId,
      description: `${returnNumber} Output VAT reversal`,
      debit: totalTax.toFixed(4),
      credit: '0.0000',
    });
  }
  jLines.push({
    accountId: settleAcc.id,
    contactId: inv.customerId,
    description: `${returnNumber} refund / credit (${params.refundMethod})`,
    debit: '0.0000',
    credit: totalCredit.toFixed(4),
  });

  if (totalRestockedCost.gt(0)) {
    const invAcc = await getAccountByCode(tx, params.businessId, '1200');
    const cogsAcc = await getAccountByCode(tx, params.businessId, '5000');
    jLines.push(
      {
        accountId: invAcc.id,
        contactId: inv.customerId,
        description: `${returnNumber} inventory restocked`,
        debit: totalRestockedCost.toFixed(4),
        credit: '0.0000',
      },
      {
        accountId: cogsAcc.id,
        contactId: inv.customerId,
        description: `${returnNumber} COGS reversal`,
        debit: '0.0000',
        credit: totalRestockedCost.toFixed(4),
      },
    );
  }

  const je = await postJournalEntry(tx, {
    businessId: params.businessId,
    branchId: wh.branchId,
    entryDate: params.returnDate,
    sourceModule: 'SALES',
    sourceType: 'SALES_RETURN',
    sourceId: ret.id,
    reference: returnNumber,
    description: `Credit Note ${returnNumber} against ${inv.invoiceNumber}`,
    actorUserId: params.actorUserId,
    actorEmail: params.actorEmail,
    lines: jLines,
  });

  if (stockDocumentId) {
    await tx
      .update(stockDocuments)
      .set({ totalValue: totalRestockedCost.toFixed(4), journalEntryId: je.id })
      .where(eq(stockDocuments.id, stockDocumentId));
  }

  const [updatedRet] = await tx
    .update(salesReturns)
    .set({
      subtotal: netSubtotal.toFixed(4),
      taxAmount: totalTax.toFixed(4),
      totalAmount: totalCredit.toFixed(4),
      totalRestockedCost: totalRestockedCost.toFixed(4),
      journalEntryId: je.id,
    })
    .where(eq(salesReturns.id, ret.id))
    .returning();

  // Reduce invoice balanceDue when credited to customer account
  if (params.refundMethod === 'CREDIT_ACCOUNT') {
    const locked = await tx.execute(
      sql`SELECT id, balance_due FROM sales_invoices WHERE id = ${inv.id} AND business_id = ${params.businessId} FOR UPDATE`,
    );
    if (locked.rows.length > 0) {
      const bal = new Decimal((locked.rows[0] as { balance_due: string }).balance_due);
      const apply = Decimal.min(bal, totalCredit);
      const newBal = bal.minus(apply).toDecimalPlaces(4);
      await tx
        .update(salesInvoices)
        .set({ balanceDue: newBal.toFixed(4), status: newBal.eq(0) ? 'PAID' : 'PARTIALLY_PAID' })
        .where(eq(salesInvoices.id, inv.id));
    }
  } else if (params.refundMethod === 'CASH' && params.posSessionId) {
    await tx.execute(
      sql`UPDATE pos_sessions SET cash_returns_total = cash_returns_total + ${totalCredit.toFixed(4)}::numeric, expected_closing_cash = opening_float + cash_sales_total - (cash_returns_total + ${totalCredit.toFixed(4)}::numeric) WHERE id = ${params.posSessionId} AND business_id = ${params.businessId}`,
    );
  }

  await writeAuditLog(
    {
      businessId: params.businessId,
      branchId: wh.branchId,
      userId: params.actorUserId,
      userEmail: params.actorEmail,
      module: 'sales',
      entityType: 'sales_return',
      entityId: ret.id,
      action: 'CREATE',
      summary: `Posted Credit Note ${returnNumber} against ${inv.invoiceNumber} (${totalCredit.toFixed(2)})`,
      afterData: { returnNumber, totalAmount: totalCredit.toFixed(4), restock: params.restock },
    },
    tx,
  );

  return updatedRet;
}

/**
 * Post a Customer Payment Receipt Voucher (RV) and allocate across open invoices.
 * GL Entry: Dr Cash/Bank/Mobile Money / Cr 1100 Accounts Receivable
 */
export async function postCustomerPayment(
  tx: DbTx,
  params: {
    businessId: string;
    branchId?: string | null;
    customerId: string;
    paymentDate: string;
    paymentMethod: 'BANK_TRANSFER' | 'CASH' | 'MOBILE_MONEY' | 'CARD' | 'CHEQUE';
    depositAccountId?: string | null;
    reference?: string | null;
    notes?: string | null;
    allocations: Array<{ invoiceId: string; amount: string | number }>;
    actorUserId: string;
    actorEmail: string;
  },
) {
  if (params.allocations.length === 0) {
    throw new SalesError('Allocate the receipt to at least one open customer invoice.');
  }

  const [customer] = await tx
    .select()
    .from(contacts)
    .where(and(eq(contacts.id, params.customerId), eq(contacts.businessId, params.businessId)))
    .limit(1);
  if (!customer) throw new SalesError('Customer not found.', 400);

  let depositAccId = params.depositAccountId ?? null;
  if (!depositAccId) {
    const acc = await getAccountByCode(tx, params.businessId, defaultAccountCodeForMethod(params.paymentMethod));
    depositAccId = acc.id;
  } else {
    const [acc] = await tx
      .select({ id: chartOfAccounts.id })
      .from(chartOfAccounts)
      .where(and(eq(chartOfAccounts.id, depositAccId), eq(chartOfAccounts.businessId, params.businessId)))
      .limit(1);
    if (!acc) throw new SalesError('Selected deposit account does not belong to this business.', 400);
  }

  let totalReceived = new Decimal(0);
  const validatedAllocs: Array<{
    invoiceId: string;
    amount: Decimal;
    newPaid: Decimal;
    newBal: Decimal;
  }> = [];

  for (const alloc of params.allocations) {
    const amt = new Decimal(alloc.amount || 0).toDecimalPlaces(4);
    if (amt.lte(0)) continue;

    const locked = await tx.execute(
      sql`SELECT id, invoice_number, customer_id, amount_paid, balance_due FROM sales_invoices WHERE id = ${alloc.invoiceId} AND business_id = ${params.businessId} FOR UPDATE`,
    );
    if (locked.rows.length === 0) throw new SalesError('Sales invoice not found.', 404);
    const row = locked.rows[0] as {
      id: string;
      invoice_number: string;
      customer_id: string | null;
      amount_paid: string;
      balance_due: string;
    };
    if (row.customer_id !== customer.id) {
      throw new SalesError(`Invoice ${row.invoice_number} belongs to a different customer.`, 400);
    }
    const bal = new Decimal(row.balance_due);
    if (amt.gt(bal)) {
      throw new SalesError(
        `Allocation (${amt.toFixed(2)}) exceeds balance due (${bal.toFixed(2)}) on ${row.invoice_number}.`,
        409,
      );
    }

    totalReceived = totalReceived.plus(amt);
    validatedAllocs.push({
      invoiceId: row.id,
      amount: amt,
      newPaid: new Decimal(row.amount_paid).plus(amt).toDecimalPlaces(4),
      newBal: bal.minus(amt).toDecimalPlaces(4),
    });
  }

  if (totalReceived.lte(0)) {
    throw new SalesError('Receipt amount must be greater than zero.');
  }

  const receiptNumber = await nextDocumentNumber(tx, params.businessId, 'RECEIPT_VOUCHER', 'RV-', 'Receipt Voucher');
  const arAcc = await getAccountByCode(tx, params.businessId, '1100');

  const je = await postJournalEntry(tx, {
    businessId: params.businessId,
    branchId: params.branchId ?? null,
    entryDate: params.paymentDate,
    sourceModule: 'SALES',
    sourceType: 'CUSTOMER_PAYMENT',
    reference: receiptNumber,
    description: `Customer Receipt ${receiptNumber} (${params.paymentMethod}) — ${customer.name}`,
    actorUserId: params.actorUserId,
    actorEmail: params.actorEmail,
    lines: [
      {
        accountId: depositAccId,
        contactId: customer.id,
        description: `${receiptNumber} ${params.paymentMethod}${params.reference ? ` (${params.reference})` : ''}`,
        debit: totalReceived.toFixed(4),
        credit: '0.0000',
      },
      {
        accountId: arAcc.id,
        contactId: customer.id,
        description: `${receiptNumber} AR settlement`,
        debit: '0.0000',
        credit: totalReceived.toFixed(4),
      },
    ],
  });

  const [payment] = await tx
    .insert(customerPayments)
    .values({
      businessId: params.businessId,
      branchId: params.branchId ?? null,
      customerId: customer.id,
      receiptNumber,
      paymentDate: params.paymentDate,
      paymentMethod: params.paymentMethod,
      depositAccountId: depositAccId,
      reference: params.reference ?? null,
      amount: totalReceived.toFixed(4),
      notes: params.notes ?? null,
      status: 'POSTED',
      journalEntryId: je.id,
      createdBy: params.actorUserId,
    })
    .returning();

  for (const va of validatedAllocs) {
    await tx.insert(customerPaymentAllocations).values({
      paymentId: payment.id,
      businessId: params.businessId,
      invoiceId: va.invoiceId,
      allocatedAmount: va.amount.toFixed(4),
    });
    await tx
      .update(salesInvoices)
      .set({
        amountPaid: va.newPaid.toFixed(4),
        balanceDue: va.newBal.toFixed(4),
        status: va.newBal.eq(0) ? 'PAID' : 'PARTIALLY_PAID',
      })
      .where(eq(salesInvoices.id, va.invoiceId));
  }

  await writeAuditLog(
    {
      businessId: params.businessId,
      branchId: params.branchId ?? null,
      userId: params.actorUserId,
      userEmail: params.actorEmail,
      module: 'sales',
      entityType: 'customer_payment',
      entityId: payment.id,
      action: 'PAY',
      summary: `Posted Receipt Voucher ${receiptNumber} from ${customer.name} (${totalReceived.toFixed(2)})`,
      afterData: { receiptNumber, amount: totalReceived.toFixed(4), journalEntryId: je.id },
    },
    tx,
  );

  return payment;
}

/**
 * Open a POS register shift session.
 */
export async function openPosSession(
  tx: DbTx,
  params: {
    businessId: string;
    registerId: string;
    openingFloat: string | number;
    openingNotes?: string | null;
    actorUserId: string;
    actorEmail: string;
  },
) {
  const [reg] = await tx
    .select()
    .from(posRegisters)
    .where(and(eq(posRegisters.id, params.registerId), eq(posRegisters.businessId, params.businessId)))
    .limit(1);
  if (!reg) throw new SalesError('POS register not found.', 404);
  if (!reg.isActive) throw new SalesError('This POS register is inactive.', 409);

  const [existingOpen] = await tx
    .select()
    .from(posSessions)
    .where(and(eq(posSessions.registerId, reg.id), eq(posSessions.status, 'OPEN')))
    .limit(1);
  if (existingOpen) {
    throw new SalesError(`Register "${reg.name}" already has open session ${existingOpen.sessionNumber}.`, 409);
  }

  const openingFloat = new Decimal(params.openingFloat || 0).toDecimalPlaces(4);
  if (openingFloat.isNegative()) throw new SalesError('Opening float cannot be negative.');

  const sessionNumber = await nextDocumentNumber(tx, params.businessId, 'POS_SESSION', 'SES-', 'POS Session', {
    padding: 4,
    includeYear: true,
    resetFrequency: 'YEARLY',
  });

  const [session] = await tx
    .insert(posSessions)
    .values({
      businessId: params.businessId,
      branchId: reg.branchId,
      registerId: reg.id,
      cashierUserId: params.actorUserId,
      sessionNumber,
      status: 'OPEN',
      openingFloat: openingFloat.toFixed(4),
      expectedClosingCash: openingFloat.toFixed(4),
      openingNotes: params.openingNotes ?? null,
    })
    .returning();

  await writeAuditLog(
    {
      businessId: params.businessId,
      branchId: reg.branchId,
      userId: params.actorUserId,
      userEmail: params.actorEmail,
      module: 'pos',
      entityType: 'pos_session',
      entityId: session.id,
      action: 'CREATE',
      summary: `Opened POS session ${sessionNumber} on ${reg.name} (Float: ${openingFloat.toFixed(2)})`,
      afterData: { sessionNumber, registerId: reg.id, openingFloat: openingFloat.toFixed(4) },
    },
    tx,
  );

  return session;
}

/**
 * Close a POS register shift session and generate an immutable Z-Report number.
 */
export async function closePosSession(
  tx: DbTx,
  params: {
    businessId: string;
    sessionId: string;
    countedClosingCash: string | number;
    denominationBreakdown?: Record<string, number> | null;
    closingNotes?: string | null;
    actorUserId: string;
    actorEmail: string;
  },
) {
  const locked = await tx.execute(
    sql`SELECT id, status FROM pos_sessions WHERE id = ${params.sessionId} AND business_id = ${params.businessId} FOR UPDATE`,
  );
  if (locked.rows.length === 0) throw new SalesError('POS session not found.', 404);
  if (String((locked.rows[0] as { status: string }).status) !== 'OPEN') {
    throw new SalesError('This POS session is already closed.', 409);
  }

  const [sess] = await tx.select().from(posSessions).where(eq(posSessions.id, params.sessionId)).limit(1);
  const counted = new Decimal(params.countedClosingCash || 0).toDecimalPlaces(4);
  if (counted.isNegative()) throw new SalesError('Counted closing cash cannot be negative.');

  const expected = new Decimal(sess.openingFloat)
    .plus(new Decimal(sess.cashSalesTotal))
    .minus(new Decimal(sess.cashReturnsTotal))
    .toDecimalPlaces(4);
  const variance = counted.minus(expected).toDecimalPlaces(4);
  const zReportNumber = await nextDocumentNumber(tx, params.businessId, 'POS_Z_REPORT', 'Z-', 'POS Z-Report', {
    padding: 4,
    includeYear: true,
    resetFrequency: 'YEARLY',
  });

  const [closed] = await tx
    .update(posSessions)
    .set({
      status: 'CLOSED',
      closedAt: new Date(),
      closedBy: params.actorUserId,
      zReportNumber,
      expectedClosingCash: expected.toFixed(4),
      countedClosingCash: counted.toFixed(4),
      variance: variance.toFixed(4),
      denominationBreakdown: params.denominationBreakdown ?? null,
      closingNotes: params.closingNotes ?? null,
    })
    .where(eq(posSessions.id, sess.id))
    .returning();

  await writeAuditLog(
    {
      businessId: params.businessId,
      branchId: sess.branchId,
      userId: params.actorUserId,
      userEmail: params.actorEmail,
      module: 'pos',
      entityType: 'pos_session',
      entityId: sess.id,
      action: 'UPDATE',
      summary: `Closed POS session ${sess.sessionNumber} (Z-Report: ${zReportNumber}, Variance: ${variance.toFixed(2)})`,
      afterData: {
        sessionNumber: sess.sessionNumber,
        zReportNumber,
        expectedClosingCash: expected.toFixed(4),
        countedClosingCash: counted.toFixed(4),
        variance: variance.toFixed(4),
      },
    },
    tx,
  );

  return closed;
}
