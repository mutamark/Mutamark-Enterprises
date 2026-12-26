import Decimal from 'decimal.js';
import { and, eq, inArray, sql } from 'drizzle-orm';
import {
  businesses,
  businessSettings,
  chartOfAccounts,
  contacts,
  goodsReceivedNoteLines,
  goodsReceivedNotes,
  procurementPolicies,
  products,
  purchaseOrderLines,
  purchaseOrders,
  purchaseRequisitions,
  purchaseReturnLines,
  purchaseReturns,
  rfqs,
  stockDocuments,
  supplierEvaluations,
  supplierInvoiceLines,
  supplierInvoices,
  supplierPaymentAllocations,
  supplierPayments,
  supplierQuotations,
  taxCodes,
  warehouses,
} from '../../db/schema.ts';
import { nextDocumentNumber, type DbTx } from './sequence.ts';
import { postJournalEntry } from './accounting-engine.ts';
import { issueFromWarehouse, receiveIntoWarehouse } from './inventory-engine.ts';
import { writeAuditLog } from '../audit.ts';

Decimal.set({ precision: 28, rounding: Decimal.ROUND_HALF_UP });

export class ProcurementError extends Error {
  status: number;
  constructor(message: string, status = 400) {
    super(message);
    this.status = status;
  }
}

export async function ensureProcurementPolicy(tx: DbTx, businessId: string) {
  await tx.insert(procurementPolicies).values({ businessId }).onConflictDoNothing();
  const [policy] = await tx
    .select()
    .from(procurementPolicies)
    .where(eq(procurementPolicies.businessId, businessId))
    .limit(1);
  return policy;
}

export async function getAccountByCode(tx: DbTx, businessId: string, code: string) {
  const [acc] = await tx
    .select()
    .from(chartOfAccounts)
    .where(and(eq(chartOfAccounts.businessId, businessId), eq(chartOfAccounts.code, code)))
    .limit(1);
  if (!acc) {
    throw new ProcurementError(`Required ledger account "${code}" is missing from the Chart of Accounts.`, 409);
  }
  return acc;
}

export function calcLineTotals(
  quantity: string | number | Decimal,
  unitPrice: string | number | Decimal,
  discountPercent: string | number | Decimal,
  taxRate: string | number | Decimal,
) {
  const qty = new Decimal(quantity);
  const price = new Decimal(unitPrice);
  const discPct = new Decimal(discountPercent || 0);
  const rate = new Decimal(taxRate || 0);

  if (qty.lte(0)) throw new ProcurementError('Quantity must be greater than zero.');
  if (price.isNegative()) throw new ProcurementError('Unit price cannot be negative.');
  if (discPct.isNegative() || discPct.gt(100)) throw new ProcurementError('Discount percent must be between 0 and 100.');

  const gross = qty.times(price).toDecimalPlaces(4);
  const discountAmount = gross.times(discPct).div(100).toDecimalPlaces(4);
  const net = gross.minus(discountAmount).toDecimalPlaces(4);
  const taxAmount = net.times(rate).div(100).toDecimalPlaces(4);
  const total = net.plus(taxAmount).toDecimalPlaces(4);

  return { qty, price, discPct, rate, gross, discountAmount, net, taxAmount, total };
}

export async function loadTaxRateMap(tx: DbTx, businessId: string, taxCodeIds: Array<string | null | undefined>) {
  const ids = [...new Set(taxCodeIds.filter((v): v is string => Boolean(v)))];
  if (ids.length === 0) return new Map<string, Decimal>();
  const rows = await tx
    .select({ id: taxCodes.id, rate: taxCodes.rate })
    .from(taxCodes)
    .where(and(eq(taxCodes.businessId, businessId), inArray(taxCodes.id, ids)));
  if (rows.length !== ids.length) {
    throw new ProcurementError('One or more tax codes do not belong to this business.', 400);
  }
  return new Map(rows.map((r) => [r.id, new Decimal(r.rate)]));
}

/**
 * Converts an awarded supplier quotation into a DRAFT Purchase Order atomically.
 */
