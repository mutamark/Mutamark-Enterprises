import Decimal from 'decimal.js';
import { and, asc, eq, gt, sql } from 'drizzle-orm';
import {
  businesses,
  businessSettings,
  products,
  stockBalances,
  stockBatches,
  stockCostLayers,
  stockDocumentLines,
  stockDocuments,
  stockMovements,
  warehouses,
} from '../../db/schema.ts';
import { nextDocumentNumber, type DbTx } from './sequence.ts';
import { getPostingRule, postJournalEntry } from './accounting-engine.ts';
import { writeAuditLog } from '../audit.ts';

Decimal.set({ precision: 28, rounding: Decimal.ROUND_HALF_UP });

export class InventoryError extends Error {
  status: number;
  constructor(message: string, status = 400) {
    super(message);
    this.status = status;
  }
}

export type StockDocType =
  | 'OPENING_STOCK'
  | 'GOODS_RECEIPT'
  | 'STOCK_TRANSFER'
  | 'STOCK_ADJUSTMENT'
  | 'STOCK_COUNT'
  | 'DAMAGED'
  | 'LOST'
  | 'EXPIRED';

async function getOrLockBalance(tx: DbTx, businessId: string, warehouseId: string, productId: string) {
  const locked = await tx.execute(
    sql`SELECT id, qty_on_hand, total_value, avg_unit_cost FROM stock_balances WHERE warehouse_id = ${warehouseId} AND product_id = ${productId} FOR UPDATE`,
  );
  if (locked.rows.length > 0) {
    const r = locked.rows[0] as { id: string; qty_on_hand: string; total_value: string; avg_unit_cost: string };
    return {
      id: r.id,
      qtyOnHand: new Decimal(r.qty_on_hand),
      totalValue: new Decimal(r.total_value),
      avgUnitCost: new Decimal(r.avg_unit_cost),
    };
  }

  await tx
    .insert(stockBalances)
    .values({
      businessId,
      warehouseId,
      productId,
      qtyOnHand: '0.000000',
      qtyReserved: '0.000000',
      totalValue: '0.0000',
      avgUnitCost: '0.000000',
    })
    .onConflictDoNothing();

  const retry = await tx.execute(
    sql`SELECT id, qty_on_hand, total_value, avg_unit_cost FROM stock_balances WHERE warehouse_id = ${warehouseId} AND product_id = ${productId} FOR UPDATE`,
  );
  const r = retry.rows[0] as { id: string; qty_on_hand: string; total_value: string; avg_unit_cost: string };
  return {
    id: r.id,
    qtyOnHand: new Decimal(r.qty_on_hand),
    totalValue: new Decimal(r.total_value),
    avgUnitCost: new Decimal(r.avg_unit_cost),
  };
}