export async function awardQuotationAndCreatePo(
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
    .from(supplierQuotations)
    .where(and(eq(supplierQuotations.id, params.quotationId), eq(supplierQuotations.businessId, params.businessId)))
    .limit(1);
  if (!quote) throw new ProcurementError('Supplier quotation not found.', 404);

  const [rfq] = await tx
    .select()
    .from(rfqs)
    .where(and(eq(rfqs.id, quote.rfqId), eq(rfqs.businessId, params.businessId)))
    .limit(1);
  if (!rfq) throw new ProcurementError('Parent RFQ not found.', 404);
  if (rfq.status === 'AWARDED') throw new ProcurementError('This RFQ has already been awarded.', 409);

  const policy = await ensureProcurementPolicy(tx, params.businessId);
  if (policy.requireQuotationComparison) {
    const qCountRes = await tx.execute(
      sql`SELECT count(*)::int AS cnt FROM supplier_quotations WHERE rfq_id = ${rfq.id} AND business_id = ${params.businessId}`,
    );
    const cnt = Number((qCountRes.rows[0] as { cnt: number })?.cnt ?? 0);
    if (cnt < policy.minQuotationsRequired) {
      throw new ProcurementError(
        `Procurement policy requires at least ${policy.minQuotationsRequired} supplier quotation(s) before awarding.`,
        409,
      );
    }
  }

  const [wh] = await tx
    .select()
    .from(warehouses)
    .where(and(eq(warehouses.id, params.warehouseId), eq(warehouses.businessId, params.businessId)))
    .limit(1);
  if (!wh) throw new ProcurementError('Warehouse not found for this business.', 400);

  // Mark winner selected, others rejected
  await tx
    .update(supplierQuotations)
    .set({ status: 'REJECTED' })
    .where(and(eq(supplierQuotations.rfqId, rfq.id), eq(supplierQuotations.businessId, params.businessId)));
  await tx
    .update(supplierQuotations)
    .set({ status: 'SELECTED' })
    .where(eq(supplierQuotations.id, quote.id));
  await tx
    .update(rfqs)
    .set({ status: 'AWARDED', awardedQuoteId: quote.id, updatedAt: new Date() })
    .where(eq(rfqs.id, rfq.id));

  if (rfq.requisitionId) {
    await tx
      .update(purchaseRequisitions)
      .set({ status: 'CONVERTED', updatedAt: new Date() })
      .where(eq(purchaseRequisitions.id, rfq.requisitionId));
  }

  const quoteLines = await tx.execute(
    sql`SELECT * FROM supplier_quotation_lines WHERE quotation_id = ${quote.id} AND business_id = ${params.businessId}`,
  );
  const poNumber = await nextDocumentNumber(tx, params.businessId, 'PURCHASE_ORDER', 'PO-', 'Purchase Order');
  const today = new Date().toISOString().slice(0, 10);

  const [po] = await tx
    .insert(purchaseOrders)
    .values({
      businessId: params.businessId,
      branchId: wh.branchId,
      warehouseId: wh.id,
      supplierId: quote.supplierId,
      requisitionId: rfq.requisitionId,
      rfqId: rfq.id,
      quotationId: quote.id,
      poNumber,
      orderDate: today,
      expectedDeliveryDate: params.expectedDeliveryDate ?? null,
      status: 'DRAFT',
      subtotal: quote.subtotal,
      discountAmount: quote.discountAmount,
      taxAmount: quote.taxAmount,
      totalAmount: quote.totalAmount,
      paymentTermsDays: quote.paymentTermsDays,
      notes: `Generated from RFQ ${rfq.rfqNumber} / Quote ${quote.quoteNumber}`,
      createdBy: params.actorUserId,
    })
    .returning();

  for (const r of quoteLines.rows as Array<Record<string, unknown>>) {
    await tx.insert(purchaseOrderLines).values({
      purchaseOrderId: po.id,
      businessId: params.businessId,
      productId: String(r['product_id']),
      description: String(r['description']),
      quantity: String(r['quantity']),
      bonusQuantity: String(r['bonus_quantity'] ?? '0.000000'),
      unitPrice: String(r['unit_price']),
      discountPercent: String(r['discount_percent'] ?? '0.0000'),
      taxCodeId: r['tax_code_id'] ? String(r['tax_code_id']) : null,
      taxRate: String(r['tax_rate'] ?? '0.0000'),
      taxAmount: String(r['tax_amount'] ?? '0.0000'),
      lineTotal: String(r['line_total']),
    });
  }

  await writeAuditLog(
    {
      businessId: params.businessId,
      branchId: wh.branchId,
      userId: params.actorUserId,
      userEmail: params.actorEmail,
      module: 'procurement',
      entityType: 'purchase_order',
      entityId: po.id,
      action: 'CREATE',
      summary: `Awarded quote ${quote.quoteNumber} on ${rfq.rfqNumber} and created PO ${poNumber}`,
      afterData: { rfqNumber: rfq.rfqNumber, quoteNumber: quote.quoteNumber, poNumber, totalAmount: po.totalAmount },
    },
    tx,
  );

  return po;
}

/**
 * Posts a Goods Received Note (GRN):
 *  - Receives tracked inventory into warehouse via FIFO/WAC engine (bonus qty at 0 cost)
 *  - Creates stock_document & balanced GL entry (Dr 1200 Inventory / Cr 1210 GRNI)
 *  - Updates PO line qtyReceived and PO status (PARTIALLY_RECEIVED / RECEIVED)
 *  - Records optional supplier evaluation ratings
 */
export async function postGrn(
  tx: DbTx,
  params: {
    businessId: string;
    warehouseId: string;
    supplierId: string;
    purchaseOrderId?: string | null;
    receivedDate: string;
    deliveryNoteRef?: string | null;
    onTimeRating?: number | null;
    qualityRating?: number | null;
    notes?: string | null;
    lines: Array<{
      purchaseOrderLineId?: string | null;
      productId: string;
      receivedQty: string | number;
      bonusQty?: string | number;
      unitCost: string | number;
      batchNumber?: string | null;
      expiryDate?: string | null;
      notes?: string | null;
    }>;
    actorUserId: string;
    actorEmail: string;
  },
) {
  if (params.lines.length === 0) throw new ProcurementError('Add at least one item line to receive.');

  const policy = await ensureProcurementPolicy(tx, params.businessId);
  if (policy.requirePoForGrn && !params.purchaseOrderId) {
    throw new ProcurementError('Procurement policy requires an approved Purchase Order before receiving goods.', 409);
  }

  const [wh] = await tx
    .select()
    .from(warehouses)
    .where(and(eq(warehouses.id, params.warehouseId), eq(warehouses.businessId, params.businessId)))
    .limit(1);
  if (!wh) throw new ProcurementError('Warehouse not found for this business.', 400);

  const [sup] = await tx
    .select()
    .from(contacts)
    .where(and(eq(contacts.id, params.supplierId), eq(contacts.businessId, params.businessId)))
    .limit(1);
  if (!sup || sup.contactType === 'CUSTOMER') {
    throw new ProcurementError('Select a valid supplier contact.', 400);
  }

  let po: typeof purchaseOrders.$inferSelect | null = null;
  if (params.purchaseOrderId) {
    const [foundPo] = await tx
      .select()
      .from(purchaseOrders)
      .where(and(eq(purchaseOrders.id, params.purchaseOrderId), eq(purchaseOrders.businessId, params.businessId)))
      .limit(1);
    if (!foundPo) throw new ProcurementError('Purchase Order not found.', 404);
    if (!['APPROVED', 'PARTIALLY_RECEIVED'].includes(foundPo.status)) {
      throw new ProcurementError(`Cannot receive goods against PO in status "${foundPo.status}".`, 409);
    }
    po = foundPo;
  }

  const grnNumber = await nextDocumentNumber(tx, params.businessId, 'GRN', 'GRN-', 'Goods Received Note');

  const [stockDoc] = await tx
    .insert(stockDocuments)
    .values({
      businessId: params.businessId,
      branchId: wh.branchId,
      warehouseId: wh.id,
      docNumber: grnNumber,
      docType: 'GOODS_RECEIPT',
      status: 'POSTED',
      transactionDate: params.receivedDate,
      reference: po ? po.poNumber : params.deliveryNoteRef ?? null,
      notes: params.notes ?? `Supplier GRN from ${sup.name}`,
      totalValue: '0.0000',
      postedBy: params.actorUserId,
      createdBy: params.actorUserId,
    })
    .returning();

  const [grn] = await tx
    .insert(goodsReceivedNotes)
    .values({
      businessId: params.businessId,
      branchId: wh.branchId,
      warehouseId: wh.id,
      supplierId: sup.id,
      purchaseOrderId: po?.id ?? null,
      grnNumber,
      receivedDate: params.receivedDate,
      deliveryNoteRef: params.deliveryNoteRef ?? null,
      status: 'POSTED',
      subtotalValue: '0.0000',
      stockDocumentId: stockDoc.id,
      onTimeRating: params.onTimeRating ?? null,
      qualityRating: params.qualityRating ?? null,
      notes: params.notes ?? null,
      receivedBy: params.actorUserId,
    })
    .returning();

  let totalValue = new Decimal(0);
  let totalInventoryValue = new Decimal(0);

  for (const line of params.lines) {
    const [prod] = await tx
      .select()
      .from(products)
      .where(and(eq(products.id, line.productId), eq(products.businessId, params.businessId)))
      .limit(1);
    if (!prod) throw new ProcurementError('One or more products do not belong to this business.', 400);

    const recQty = new Decimal(line.receivedQty || 0);
    const bonusQty = new Decimal(line.bonusQty || 0);
    const uCost = new Decimal(line.unitCost || 0);
    if (recQty.isNegative() || bonusQty.isNegative() || (recQty.eq(0) && bonusQty.eq(0))) {
      throw new ProcurementError(`Receive quantity for "${prod.name}" must be greater than zero.`);
    }
    if (uCost.isNegative()) {
      throw new ProcurementError(`Unit cost for "${prod.name}" cannot be negative.`);
    }

    let orderedQty = new Decimal(0);
    if (line.purchaseOrderLineId) {
      const [poLine] = await tx
        .select()
        .from(purchaseOrderLines)
        .where(
          and(
            eq(purchaseOrderLines.id, line.purchaseOrderLineId),
            eq(purchaseOrderLines.businessId, params.businessId),
          ),
        )
        .limit(1);
      if (poLine) {
        orderedQty = new Decimal(poLine.quantity);
        const newQtyRec = new Decimal(poLine.qtyReceived).plus(recQty);
        await tx
          .update(purchaseOrderLines)
          .set({ qtyReceived: newQtyRec.toFixed(6) })
          .where(eq(purchaseOrderLines.id, poLine.id));
      }
    }

    const lineValue = recQty.times(uCost).toDecimalPlaces(4);
    totalValue = totalValue.plus(lineValue);

    if (prod.trackInventory) {
      if (recQty.gt(0)) {
        const res = await receiveIntoWarehouse(tx, {
          businessId: params.businessId,
          warehouseId: wh.id,
          productId: prod.id,
          stockDocumentId: stockDoc.id,
          movementType: 'GOODS_RECEIPT',
          quantity: recQty,
          unitCost: uCost,
          batchNumber: line.batchNumber ?? null,
          expiryDate: line.expiryDate ?? null,
          reference: grnNumber,
          actorUserId: params.actorUserId,
        });
        totalInventoryValue = totalInventoryValue.plus(res.totalCost);
      }
      // Bonus/free items enter inventory at 0.0000 cost to preserve FIFO valuation accuracy
      if (bonusQty.gt(0)) {
        await receiveIntoWarehouse(tx, {
          businessId: params.businessId,
          warehouseId: wh.id,
          productId: prod.id,
          stockDocumentId: stockDoc.id,
          movementType: 'GOODS_RECEIPT_BONUS',
          quantity: bonusQty,
          unitCost: new Decimal(0),
          batchNumber: line.batchNumber ?? null,
          expiryDate: line.expiryDate ?? null,
          reference: `${grnNumber} (Bonus)`,
          actorUserId: params.actorUserId,
        });
      }

      if (uCost.gt(0)) {
        await tx
          .update(products)
          .set({ costPrice: uCost.toDecimalPlaces(4).toFixed(4), updatedAt: new Date() })
          .where(eq(products.id, prod.id));
      }
    }

    await tx.insert(goodsReceivedNoteLines).values({
      grnId: grn.id,
      businessId: params.businessId,
      purchaseOrderLineId: line.purchaseOrderLineId ?? null,
      productId: prod.id,
      orderedQty: orderedQty.toFixed(6),
      receivedQty: recQty.toFixed(6),
      bonusQty: bonusQty.toFixed(6),
      unitCost: uCost.toFixed(6),
      lineValue: lineValue.toFixed(4),
      batchNumber: line.batchNumber ?? null,
      expiryDate: line.expiryDate ?? null,
      notes: line.notes ?? null,
    });
  }

  // Post GL Entry: Dr 1200 Merchandise Inventory / Cr 1210 GRNI
  let journalEntryId: string | null = null;
  if (totalInventoryValue.gt(0)) {
    const invAcc = await getAccountByCode(tx, params.businessId, '1200');
    const grniAcc = await getAccountByCode(tx, params.businessId, '1210');
    const je = await postJournalEntry(tx, {
      businessId: params.businessId,
      branchId: wh.branchId,
      entryDate: params.receivedDate,
      sourceModule: 'PROCUREMENT',
      sourceType: 'GRN',
      sourceId: grn.id,
      reference: grnNumber,
      description: `Goods Received ${grnNumber} from ${sup.name}${po ? ` (${po.poNumber})` : ''}`,
      actorUserId: params.actorUserId,
      actorEmail: params.actorEmail,
      lines: [
        {
          accountId: invAcc.id,
          contactId: sup.id,
          description: `${grnNumber} inventory receipt`,
          debit: totalInventoryValue.toFixed(4),
          credit: '0.0000',
        },
        {
          accountId: grniAcc.id,
          contactId: sup.id,
          description: `${grnNumber} GRNI clearing`,
          debit: '0.0000',
          credit: totalInventoryValue.toFixed(4),
        },
      ],
    });
    journalEntryId = je.id;
  }

  await tx
    .update(stockDocuments)
    .set({ totalValue: totalInventoryValue.toFixed(4), journalEntryId })
    .where(eq(stockDocuments.id, stockDoc.id));

  const [updatedGrn] = await tx
    .update(goodsReceivedNotes)
    .set({ subtotalValue: totalValue.toFixed(4), journalEntryId })
    .where(eq(goodsReceivedNotes.id, grn.id))
    .returning();

  // Update PO status based on received vs ordered
  if (po) {
    const poLines = await tx
      .select()
      .from(purchaseOrderLines)
      .where(eq(purchaseOrderLines.purchaseOrderId, po.id));
    const allReceived = poLines.every((l) => new Decimal(l.qtyReceived).gte(new Decimal(l.quantity)));
    const anyReceived = poLines.some((l) => new Decimal(l.qtyReceived).gt(0));
    const nextStatus = allReceived ? 'RECEIVED' : anyReceived ? 'PARTIALLY_RECEIVED' : po.status;
    await tx
      .update(purchaseOrders)
      .set({ status: nextStatus, updatedAt: new Date() })
      .where(eq(purchaseOrders.id, po.id));
  }

  // Record supplier evaluation if ratings provided
  if (params.onTimeRating && params.qualityRating) {
    const priceScore = 4;
    const overall = new Decimal(params.onTimeRating).plus(params.qualityRating).plus(priceScore).div(3);
    await tx.insert(supplierEvaluations).values({
      businessId: params.businessId,
      supplierId: sup.id,
      grnId: grn.id,
      evaluationDate: params.receivedDate,
      onTimeScore: params.onTimeRating,
      qualityScore: params.qualityRating,
      priceScore,
      overallScore: overall.toFixed(2),
      comments: `Auto-recorded on ${grnNumber}`,
      evaluatedBy: params.actorUserId,
    });
  }

  await writeAuditLog(
    {
      businessId: params.businessId,
      branchId: wh.branchId,
      userId: params.actorUserId,
      userEmail: params.actorEmail,
      module: 'procurement',
      entityType: 'grn',
      entityId: grn.id,
      action: 'CREATE',
      summary: `Posted GRN ${grnNumber} from ${sup.name} (Value: ${totalValue.toFixed(2)})`,
      afterData: { grnNumber, totalValue: totalValue.toFixed(4), journalEntryId },
    },
    tx,
  );

  return updatedGrn;
}