export async function receiveIntoWarehouse(
  tx: DbTx,
  params: {
    businessId: string;
    warehouseId: string;
    productId: string;
    stockDocumentId: string;
    movementType: string;
    quantity: Decimal;
    unitCost: Decimal;
    batchNumber?: string | null;
    expiryDate?: string | null;
    reference?: string | null;
    actorUserId: string;
  },
) {
  const bal = await getOrLockBalance(tx, params.businessId, params.warehouseId, params.productId);
  const totalCost = params.quantity.times(params.unitCost).toDecimalPlaces(4);
  const newQty = bal.qtyOnHand.plus(params.quantity).toDecimalPlaces(6);
  const newVal = bal.totalValue.plus(totalCost).toDecimalPlaces(4);
  const newAvg = newQty.gt(0) ? newVal.div(newQty).toDecimalPlaces(6) : new Decimal(0);

  let batchId: string | null = null;
  if (params.batchNumber) {
    const [batch] = await tx
      .insert(stockBatches)
      .values({
        businessId: params.businessId,
        warehouseId: params.warehouseId,
        productId: params.productId,
        batchNumber: params.batchNumber,
        expiryDate: params.expiryDate ?? null,
        qtyReceived: params.quantity.toFixed(6),
        qtyRemaining: params.quantity.toFixed(6),
        unitCost: params.unitCost.toFixed(6),
      })
      .returning();
    batchId = batch.id;
  }

  const [movement] = await tx
    .insert(stockMovements)
    .values({
      businessId: params.businessId,
      warehouseId: params.warehouseId,
      productId: params.productId,
      batchId,
      stockDocumentId: params.stockDocumentId,
      movementType: params.movementType,
      direction: 'IN',
      quantity: params.quantity.toFixed(6),
      unitCost: params.unitCost.toFixed(6),
      totalCost: totalCost.toFixed(4),
      balanceAfterQty: newQty.toFixed(6),
      balanceAfterValue: newVal.toFixed(4),
      reference: params.reference ?? null,
      createdBy: params.actorUserId,
    })
    .returning();

  await tx.insert(stockCostLayers).values({
    businessId: params.businessId,
    warehouseId: params.warehouseId,
    productId: params.productId,
    batchId,
    sourceDocumentId: params.stockDocumentId,
    sourceMovementId: movement.id,
    qtyReceived: params.quantity.toFixed(6),
    qtyRemaining: params.quantity.toFixed(6),
    unitCost: params.unitCost.toFixed(6),
  });

  await tx
    .update(stockBalances)
    .set({
      qtyOnHand: newQty.toFixed(6),
      totalValue: newVal.toFixed(4),
      avgUnitCost: newAvg.toFixed(6),
      updatedAt: new Date(),
    })
    .where(eq(stockBalances.id, bal.id));

  return { totalCost, newQty, newVal, effectiveUnitCost: params.unitCost };
}

export async function issueFromWarehouse(
  tx: DbTx,
  params: {
    businessId: string;
    warehouseId: string;
    productId: string;
    productName: string;
    stockDocumentId: string;
    movementType: string;
    quantity: Decimal;
    allowNegativeStock: boolean;
    valuationMethod: 'FIFO' | 'WEIGHTED_AVERAGE';
    reference?: string | null;
    actorUserId: string;
  },
) {
  const bal = await getOrLockBalance(tx, params.businessId, params.warehouseId, params.productId);
  if (!params.allowNegativeStock && bal.qtyOnHand.lt(params.quantity)) {
    throw new InventoryError(
      `Insufficient stock for "${params.productName}". Available: ${bal.qtyOnHand.toFixed(2)}, Requested: ${params.quantity.toFixed(2)}.`,
      409,
    );
  }

  let remainingToIssue = params.quantity;
  let totalCost = new Decimal(0);
  const consumedLayers: Array<{ qty: Decimal; unitCost: Decimal }> = [];

  if (params.valuationMethod === 'FIFO') {
    const layers = await tx
      .select()
      .from(stockCostLayers)
      .where(
        and(
          eq(stockCostLayers.warehouseId, params.warehouseId),
          eq(stockCostLayers.productId, params.productId),
          gt(stockCostLayers.qtyRemaining, '0'),
        ),
      )
      .orderBy(asc(stockCostLayers.receivedAt), asc(stockCostLayers.createdAt));

    for (const layer of layers) {
      if (remainingToIssue.lte(0)) break;
      const layerAvail = new Decimal(layer.qtyRemaining);
      const layerCost = new Decimal(layer.unitCost);
      const take = Decimal.min(layerAvail, remainingToIssue);

      await tx
        .update(stockCostLayers)
        .set({ qtyRemaining: layerAvail.minus(take).toFixed(6) })
        .where(eq(stockCostLayers.id, layer.id));

      if (layer.batchId) {
        await tx.execute(
          sql`UPDATE stock_batches SET qty_remaining = GREATEST(0, qty_remaining - ${take.toFixed(6)}::numeric) WHERE id = ${layer.batchId}`,
        );
      }

      totalCost = totalCost.plus(take.times(layerCost));
      consumedLayers.push({ qty: take, unitCost: layerCost });
      remainingToIssue = remainingToIssue.minus(take);
    }

    if (remainingToIssue.gt(0)) {
      const fallbackCost = bal.avgUnitCost;
      totalCost = totalCost.plus(remainingToIssue.times(fallbackCost));
      consumedLayers.push({ qty: remainingToIssue, unitCost: fallbackCost });
    }
  } else {
    // Weighted Average fallback
    const unitCost = bal.avgUnitCost;
    totalCost = params.quantity.times(unitCost);
    consumedLayers.push({ qty: params.quantity, unitCost });
  }

  totalCost = totalCost.toDecimalPlaces(4);
  const effectiveUnitCost = params.quantity.gt(0) ? totalCost.div(params.quantity).toDecimalPlaces(6) : new Decimal(0);
  const newQty = bal.qtyOnHand.minus(params.quantity).toDecimalPlaces(6);
  const newVal = Decimal.max(0, bal.totalValue.minus(totalCost)).toDecimalPlaces(4);
  const newAvg = newQty.gt(0) ? newVal.div(newQty).toDecimalPlaces(6) : new Decimal(0);

  await tx.insert(stockMovements).values({
    businessId: params.businessId,
    warehouseId: params.warehouseId,
    productId: params.productId,
    stockDocumentId: params.stockDocumentId,
    movementType: params.movementType,
    direction: 'OUT',
    quantity: params.quantity.toFixed(6),
    unitCost: effectiveUnitCost.toFixed(6),
    totalCost: totalCost.toFixed(4),
    balanceAfterQty: newQty.toFixed(6),
    balanceAfterValue: newVal.toFixed(4),
    reference: params.reference ?? null,
    createdBy: params.actorUserId,
  });

  await tx
    .update(stockBalances)
    .set({
      qtyOnHand: newQty.toFixed(6),
      totalValue: newVal.toFixed(4),
      avgUnitCost: newAvg.toFixed(6),
      updatedAt: new Date(),
    })
    .where(eq(stockBalances.id, bal.id));

  return { totalCost, effectiveUnitCost, consumedLayers, newQty, newVal };
}