/**
 * Posts a Supplier Invoice with automatic 3-Way Matching (PO vs GRN vs Invoice)
 * and balanced GL entry:
 *   - GRN-linked: Dr 1210 GRNI (at GRN value) + Dr/Cr 5000 Variance + Dr 1300 Input VAT / Cr 2000 AP
 *   - Direct (non-GRN): Dr 6000 Operating Expense + Dr 1300 Input VAT / Cr 2000 AP
 */
export async function postSupplierInvoice(
  tx: DbTx,
  params: {
    businessId: string;
    branchId?: string | null;
    supplierId: string;
    purchaseOrderId?: string | null;
    grnId?: string | null;
    supplierInvoiceRef: string;
    invoiceDate: string;
    dueDate: string;
    overrideVariance?: boolean;
    notes?: string | null;
    lines: Array<{
      purchaseOrderLineId?: string | null;
      grnLineId?: string | null;
      productId?: string | null;
      description: string;
      quantity: string | number;
      unitPrice: string | number;
      discountPercent?: string | number;
      taxCodeId?: string | null;
    }>;
    actorUserId: string;
    actorEmail: string;
  },
) {
  if (params.lines.length === 0) throw new ProcurementError('Add at least one invoice line.');

  const [sup] = await tx
    .select()
    .from(contacts)
    .where(and(eq(contacts.id, params.supplierId), eq(contacts.businessId, params.businessId)))
    .limit(1);
  if (!sup || sup.contactType === 'CUSTOMER') {
    throw new ProcurementError('Select a valid supplier contact.', 400);
  }

  const [settings] = await tx
    .select()
    .from(businessSettings)
    .where(eq(businessSettings.businessId, params.businessId))
    .limit(1);
  const policy = await ensureProcurementPolicy(tx, params.businessId);
  const tolPct = new Decimal(policy.threeWayMatchTolerancePercent || '1');

  const taxMap = await loadTaxRateMap(
    tx,
    params.businessId,
    params.lines.map((l) => l.taxCodeId),
  );

  // Load GRN & PO lines for 3-Way Match verification
  const grnLineMap = new Map<string, typeof goodsReceivedNoteLines.$inferSelect>();
  const poLineMap = new Map<string, typeof purchaseOrderLines.$inferSelect>();
  if (params.grnId) {
    const gLines = await tx
      .select()
      .from(goodsReceivedNoteLines)
      .where(and(eq(goodsReceivedNoteLines.grnId, params.grnId), eq(goodsReceivedNoteLines.businessId, params.businessId)));
    for (const g of gLines) grnLineMap.set(g.id, g);
  }
  if (params.purchaseOrderId) {
    const pLines = await tx
      .select()
      .from(purchaseOrderLines)
      .where(and(eq(purchaseOrderLines.purchaseOrderId, params.purchaseOrderId), eq(purchaseOrderLines.businessId, params.businessId)));
    for (const p of pLines) poLineMap.set(p.id, p);
  }

  let subtotal = new Decimal(0);
  let totalDiscount = new Decimal(0);
  let totalTax = new Decimal(0);
  let totalAmount = new Decimal(0);
  let grniClearTotal = new Decimal(0);
  let hasVariance = false;
  const varianceNotes: string[] = [];

  const computedLines = params.lines.map((line) => {
    const rate = line.taxCodeId ? (taxMap.get(line.taxCodeId) ?? new Decimal(0)) : new Decimal(0);
    const calc = calcLineTotals(line.quantity, line.unitPrice, line.discountPercent ?? 0, rate);
    subtotal = subtotal.plus(calc.gross);
    totalDiscount = totalDiscount.plus(calc.discountAmount);
    totalTax = totalTax.plus(calc.taxAmount);
    totalAmount = totalAmount.plus(calc.total);

    let matchFlag: 'OK' | 'QTY_VARIANCE' | 'PRICE_VARIANCE' | 'BOTH_VARIANCE' | 'DIRECT' = 'DIRECT';
    const gLine = line.grnLineId ? grnLineMap.get(line.grnLineId) : undefined;
    const pLine = line.purchaseOrderLineId ? poLineMap.get(line.purchaseOrderLineId) : undefined;

    if (params.grnId && gLine) {
      const grnQty = new Decimal(gLine.receivedQty);
      const grnCost = new Decimal(gLine.unitCost);
      const qtyDiff = calc.qty.gt(grnQty);
      const refPrice = pLine ? new Decimal(pLine.unitPrice) : grnCost;
      const allowedDiff = refPrice.times(tolPct).div(100);
      const priceDiff = calc.price.minus(refPrice).abs().gt(allowedDiff);

      if (qtyDiff && priceDiff) {
        matchFlag = 'BOTH_VARIANCE';
        hasVariance = true;
        varianceNotes.push(`${line.description}: qty ${calc.qty.toFixed(2)} > GRN ${grnQty.toFixed(2)} & price variance`);
      } else if (qtyDiff) {
        matchFlag = 'QTY_VARIANCE';
        hasVariance = true;
        varianceNotes.push(`${line.description}: billed qty ${calc.qty.toFixed(2)} > received qty ${grnQty.toFixed(2)}`);
      } else if (priceDiff) {
        matchFlag = 'PRICE_VARIANCE';
        hasVariance = true;
        varianceNotes.push(`${line.description}: price ${calc.price.toFixed(2)} vs PO ${refPrice.toFixed(2)} (> ${tolPct.toFixed(1)}% tol)`);
      } else {
        matchFlag = 'OK';
      }
      grniClearTotal = grniClearTotal.plus(calc.qty.times(grnCost).toDecimalPlaces(4));
    } else if (params.grnId) {
      grniClearTotal = grniClearTotal.plus(calc.net);
      matchFlag = 'OK';
    }

    return { line, calc, matchFlag };
  });

  if (settings?.requireThreeWayMatching && hasVariance && !params.overrideVariance) {
    throw new ProcurementError(
      `3-Way Match failed: ${varianceNotes.join('; ')}. Resolve quantities/prices or explicitly override with approval.`,
      409,
    );
  }

  const invoiceNumber = await nextDocumentNumber(tx, params.businessId, 'SUPPLIER_INVOICE', 'SINV-', 'Supplier Invoice');
  const matchStatus = params.grnId ? (hasVariance ? (params.overrideVariance ? 'BYPASSED' : 'VARIANCE') : 'MATCHED') : 'DIRECT';
  const netSubtotal = subtotal.minus(totalDiscount).toDecimalPlaces(4);

  // Build balanced journal lines
  const apAcc = await getAccountByCode(tx, params.businessId, '2000');
  const vatInAcc = await getAccountByCode(tx, params.businessId, '1300');
  const jLines: Array<{ accountId: string; contactId: string; description: string; debit: string; credit: string }> = [];

  if (params.grnId) {
    const grniAcc = await getAccountByCode(tx, params.businessId, '1210');
    const cogsAcc = await getAccountByCode(tx, params.businessId, '5000');
    if (grniClearTotal.gt(0)) {
      jLines.push({
        accountId: grniAcc.id,
        contactId: sup.id,
        description: `${invoiceNumber} GRNI clearing`,
        debit: grniClearTotal.toFixed(4),
        credit: '0.0000',
      });
    }
    const priceVariance = netSubtotal.minus(grniClearTotal).toDecimalPlaces(4);
    if (priceVariance.gt(0)) {
      jLines.push({
        accountId: cogsAcc.id,
        contactId: sup.id,
        description: `${invoiceNumber} purchase price variance`,
        debit: priceVariance.toFixed(4),
        credit: '0.0000',
      });
    } else if (priceVariance.lt(0)) {
      jLines.push({
        accountId: cogsAcc.id,
        contactId: sup.id,
        description: `${invoiceNumber} favorable price variance`,
        debit: '0.0000',
        credit: priceVariance.abs().toFixed(4),
      });
    }
  } else {
    const expAcc = await getAccountByCode(tx, params.businessId, '6000');
    if (netSubtotal.gt(0)) {
      jLines.push({
        accountId: expAcc.id,
        contactId: sup.id,
        description: `${invoiceNumber} direct supplier bill`,
        debit: netSubtotal.toFixed(4),
        credit: '0.0000',
      });
    }
  }

  if (totalTax.gt(0)) {
    jLines.push({
      accountId: vatInAcc.id,
      contactId: sup.id,
      description: `${invoiceNumber} Input VAT`,
      debit: totalTax.toFixed(4),
      credit: '0.0000',
    });
  }

  jLines.push({
    accountId: apAcc.id,
    contactId: sup.id,
    description: `${invoiceNumber} (${params.supplierInvoiceRef}) — ${sup.name}`,
    debit: '0.0000',
    credit: totalAmount.toFixed(4),
  });

  const je = await postJournalEntry(tx, {
    businessId: params.businessId,
    branchId: params.branchId ?? null,
    entryDate: params.invoiceDate,
    sourceModule: 'PROCUREMENT',
    sourceType: 'SUPPLIER_INVOICE',
    reference: invoiceNumber,
    description: `Supplier Invoice ${invoiceNumber} (${params.supplierInvoiceRef}) — ${sup.name}`,
    actorUserId: params.actorUserId,
    actorEmail: params.actorEmail,
    lines: jLines,
  });

  const [inv] = await tx
    .insert(supplierInvoices)
    .values({
      businessId: params.businessId,
      branchId: params.branchId ?? null,
      supplierId: sup.id,
      purchaseOrderId: params.purchaseOrderId ?? null,
      grnId: params.grnId ?? null,
      invoiceNumber,
      supplierInvoiceRef: params.supplierInvoiceRef,
      invoiceDate: params.invoiceDate,
      dueDate: params.dueDate,
      status: 'POSTED',
      matchStatus,
      matchSummary: varianceNotes.length > 0 ? varianceNotes.join('; ') : params.grnId ? '3-Way Match Passed' : 'Direct Bill',
      subtotal: subtotal.toFixed(4),
      discountAmount: totalDiscount.toFixed(4),
      taxAmount: totalTax.toFixed(4),
      totalAmount: totalAmount.toFixed(4),
      amountPaid: '0.0000',
      balanceDue: totalAmount.toFixed(4),
      journalEntryId: je.id,
      notes: params.notes ?? null,
      createdBy: params.actorUserId,
    })
    .returning();

  for (const item of computedLines) {
    await tx.insert(supplierInvoiceLines).values({
      invoiceId: inv.id,
      businessId: params.businessId,
      purchaseOrderLineId: item.line.purchaseOrderLineId ?? null,
      grnLineId: item.line.grnLineId ?? null,
      productId: item.line.productId ?? null,
      description: item.line.description,
      quantity: item.calc.qty.toFixed(6),
      unitPrice: item.calc.price.toFixed(6),
      discountPercent: item.calc.discPct.toFixed(4),
      taxCodeId: item.line.taxCodeId ?? null,
      taxRate: item.calc.rate.toFixed(4),
      taxAmount: item.calc.taxAmount.toFixed(4),
      lineSubtotal: item.calc.net.toFixed(4),
      lineTotal: item.calc.total.toFixed(4),
      matchFlag: item.matchFlag,
    });

    if (item.line.purchaseOrderLineId) {
      await tx.execute(
        sql`UPDATE purchase_order_lines SET qty_billed = qty_billed + ${item.calc.qty.toFixed(6)}::numeric WHERE id = ${item.line.purchaseOrderLineId}`,
      );
    }
  }

  if (params.grnId) {
    await tx
      .update(goodsReceivedNotes)
      .set({ status: 'INVOICED' })
      .where(and(eq(goodsReceivedNotes.id, params.grnId), eq(goodsReceivedNotes.businessId, params.businessId)));
  }

  await writeAuditLog(
    {
      businessId: params.businessId,
      branchId: params.branchId ?? null,
      userId: params.actorUserId,
      userEmail: params.actorEmail,
      module: 'procurement',
      entityType: 'supplier_invoice',
      entityId: inv.id,
      action: 'CREATE',
      summary: `Posted Supplier Invoice ${invoiceNumber} (${matchStatus}) for ${sup.name} — Total ${totalAmount.toFixed(2)}`,
      afterData: { invoiceNumber, matchStatus, totalAmount: totalAmount.toFixed(4), journalEntryId: je.id },
    },
    tx,
  );

  return inv;
}