export interface StockLineInput {
  productId: string;
  direction?: 'IN' | 'OUT';
  quantity: number | string;
  unitCost?: number | string | null;
  countedQty?: number | string | null;
  batchNumber?: string | null;
  expiryDate?: string | null;
  notes?: string | null;
}

export async function postStockDocument(
  tx: DbTx,
  params: {
    businessId: string;
    warehouseId: string;
    targetWarehouseId?: string | null;
    docType: StockDocType;
    transactionDate: string;
    reference?: string | null;
    notes?: string | null;
    idempotencyKey?: string | null;
    lines: StockLineInput[];
    actorUserId: string;
    actorEmail: string;
  },
) {
  if (params.lines.length === 0) {
    throw new InventoryError('Add at least one product line before posting.');
  }

  if (params.idempotencyKey) {
    const [existing] = await tx
      .select()
      .from(stockDocuments)
      .where(
        and(eq(stockDocuments.businessId, params.businessId), eq(stockDocuments.idempotencyKey, params.idempotencyKey)),
      )
      .limit(1);
    if (existing) return existing;
  }

  const [biz] = await tx.select().from(businesses).where(eq(businesses.id, params.businessId)).limit(1);
  if (!biz) throw new InventoryError('Business not found.', 404);

  const [settings] = await tx
    .select()
    .from(businessSettings)
    .where(eq(businessSettings.businessId, params.businessId))
    .limit(1);
  const allowNegativeStock = settings?.allowNegativeStock ?? false;
  const valuationMethod = (biz.inventoryValuationMethod === 'WEIGHTED_AVERAGE' ? 'WEIGHTED_AVERAGE' : 'FIFO') as
    | 'FIFO'
    | 'WEIGHTED_AVERAGE';

  // Validate source warehouse belongs to business
  const [srcWh] = await tx
    .select()
    .from(warehouses)
    .where(and(eq(warehouses.id, params.warehouseId), eq(warehouses.businessId, params.businessId)))
    .limit(1);
  if (!srcWh) throw new InventoryError('Source warehouse does not belong to this business.', 400);

  if (params.docType === 'STOCK_TRANSFER') {
    if (!params.targetWarehouseId || params.targetWarehouseId === params.warehouseId) {
      throw new InventoryError('Select a different destination warehouse for a stock transfer.');
    }
    const [tgtWh] = await tx
      .select()
      .from(warehouses)
      .where(and(eq(warehouses.id, params.targetWarehouseId), eq(warehouses.businessId, params.businessId)))
      .limit(1);
    if (!tgtWh) throw new InventoryError('Destination warehouse does not belong to this business.', 400);
  }

  const seqType =
    params.docType === 'STOCK_TRANSFER'
      ? 'STOCK_TRANSFER'
      : params.docType === 'GOODS_RECEIPT'
        ? 'GRN'
        : 'STOCK_ADJUSTMENT';
  const seqPrefix = params.docType === 'STOCK_TRANSFER' ? 'ST-' : params.docType === 'GOODS_RECEIPT' ? 'GRN-' : 'SA-';
  const docNumber = await nextDocumentNumber(tx, params.businessId, seqType, seqPrefix, params.docType.replace('_', ' '));

  const [doc] = await tx
    .insert(stockDocuments)
    .values({
      businessId: params.businessId,
      branchId: srcWh.branchId,
      warehouseId: params.warehouseId,
      targetWarehouseId: params.targetWarehouseId ?? null,
      docNumber,
      docType: params.docType,
      status: 'POSTED',
      transactionDate: params.transactionDate,
      reference: params.reference ?? null,
      notes: params.notes ?? null,
      totalValue: '0.0000',
      idempotencyKey: params.idempotencyKey ?? null,
      postedBy: params.actorUserId,
      createdBy: params.actorUserId,
    })
    .returning();

  let docTotalValue = new Decimal(0);
  let glInValue = new Decimal(0);
  let glOutValue = new Decimal(0);

  for (const line of params.lines) {
    const [product] = await tx
      .select()
      .from(products)
      .where(and(eq(products.id, line.productId), eq(products.businessId, params.businessId)))
      .limit(1);
    if (!product) throw new InventoryError('One of the selected products does not belong to this business.', 400);
    if (!product.trackInventory) {
      throw new InventoryError(`"${product.name}" is a non-inventory service item.`);
    }

    if (params.docType === 'STOCK_TRANSFER') {
      const qty = new Decimal(line.quantity);
      if (qty.lte(0)) throw new InventoryError(`Transfer quantity for "${product.name}" must be greater than zero.`);

      const issued = await issueFromWarehouse(tx, {
        businessId: params.businessId,
        warehouseId: params.warehouseId,
        productId: product.id,
        productName: product.name,
        stockDocumentId: doc.id,
        movementType: 'STOCK_TRANSFER',
        quantity: qty,
        allowNegativeStock,
        valuationMethod,
        reference: docNumber,
        actorUserId: params.actorUserId,
      });

      // Preserve exact FIFO cost layer prices in destination warehouse
      for (const layer of issued.consumedLayers) {
        await receiveIntoWarehouse(tx, {
          businessId: params.businessId,
          warehouseId: params.targetWarehouseId!,
          productId: product.id,
          stockDocumentId: doc.id,
          movementType: 'STOCK_TRANSFER',
          quantity: layer.qty,
          unitCost: layer.unitCost,
          batchNumber: line.batchNumber ?? null,
          expiryDate: line.expiryDate ?? null,
          reference: docNumber,
          actorUserId: params.actorUserId,
        });
      }

      docTotalValue = docTotalValue.plus(issued.totalCost);
      await tx.insert(stockDocumentLines).values({
        stockDocumentId: doc.id,
        businessId: params.businessId,
        productId: product.id,
        batchNumber: line.batchNumber ?? null,
        expiryDate: line.expiryDate ?? null,
        direction: 'OUT',
        quantity: qty.toFixed(6),
        unitCost: issued.effectiveUnitCost.toFixed(6),
        lineValue: issued.totalCost.toFixed(4),
        notes: line.notes ?? null,
      });
      continue;
    }

    if (params.docType === 'STOCK_COUNT') {
      const bal = await getOrLockBalance(tx, params.businessId, params.warehouseId, product.id);
      const counted = new Decimal(line.countedQty ?? 0);
      if (counted.isNegative()) throw new InventoryError(`Counted quantity for "${product.name}" cannot be negative.`);
      const variance = counted.minus(bal.qtyOnHand);
      if (variance.eq(0)) continue;

      if (variance.gt(0)) {
        const uCost = new Decimal(line.unitCost ?? (bal.avgUnitCost.gt(0) ? bal.avgUnitCost : product.costPrice));
        const res = await receiveIntoWarehouse(tx, {
          businessId: params.businessId,
          warehouseId: params.warehouseId,
          productId: product.id,
          stockDocumentId: doc.id,
          movementType: 'STOCK_COUNT',
          quantity: variance,
          unitCost: uCost,
          reference: docNumber,
          actorUserId: params.actorUserId,
        });
        docTotalValue = docTotalValue.plus(res.totalCost);
        glInValue = glInValue.plus(res.totalCost);
        await tx.insert(stockDocumentLines).values({
          stockDocumentId: doc.id,
          businessId: params.businessId,
          productId: product.id,
          direction: 'IN',
          quantity: variance.toFixed(6),
          unitCost: uCost.toFixed(6),
          lineValue: res.totalCost.toFixed(4),
          systemQty: bal.qtyOnHand.toFixed(6),
          notes: line.notes ?? 'Stock count surplus',
        });
      } else {
        const absVar = variance.abs();
        const issued = await issueFromWarehouse(tx, {
          businessId: params.businessId,
          warehouseId: params.warehouseId,
          productId: product.id,
          productName: product.name,
          stockDocumentId: doc.id,
          movementType: 'STOCK_COUNT',
          quantity: absVar,
          allowNegativeStock: false,
          valuationMethod,
          reference: docNumber,
          actorUserId: params.actorUserId,
        });
        docTotalValue = docTotalValue.plus(issued.totalCost);
        glOutValue = glOutValue.plus(issued.totalCost);
        await tx.insert(stockDocumentLines).values({
          stockDocumentId: doc.id,
          businessId: params.businessId,
          productId: product.id,
          direction: 'OUT',
          quantity: absVar.toFixed(6),
          unitCost: issued.effectiveUnitCost.toFixed(6),
          lineValue: issued.totalCost.toFixed(4),
          systemQty: bal.qtyOnHand.toFixed(6),
          notes: line.notes ?? 'Stock count shortage',
        });
      }
      continue;
    }

    const direction: 'IN' | 'OUT' =
      params.docType === 'OPENING_STOCK' || params.docType === 'GOODS_RECEIPT'
        ? 'IN'
        : params.docType === 'DAMAGED' || params.docType === 'LOST' || params.docType === 'EXPIRED'
          ? 'OUT'
          : line.direction === 'OUT'
            ? 'OUT'
            : 'IN';

    const qty = new Decimal(line.quantity);
    if (qty.lte(0)) throw new InventoryError(`Quantity for "${product.name}" must be greater than zero.`);

    if (direction === 'IN') {
      const uCost = new Decimal(line.unitCost ?? product.costPrice);
      if (uCost.isNegative()) throw new InventoryError(`Unit cost for "${product.name}" cannot be negative.`);
      const res = await receiveIntoWarehouse(tx, {
        businessId: params.businessId,
        warehouseId: params.warehouseId,
        productId: product.id,
        stockDocumentId: doc.id,
        movementType: params.docType,
        quantity: qty,
        unitCost: uCost,
        batchNumber: line.batchNumber ?? null,
        expiryDate: line.expiryDate ?? null,
        reference: docNumber,
        actorUserId: params.actorUserId,
      });
      docTotalValue = docTotalValue.plus(res.totalCost);
      glInValue = glInValue.plus(res.totalCost);

      // Update product reference cost price if > 0
      if (uCost.gt(0) && (params.docType === 'GOODS_RECEIPT' || params.docType === 'OPENING_STOCK')) {
        await tx
          .update(products)
          .set({ costPrice: uCost.toDecimalPlaces(4).toFixed(4), updatedAt: new Date() })
          .where(eq(products.id, product.id));
      }

      await tx.insert(stockDocumentLines).values({
        stockDocumentId: doc.id,
        businessId: params.businessId,
        productId: product.id,
        batchNumber: line.batchNumber ?? null,
        expiryDate: line.expiryDate ?? null,
        direction: 'IN',
        quantity: qty.toFixed(6),
        unitCost: uCost.toFixed(6),
        lineValue: res.totalCost.toFixed(4),
        notes: line.notes ?? null,
      });
    } else {
      const issued = await issueFromWarehouse(tx, {
        businessId: params.businessId,
        warehouseId: params.warehouseId,
        productId: product.id,
        productName: product.name,
        stockDocumentId: doc.id,
        movementType: params.docType,
        quantity: qty,
        allowNegativeStock,
        valuationMethod,
        reference: docNumber,
        actorUserId: params.actorUserId,
      });
      docTotalValue = docTotalValue.plus(issued.totalCost);
      glOutValue = glOutValue.plus(issued.totalCost);

      await tx.insert(stockDocumentLines).values({
        stockDocumentId: doc.id,
        businessId: params.businessId,
        productId: product.id,
        batchNumber: line.batchNumber ?? null,
        expiryDate: line.expiryDate ?? null,
        direction: 'OUT',
        quantity: qty.toFixed(6),
        unitCost: issued.effectiveUnitCost.toFixed(6),
        lineValue: issued.totalCost.toFixed(4),
        notes: line.notes ?? null,
      });
    }
  }

  // Post balanced double-entry journal entry when value changes
  let journalEntryId: string | null = null;
  if (params.docType !== 'STOCK_TRANSFER') {
    const journalLines: Array<{ accountId: string; description: string; debit: string; credit: string }> = [];

    if (glInValue.gt(0)) {
      const eventKey =
        params.docType === 'OPENING_STOCK'
          ? 'OPENING_STOCK'
          : params.docType === 'GOODS_RECEIPT'
            ? 'GOODS_RECEIPT'
            : 'STOCK_GAIN';
      const rule = await getPostingRule(tx, params.businessId, eventKey);
      journalLines.push(
        {
          accountId: rule.debitAccountId,
          description: `${docNumber} ${params.docType.replace('_', ' ')} (Inventory In)`,
          debit: glInValue.toFixed(4),
          credit: '0.0000',
        },
        {
          accountId: rule.creditAccountId,
          description: `${docNumber} ${rule.label}`,
          debit: '0.0000',
          credit: glInValue.toFixed(4),
        },
      );
    }

    if (glOutValue.gt(0)) {
      const rule = await getPostingRule(tx, params.businessId, 'STOCK_LOSS');
      journalLines.push(
        {
          accountId: rule.debitAccountId,
          description: `${docNumber} ${params.docType.replace('_', ' ')} (Inventory Out)`,
          debit: glOutValue.toFixed(4),
          credit: '0.0000',
        },
        {
          accountId: rule.creditAccountId,
          description: `${docNumber} ${rule.label}`,
          debit: '0.0000',
          credit: glOutValue.toFixed(4),
        },
      );
    }

    if (journalLines.length >= 2) {
      const je = await postJournalEntry(tx, {
        businessId: params.businessId,
        branchId: srcWh.branchId,
        entryDate: params.transactionDate,
        sourceModule: params.docType === 'OPENING_STOCK' ? 'OPENING_STOCK' : 'INVENTORY',
        sourceType: params.docType,
        sourceId: doc.id,
        reference: docNumber,
        description: `${params.docType.replace(/_/g, ' ')} — ${docNumber}${params.reference ? ` (${params.reference})` : ''}`,
        lines: journalLines,
        actorUserId: params.actorUserId,
        actorEmail: params.actorEmail,
      });
      journalEntryId = je.id;
    }
  }

  const [updatedDoc] = await tx
    .update(stockDocuments)
    .set({
      totalValue: docTotalValue.toFixed(4),
      journalEntryId,
    })
    .where(eq(stockDocuments.id, doc.id))
    .returning();

  await writeAuditLog(
    {
      businessId: params.businessId,
      branchId: srcWh.branchId,
      userId: params.actorUserId,
      userEmail: params.actorEmail,
      module: 'inventory',
      entityType: 'stock_document',
      entityId: doc.id,
      action: 'CREATE',
      summary: `Posted ${params.docType.replace(/_/g, ' ')} ${docNumber} (Value: TZS ${docTotalValue.toFixed(2)})`,
      afterData: { docNumber, docType: params.docType, totalValue: docTotalValue.toFixed(4), journalEntryId },
    },
    tx,
  );

  return updatedDoc;
}