/**
 * Posts a Purchase Return / Debit Note:
 *  - Issues returned stock out of warehouse using FIFO/WAC
 *  - Posts Dr 2000 AP / Cr 1200 Inventory (+ Cr/Dr 5000 if unit cost differs) + Cr 1300 Input VAT
 *  - Reduces linked invoice balanceDue if provided
 */
export async function postPurchaseReturn(
  tx: DbTx,
  params: {
    businessId: string;
    warehouseId: string;
    supplierId: string;
    grnId?: string | null;
    invoiceId?: string | null;
    returnDate: string;
    reason: string;
    lines: Array<{
      productId: string;
      quantity: string | number;
      unitCost: string | number;
      taxCodeId?: string | null;
      notes?: string | null;
    }>;
    actorUserId: string;
    actorEmail: string;
  },
) {
  if (params.lines.length === 0) throw new ProcurementError('Add at least one item to return.');

  const [biz] = await tx.select().from(businesses).where(eq(businesses.id, params.businessId)).limit(1);
  if (!biz) throw new ProcurementError('Business not found.', 404);
  const valuationMethod = (biz.inventoryValuationMethod === 'WEIGHTED_AVERAGE' ? 'WEIGHTED_AVERAGE' : 'FIFO') as
    | 'FIFO'
    | 'WEIGHTED_AVERAGE';

  const [wh] = await tx
    .select()
    .from(warehouses)
    .where(and(eq(warehouses.id, params.warehouseId), eq(warehouses.businessId, params.businessId)))
    .limit(1);
  if (!wh) throw new ProcurementError('Warehouse not found.', 400);

  const [sup] = await tx
    .select()
    .from(contacts)
    .where(and(eq(contacts.id, params.supplierId), eq(contacts.businessId, params.businessId)))
    .limit(1);
  if (!sup) throw new ProcurementError('Supplier not found.', 400);

  const taxMap = await loadTaxRateMap(
    tx,
    params.businessId,
    params.lines.map((l) => l.taxCodeId),
  );

  const returnNumber = await nextDocumentNumber(tx, params.businessId, 'DEBIT_NOTE', 'DBN-', 'Debit Note / Purchase Return');

  const [stockDoc] = await tx
    .insert(stockDocuments)
    .values({
      businessId: params.businessId,
      branchId: wh.branchId,
      warehouseId: wh.id,
      docNumber: returnNumber,
      docType: 'PURCHASE_RETURN',
      status: 'POSTED',
      transactionDate: params.returnDate,
      reference: params.reason,
      totalValue: '0.0000',
      postedBy: params.actorUserId,
      createdBy: params.actorUserId,
    })
    .returning();

  const [ret] = await tx
    .insert(purchaseReturns)
    .values({
      businessId: params.businessId,
      branchId: wh.branchId,
      warehouseId: wh.id,
      supplierId: sup.id,
      grnId: params.grnId ?? null,
      invoiceId: params.invoiceId ?? null,
      returnNumber,
      returnDate: params.returnDate,
      reason: params.reason,
      status: 'POSTED',
      stockDocumentId: stockDoc.id,
      createdBy: params.actorUserId,
    })
    .returning();

  let subtotal = new Decimal(0);
  let totalTax = new Decimal(0);
  let totalCreditNote = new Decimal(0);
  let totalIssuedCost = new Decimal(0);

  for (const line of params.lines) {
    const [prod] = await tx
      .select()
      .from(products)
      .where(and(eq(products.id, line.productId), eq(products.businessId, params.businessId)))
      .limit(1);
    if (!prod) throw new ProcurementError('Product not found.', 400);

    const rate = line.taxCodeId ? (taxMap.get(line.taxCodeId) ?? new Decimal(0)) : new Decimal(0);
    const calc = calcLineTotals(line.quantity, line.unitCost, 0, rate);
    subtotal = subtotal.plus(calc.net);
    totalTax = totalTax.plus(calc.taxAmount);
    totalCreditNote = totalCreditNote.plus(calc.total);

    if (prod.trackInventory) {
      const issued = await issueFromWarehouse(tx, {
        businessId: params.businessId,
        warehouseId: wh.id,
        productId: prod.id,
        productName: prod.name,
        stockDocumentId: stockDoc.id,
        movementType: 'PURCHASE_RETURN',
        quantity: calc.qty,
        allowNegativeStock: false,
        valuationMethod,
        reference: returnNumber,
        actorUserId: params.actorUserId,
      });
      totalIssuedCost = totalIssuedCost.plus(issued.totalCost);
    }

    await tx.insert(purchaseReturnLines).values({
      returnId: ret.id,
      businessId: params.businessId,
      productId: prod.id,
      quantity: calc.qty.toFixed(6),
      unitCost: calc.price.toFixed(6),
      taxCodeId: line.taxCodeId ?? null,
      taxRate: calc.rate.toFixed(4),
      taxAmount: calc.taxAmount.toFixed(4),
      lineTotal: calc.total.toFixed(4),
      notes: line.notes ?? null,
    });
  }

  const apAcc = await getAccountByCode(tx, params.businessId, '2000');
  const invAcc = await getAccountByCode(tx, params.businessId, '1200');
  const vatInAcc = await getAccountByCode(tx, params.businessId, '1300');
  const cogsAcc = await getAccountByCode(tx, params.businessId, '5000');

  const jLines: Array<{ accountId: string; contactId: string; description: string; debit: string; credit: string }> = [
    {
      accountId: apAcc.id,
      contactId: sup.id,
      description: `${returnNumber} supplier debit note`,
      debit: totalCreditNote.toFixed(4),
      credit: '0.0000',
    },
  ];
  if (totalIssuedCost.gt(0)) {
    jLines.push({
      accountId: invAcc.id,
      contactId: sup.id,
      description: `${returnNumber} inventory returned`,
      debit: '0.0000',
      credit: totalIssuedCost.toFixed(4),
    });
  }
  const diff = subtotal.minus(totalIssuedCost).toDecimalPlaces(4);
  if (diff.gt(0)) {
    jLines.push({
      accountId: cogsAcc.id,
      contactId: sup.id,
      description: `${returnNumber} return cost variance`,
      debit: '0.0000',
      credit: diff.toFixed(4),
    });
  } else if (diff.lt(0)) {
    jLines.push({
      accountId: cogsAcc.id,
      contactId: sup.id,
      description: `${returnNumber} return cost variance`,
      debit: diff.abs().toFixed(4),
      credit: '0.0000',
    });
  }
  if (totalTax.gt(0)) {
    jLines.push({
      accountId: vatInAcc.id,
      contactId: sup.id,
      description: `${returnNumber} Input VAT reversal`,
      debit: '0.0000',
      credit: totalTax.toFixed(4),
    });
  }

  const je = await postJournalEntry(tx, {
    businessId: params.businessId,
    branchId: wh.branchId,
    entryDate: params.returnDate,
    sourceModule: 'PROCUREMENT',
    sourceType: 'PURCHASE_RETURN',
    sourceId: ret.id,
    reference: returnNumber,
    description: `Purchase Return / Debit Note ${returnNumber} — ${sup.name}`,
    actorUserId: params.actorUserId,
    actorEmail: params.actorEmail,
    lines: jLines,
  });

  await tx
    .update(stockDocuments)
    .set({ totalValue: totalIssuedCost.toFixed(4), journalEntryId: je.id })
    .where(eq(stockDocuments.id, stockDoc.id));

  const [updatedRet] = await tx
    .update(purchaseReturns)
    .set({
      subtotal: subtotal.toFixed(4),
      taxAmount: totalTax.toFixed(4),
      totalAmount: totalCreditNote.toFixed(4),
      journalEntryId: je.id,
    })
    .where(eq(purchaseReturns.id, ret.id))
    .returning();

  // Reduce linked invoice balance if applicable
  if (params.invoiceId) {
    const lockedInv = await tx.execute(
      sql`SELECT id, amount_paid, balance_due, total_amount FROM supplier_invoices WHERE id = ${params.invoiceId} AND business_id = ${params.businessId} FOR UPDATE`,
    );
    if (lockedInv.rows.length > 0) {
      const r = lockedInv.rows[0] as { id: string; balance_due: string; amount_paid: string };
      const bal = new Decimal(r.balance_due);
      const apply = Decimal.min(bal, totalCreditNote);
      const newBal = bal.minus(apply).toDecimalPlaces(4);
      const nextStatus = newBal.eq(0) ? 'PAID' : 'PARTIALLY_PAID';
      await tx
        .update(supplierInvoices)
        .set({ balanceDue: newBal.toFixed(4), status: nextStatus })
        .where(eq(supplierInvoices.id, r.id));
    }
  }

  await writeAuditLog(
    {
      businessId: params.businessId,
      branchId: wh.branchId,
      userId: params.actorUserId,
      userEmail: params.actorEmail,
      module: 'procurement',
      entityType: 'purchase_return',
      entityId: ret.id,
      action: 'CREATE',
      summary: `Posted Debit Note ${returnNumber} for ${sup.name} (${totalCreditNote.toFixed(2)})`,
      afterData: { returnNumber, totalAmount: totalCreditNote.toFixed(4), journalEntryId: je.id },
    },
    tx,
  );

  return updatedRet;
}

/**
 * Posts a Supplier Payment Voucher and allocates it atomically across open invoices.
 * GL Entry: Dr 2000 Accounts Payable / Cr Cash/Bank/Mobile Money Account
 */
export async function postSupplierPayment(
  tx: DbTx,
  params: {
    businessId: string;
    branchId?: string | null;
    supplierId: string;
    paymentDate: string;
    paymentMethod: 'BANK_TRANSFER' | 'CASH' | 'MOBILE_MONEY' | 'CHEQUE';
    creditAccountId?: string | null;
    reference?: string | null;
    notes?: string | null;
    allocations: Array<{ invoiceId: string; amount: string | number }>;
    actorUserId: string;
    actorEmail: string;
  },
) {
  if (params.allocations.length === 0) {
    throw new ProcurementError('Allocate the payment to at least one open supplier invoice.');
  }

  const [sup] = await tx
    .select()
    .from(contacts)
    .where(and(eq(contacts.id, params.supplierId), eq(contacts.businessId, params.businessId)))
    .limit(1);
  if (!sup) throw new ProcurementError('Supplier not found.', 400);

  let creditAccId = params.creditAccountId ?? null;
  if (!creditAccId) {
    const defaultCode =
      params.paymentMethod === 'CASH' ? '1000' : params.paymentMethod === 'MOBILE_MONEY' ? '1020' : '1010';
    const acc = await getAccountByCode(tx, params.businessId, defaultCode);
    creditAccId = acc.id;
  } else {
    const [acc] = await tx
      .select()
      .from(chartOfAccounts)
      .where(and(eq(chartOfAccounts.id, creditAccId), eq(chartOfAccounts.businessId, params.businessId)))
      .limit(1);
    if (!acc) throw new ProcurementError('Selected payment account does not belong to this business.', 400);
  }

  let totalPayment = new Decimal(0);
  const validatedAllocs: Array<{ invoiceId: string; amount: Decimal; invoiceNumber: string; newPaid: Decimal; newBal: Decimal }> = [];

  for (const alloc of params.allocations) {
    const amt = new Decimal(alloc.amount || 0).toDecimalPlaces(4);
    if (amt.lte(0)) continue;

    const locked = await tx.execute(
      sql`SELECT id, invoice_number, supplier_id, amount_paid, balance_due FROM supplier_invoices WHERE id = ${alloc.invoiceId} AND business_id = ${params.businessId} FOR UPDATE`,
    );
    if (locked.rows.length === 0) {
      throw new ProcurementError('Supplier invoice not found.', 404);
    }
    const row = locked.rows[0] as {
      id: string;
      invoice_number: string;
      supplier_id: string;
      amount_paid: string;
      balance_due: string;
    };
    if (row.supplier_id !== sup.id) {
      throw new ProcurementError(`Invoice ${row.invoice_number} belongs to a different supplier.`, 400);
    }
    const bal = new Decimal(row.balance_due);
    if (amt.gt(bal)) {
      throw new ProcurementError(
        `Allocation (${amt.toFixed(2)}) exceeds balance due (${bal.toFixed(2)}) on ${row.invoice_number}.`,
        409,
      );
    }

    totalPayment = totalPayment.plus(amt);
    validatedAllocs.push({
      invoiceId: row.id,
      amount: amt,
      invoiceNumber: row.invoice_number,
      newPaid: new Decimal(row.amount_paid).plus(amt).toDecimalPlaces(4),
      newBal: bal.minus(amt).toDecimalPlaces(4),
    });
  }

  if (totalPayment.lte(0)) {
    throw new ProcurementError('Payment amount must be greater than zero.');
  }

  const paymentNumber = await nextDocumentNumber(tx, params.businessId, 'PAYMENT_VOUCHER', 'PV-', 'Payment Voucher');
  const apAcc = await getAccountByCode(tx, params.businessId, '2000');

  const je = await postJournalEntry(tx, {
    businessId: params.businessId,
    branchId: params.branchId ?? null,
    entryDate: params.paymentDate,
    sourceModule: 'PROCUREMENT',
    sourceType: 'SUPPLIER_PAYMENT',
    reference: paymentNumber,
    description: `Supplier Payment ${paymentNumber} (${params.paymentMethod}) — ${sup.name}`,
    actorUserId: params.actorUserId,
    actorEmail: params.actorEmail,
    lines: [
      {
        accountId: apAcc.id,
        contactId: sup.id,
        description: `${paymentNumber} AP settlement`,
        debit: totalPayment.toFixed(4),
        credit: '0.0000',
      },
      {
        accountId: creditAccId,
        contactId: sup.id,
        description: `${paymentNumber} ${params.paymentMethod}${params.reference ? ` (${params.reference})` : ''}`,
        debit: '0.0000',
        credit: totalPayment.toFixed(4),
      },
    ],
  });

  const [payment] = await tx
    .insert(supplierPayments)
    .values({
      businessId: params.businessId,
      branchId: params.branchId ?? null,
      supplierId: sup.id,
      paymentNumber,
      paymentDate: params.paymentDate,
      paymentMethod: params.paymentMethod,
      creditAccountId: creditAccId,
      reference: params.reference ?? null,
      amount: totalPayment.toFixed(4),
      notes: params.notes ?? null,
      status: 'POSTED',
      journalEntryId: je.id,
      createdBy: params.actorUserId,
    })
    .returning();

  for (const va of validatedAllocs) {
    await tx.insert(supplierPaymentAllocations).values({
      paymentId: payment.id,
      businessId: params.businessId,
      invoiceId: va.invoiceId,
      allocatedAmount: va.amount.toFixed(4),
    });
    await tx
      .update(supplierInvoices)
      .set({
        amountPaid: va.newPaid.toFixed(4),
        balanceDue: va.newBal.toFixed(4),
        status: va.newBal.eq(0) ? 'PAID' : 'PARTIALLY_PAID',
      })
      .where(eq(supplierInvoices.id, va.invoiceId));
  }

  await writeAuditLog(
    {
      businessId: params.businessId,
      branchId: params.branchId ?? null,
      userId: params.actorUserId,
      userEmail: params.actorEmail,
      module: 'procurement',
      entityType: 'supplier_payment',
      entityId: payment.id,
      action: 'PAY',
      summary: `Posted Payment Voucher ${paymentNumber} to ${sup.name} (${totalPayment.toFixed(2)})`,
      afterData: { paymentNumber, amount: totalPayment.toFixed(4), journalEntryId: je.id },
    },
    tx,
  );

  return payment;
}
