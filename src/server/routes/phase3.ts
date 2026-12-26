import { Router, type Response } from 'express';
import Decimal from 'decimal.js';
import { z } from 'zod';
import { sanitizeRichTextServer } from '../../lib/rich-text.ts';

const optRichText = z
  .string()
  .max(20000)
  .optional()
  .transform((v) => {
    if (!v) return undefined;
    const cleaned = sanitizeRichTextServer(v);
    return cleaned === '' ? undefined : cleaned;
  });
import { and, desc, eq, sql } from 'drizzle-orm';
import { db } from '../../db/index.ts';
import {
  businessSettings,
  chartOfAccounts,
  contacts,
  goodsReceivedNoteLines,
  goodsReceivedNotes,
  procurementPolicies,
  products,
  purchaseOrderLines,
  purchaseOrders,
  purchaseRequisitionLines,
  purchaseRequisitions,
  purchaseReturnLines,
  purchaseReturns,
  rfqLines,
  rfqSuppliers,
  rfqs,
  supplierEvaluations,
  supplierInvoices,
  supplierPayments,
  supplierQuotationLines,
  supplierQuotations,
  warehouses,
} from '../../db/schema.ts';
import { authorizeBusinessPermission, requireAuth, type AuthRequest } from '../../middleware/auth.ts';
import { writeAuditLog } from '../audit.ts';
import { ensureBusinessPhase2Defaults } from '../services/seed-phase2.ts';
import { nextDocumentNumber } from '../services/sequence.ts';
import { AccountingError } from '../services/accounting-engine.ts';
import { InventoryError } from '../services/inventory-engine.ts';
import {
  awardQuotationAndCreatePo,
  calcLineTotals,
  ensureProcurementPolicy,
  loadTaxRateMap,
  postGrn,
  postPurchaseReturn,
  postSupplierInvoice,
  postSupplierPayment,
  ProcurementError,
} from '../services/procurement-engine.ts';

const router = Router();
router.use(requireAuth);

function paramStr(req: AuthRequest, key: string): string {
  const val = req.params[key];
  return Array.isArray(val) ? val[0] : val ?? '';
}

function handleError(res: Response, err: unknown) {
  if (err instanceof ProcurementError || err instanceof AccountingError || err instanceof InventoryError) {
    res.status(err.status).json({ error: err.message });
    return;
  }
  if (err instanceof z.ZodError) {
    res.status(400).json({ error: err.issues[0]?.message ?? 'Invalid input.' });
    return;
  }
  const pgCode = (err as { code?: string; cause?: { code?: string } })?.code ?? (err as { cause?: { code?: string } })?.cause?.code;
  if (pgCode === '23505') {
    res.status(409).json({ error: 'A duplicate document number or record already exists.' });
    return;
  }
  if (pgCode === '22P02') {
    res.status(400).json({ error: 'Invalid identifier format.' });
    return;
  }
  console.error('[Procurement API]', err);
  res.status(500).json({ error: 'An unexpected error occurred while processing the procurement operation.' });
}

// =============================================================================
// PROCUREMENT POLICY
// =============================================================================
router.get('/businesses/:businessId/procurement/policy', async (req: AuthRequest, res: Response) => {
  try {
    const businessId = paramStr(req, 'businessId');
    const authz = await authorizeBusinessPermission(req, res, businessId, 'procurement.purchasing.view');
    if (!authz.ok) return;
    const policy = await db.transaction(async (tx) => ensureProcurementPolicy(tx, businessId));
    res.json({ policy });
  } catch (err) {
    handleError(res, err);
  }
});

router.put('/businesses/:businessId/procurement/policy', async (req: AuthRequest, res: Response) => {
  try {
    const businessId = paramStr(req, 'businessId');
    const authz = await authorizeBusinessPermission(req, res, businessId, 'procurement.purchasing.approve');
    if (!authz.ok) return;
    const body = z
      .object({
        minQuotationsRequired: z.number().int().min(1).max(10),
        approvalThresholdLevel1: z.string().regex(/^\d+(\.\d{1,4})?$/),
        approvalThresholdLevel2: z.string().regex(/^\d+(\.\d{1,4})?$/),
        threeWayMatchTolerancePercent: z.string().regex(/^\d+(\.\d{1,4})?$/),
        requirePoForGrn: z.boolean(),
        requireQuotationComparison: z.boolean(),
      })
      .parse(req.body);

    const policy = await db.transaction(async (tx) => {
      await ensureProcurementPolicy(tx, businessId);
      const [updated] = await tx
        .update(procurementPolicies)
        .set({ ...body, updatedBy: req.authUser!.id, updatedAt: new Date() })
        .where(eq(procurementPolicies.businessId, businessId))
        .returning();
      await writeAuditLog(
        {
          businessId,
          userId: req.authUser!.id,
          userEmail: req.authUser!.email,
          module: 'procurement',
          entityType: 'procurement_policy',
          entityId: businessId,
          action: 'EDIT',
          summary: 'Updated procurement approval thresholds and 3-way matching policy',
          afterData: body,
        },
        tx,
      );
      return updated;
    });

    res.json({ policy });
  } catch (err) {
    handleError(res, err);
  }
});

// =============================================================================
// DASHBOARD & SUMMARY REPORT
// =============================================================================
router.get('/businesses/:businessId/procurement/summary', async (req: AuthRequest, res: Response) => {
  try {
    const businessId = paramStr(req, 'businessId');
    const authz = await authorizeBusinessPermission(req, res, businessId, 'procurement.purchasing.view');
    if (!authz.ok) return;
    await ensureBusinessPhase2Defaults(businessId);

    const [stats] = (
      await db.execute(sql`
        SELECT
          (SELECT count(*)::int FROM purchase_requisitions WHERE business_id = ${businessId} AND status IN ('SUBMITTED', 'APPROVED_L1')) AS pending_prs,
          (SELECT count(*)::int FROM rfqs WHERE business_id = ${businessId} AND status = 'SENT') AS open_rfqs,
          (SELECT count(*)::int FROM purchase_orders WHERE business_id = ${businessId} AND status IN ('APPROVED', 'PARTIALLY_RECEIVED')) AS open_pos,
          (SELECT COALESCE(sum(balance_due), 0)::text FROM supplier_invoices WHERE business_id = ${businessId} AND status <> 'PAID') AS total_payables,
          (SELECT COALESCE(sum(balance_due), 0)::text FROM supplier_invoices WHERE business_id = ${businessId} AND status <> 'PAID' AND due_date < CURRENT_DATE) AS overdue_payables,
          (SELECT COALESCE(sum(total_amount), 0)::text FROM supplier_invoices WHERE business_id = ${businessId} AND date_trunc('month', invoice_date) = date_trunc('month', CURRENT_DATE)) AS month_purchases,
          (SELECT count(*)::int FROM goods_received_notes WHERE business_id = ${businessId}) AS total_grns,
          (SELECT count(*)::int FROM supplier_payments WHERE business_id = ${businessId}) AS total_payments
      `)
    ).rows as Array<Record<string, unknown>>;

    const agingRows = (
      await db.execute(sql`
        SELECT
          c.id AS supplier_id,
          c.name AS supplier_name,
          COALESCE(sum(CASE WHEN si.due_date >= CURRENT_DATE THEN si.balance_due ELSE 0 END), 0)::text AS current_due,
          COALESCE(sum(CASE WHEN CURRENT_DATE - si.due_date BETWEEN 1 AND 30 THEN si.balance_due ELSE 0 END), 0)::text AS days_1_30,
          COALESCE(sum(CASE WHEN CURRENT_DATE - si.due_date BETWEEN 31 AND 60 THEN si.balance_due ELSE 0 END), 0)::text AS days_31_60,
          COALESCE(sum(CASE WHEN CURRENT_DATE - si.due_date > 60 THEN si.balance_due ELSE 0 END), 0)::text AS days_over_60,
          COALESCE(sum(si.balance_due), 0)::text AS total_due
        FROM supplier_invoices si
        JOIN contacts c ON c.id = si.supplier_id
        WHERE si.business_id = ${businessId} AND si.balance_due > 0
        GROUP BY c.id, c.name
        ORDER BY sum(si.balance_due) DESC
      `)
    ).rows;

    const evalRows = (
      await db.execute(sql`
        SELECT
          c.id AS supplier_id,
          c.name AS supplier_name,
          count(e.id)::int AS rating_count,
          round(avg(e.on_time_score), 2)::text AS avg_on_time,
          round(avg(e.quality_score), 2)::text AS avg_quality,
          round(avg(e.overall_score), 2)::text AS avg_overall
        FROM supplier_evaluations e
        JOIN contacts c ON c.id = e.supplier_id
        WHERE e.business_id = ${businessId}
        GROUP BY c.id, c.name
        ORDER BY avg(e.overall_score) DESC
      `)
    ).rows;

    res.json({ summary: stats, aging: agingRows, supplierRatings: evalRows });
  } catch (err) {
    handleError(res, err);
  }
});

// =============================================================================
// 1. PURCHASE REQUISITIONS (PR)
// =============================================================================
router.get('/businesses/:businessId/procurement/requisitions', async (req: AuthRequest, res: Response) => {
  try {
    const businessId = paramStr(req, 'businessId');
    const authz = await authorizeBusinessPermission(req, res, businessId, 'procurement.purchasing.view');
    if (!authz.ok) return;
    const rows = (
      await db.execute(sql`
        SELECT pr.*, w.name AS warehouse_name, d.name AS department_name, u.full_name AS requested_by_name,
          (SELECT count(*)::int FROM purchase_requisition_lines l WHERE l.requisition_id = pr.id) AS line_count
        FROM purchase_requisitions pr
        JOIN warehouses w ON w.id = pr.warehouse_id
        LEFT JOIN departments d ON d.id = pr.department_id
        LEFT JOIN users u ON u.id = pr.requested_by
        WHERE pr.business_id = ${businessId}
        ORDER BY pr.created_at DESC
        LIMIT 200
      `)
    ).rows;
    res.json({ requisitions: rows });
  } catch (err) {
    handleError(res, err);
  }
});

router.get('/businesses/:businessId/procurement/requisitions/:id', async (req: AuthRequest, res: Response) => {
  try {
    const businessId = paramStr(req, 'businessId');
    const id = paramStr(req, 'id');
    const authz = await authorizeBusinessPermission(req, res, businessId, 'procurement.purchasing.view');
    if (!authz.ok) return;
    const [pr] = await db
      .select()
      .from(purchaseRequisitions)
      .where(and(eq(purchaseRequisitions.id, id), eq(purchaseRequisitions.businessId, businessId)))
      .limit(1);
    if (!pr) {
      res.status(404).json({ error: 'Requisition not found.' });
      return;
    }
    const lines = (
      await db.execute(sql`
        SELECT l.*, p.sku, p.name AS product_name
        FROM purchase_requisition_lines l
        JOIN products p ON p.id = l.product_id
        WHERE l.requisition_id = ${id} AND l.business_id = ${businessId}
      `)
    ).rows;
    res.json({ requisition: pr, lines });
  } catch (err) {
    handleError(res, err);
  }
});

router.post('/businesses/:businessId/procurement/requisitions', async (req: AuthRequest, res: Response) => {
  try {
    const businessId = paramStr(req, 'businessId');
    const authz = await authorizeBusinessPermission(req, res, businessId, 'procurement.purchasing.create');
    if (!authz.ok) return;
    const body = z
      .object({
        warehouseId: z.string().uuid(),
        departmentId: z.string().uuid().nullable().optional(),
        requisitionDate: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
        requiredByDate: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).nullable().optional(),
        priority: z.enum(['LOW', 'NORMAL', 'HIGH', 'URGENT']).default('NORMAL'),
        purpose: optRichText,
        submitImmediately: z.boolean().optional(),
        lines: z
          .array(
            z.object({
              productId: z.string().uuid(),
              description: z.string().min(1).max(300),
              quantity: z.union([z.number(), z.string()]),
              estimatedUnitCost: z.union([z.number(), z.string()]),
            }),
          )
          .min(1),
      })
      .parse(req.body);

    const created = await db.transaction(async (tx) => {
      const [wh] = await tx
        .select()
        .from(warehouses)
        .where(and(eq(warehouses.id, body.warehouseId), eq(warehouses.businessId, businessId)))
        .limit(1);
      if (!wh) throw new ProcurementError('Warehouse not found.', 400);

      const policy = await ensureProcurementPolicy(tx, businessId);
      const prNumber = await nextDocumentNumber(tx, businessId, 'PURCHASE_REQUISITION', 'PR-', 'Purchase Requisition');

      let totalEstimated = new Decimal(0);
      const normalizedLines = [];
      for (const l of body.lines) {
        const [prod] = await tx
          .select({ id: products.id })
          .from(products)
          .where(and(eq(products.id, l.productId), eq(products.businessId, businessId)))
          .limit(1);
        if (!prod) throw new ProcurementError('One or more selected products do not belong to this business.', 400);
        const qty = new Decimal(l.quantity);
        const cost = new Decimal(l.estimatedUnitCost || 0);
        if (qty.lte(0) || cost.isNegative()) throw new ProcurementError('Invalid requisition quantity or cost.');
        const lt = qty.times(cost).toDecimalPlaces(4);
        totalEstimated = totalEstimated.plus(lt);
        normalizedLines.push({ ...l, qty, cost, lt });
      }

      const approvalLevelRequired = totalEstimated.gt(new Decimal(policy.approvalThresholdLevel1)) ? 2 : 1;

      const [pr] = await tx
        .insert(purchaseRequisitions)
        .values({
          businessId,
          branchId: wh.branchId,
          warehouseId: wh.id,
          departmentId: body.departmentId ?? null,
          prNumber,
          requisitionDate: body.requisitionDate,
          requiredByDate: body.requiredByDate ?? null,
          priority: body.priority,
          status: body.submitImmediately ? 'SUBMITTED' : 'DRAFT',
          purpose: body.purpose ?? null,
          totalEstimated: totalEstimated.toFixed(4),
          approvalLevelRequired,
          requestedBy: req.authUser!.id,
        })
        .returning();

      await tx.insert(purchaseRequisitionLines).values(
        normalizedLines.map((l) => ({
          requisitionId: pr.id,
          businessId,
          productId: l.productId,
          description: l.description,
          quantity: l.qty.toFixed(6),
          estimatedUnitCost: l.cost.toFixed(6),
          estimatedLineTotal: l.lt.toFixed(4),
        })),
      );

      await writeAuditLog(
        {
          businessId,
          branchId: wh.branchId,
          userId: req.authUser!.id,
          userEmail: req.authUser!.email,
          module: 'procurement',
          entityType: 'purchase_requisition',
          entityId: pr.id,
          action: 'CREATE',
          summary: `Created Purchase Requisition ${prNumber} (Est: ${totalEstimated.toFixed(2)})`,
          afterData: { prNumber, totalEstimated: totalEstimated.toFixed(4), status: pr.status },
        },
        tx,
      );

      return pr;
    });

    res.status(201).json({ requisition: created });
  } catch (err) {
    handleError(res, err);
  }
});

router.post('/businesses/:businessId/procurement/requisitions/:id/action', async (req: AuthRequest, res: Response) => {
  try {
    const businessId = paramStr(req, 'businessId');
    const id = paramStr(req, 'id');
    const body = z
      .object({
        action: z.enum(['SUBMIT', 'APPROVE', 'REJECT']),
        reason: z.string().max(500).optional(),
      })
      .parse(req.body);

    const perm =
      body.action === 'APPROVE'
        ? 'procurement.purchasing.approve'
        : body.action === 'REJECT'
          ? 'procurement.purchasing.reject'
          : 'procurement.purchasing.create';
    const authz = await authorizeBusinessPermission(req, res, businessId, perm);
    if (!authz.ok) return;

    const updated = await db.transaction(async (tx) => {
      const [pr] = await tx
        .select()
        .from(purchaseRequisitions)
        .where(and(eq(purchaseRequisitions.id, id), eq(purchaseRequisitions.businessId, businessId)))
        .limit(1);
      if (!pr) throw new ProcurementError('Requisition not found.', 404);

      const [settings] = await tx
        .select()
        .from(businessSettings)
        .where(eq(businessSettings.businessId, businessId))
        .limit(1);

      if (body.action === 'SUBMIT') {
        if (pr.status !== 'DRAFT') throw new ProcurementError('Only draft requisitions can be submitted.', 409);
        const [r] = await tx
          .update(purchaseRequisitions)
          .set({ status: 'SUBMITTED', updatedAt: new Date() })
          .where(eq(purchaseRequisitions.id, id))
          .returning();
        return r;
      }

      if (body.action === 'REJECT') {
        if (!['SUBMITTED', 'APPROVED_L1'].includes(pr.status)) {
          throw new ProcurementError('Only submitted requisitions can be rejected.', 409);
        }
        const [r] = await tx
          .update(purchaseRequisitions)
          .set({ status: 'REJECTED', rejectedReason: body.reason ?? 'Rejected', updatedAt: new Date() })
          .where(eq(purchaseRequisitions.id, id))
          .returning();
        return r;
      }

      // APPROVE with multi-level threshold + optional maker-checker
      if (settings?.enforceMakerChecker && pr.requestedBy === req.authUser!.id && !req.authUser!.isSuperAdmin) {
        throw new ProcurementError('Maker-Checker policy prevents approving your own requisition.', 403);
      }

      if (pr.status === 'SUBMITTED' && pr.approvalLevelRequired === 2) {
        const [r] = await tx
          .update(purchaseRequisitions)
          .set({
            status: 'APPROVED_L1',
            approvedL1By: req.authUser!.id,
            approvedL1At: new Date(),
            updatedAt: new Date(),
          })
          .where(eq(purchaseRequisitions.id, id))
          .returning();
        return r;
      }

      if (!['SUBMITTED', 'APPROVED_L1'].includes(pr.status)) {
        throw new ProcurementError(`Cannot approve requisition in status "${pr.status}".`, 409);
      }

      const [r] = await tx
        .update(purchaseRequisitions)
        .set({
          status: 'APPROVED',
          approvedBy: req.authUser!.id,
          approvedAt: new Date(),
          updatedAt: new Date(),
        })
        .where(eq(purchaseRequisitions.id, id))
        .returning();

      await writeAuditLog(
        {
          businessId,
          branchId: pr.branchId,
          userId: req.authUser!.id,
          userEmail: req.authUser!.email,
          module: 'procurement',
          entityType: 'purchase_requisition',
          entityId: pr.id,
          action: 'APPROVE',
          summary: `Approved Purchase Requisition ${pr.prNumber}`,
        },
        tx,
      );
      return r;
    });

    res.json({ requisition: updated });
  } catch (err) {
    handleError(res, err);
  }
});

// =============================================================================
// 2. RFQs, SUPPLIER QUOTATIONS & COMPARATIVE STATEMENT
// =============================================================================
router.get('/businesses/:businessId/procurement/rfqs', async (req: AuthRequest, res: Response) => {
  try {
    const businessId = paramStr(req, 'businessId');
    const authz = await authorizeBusinessPermission(req, res, businessId, 'procurement.purchasing.view');
    if (!authz.ok) return;
    const rows = (
      await db.execute(sql`
        SELECT r.*,
          (SELECT count(*)::int FROM rfq_suppliers rs WHERE rs.rfq_id = r.id) AS supplier_count,
          (SELECT count(*)::int FROM supplier_quotations sq WHERE sq.rfq_id = r.id) AS quote_count,
          (SELECT count(*)::int FROM rfq_lines rl WHERE rl.rfq_id = r.id) AS line_count
        FROM rfqs r
        WHERE r.business_id = ${businessId}
        ORDER BY r.created_at DESC
        LIMIT 100
      `)
    ).rows;
    res.json({ rfqs: rows });
  } catch (err) {
    handleError(res, err);
  }
});

router.get('/businesses/:businessId/procurement/rfqs/:id/compare', async (req: AuthRequest, res: Response) => {
  try {
    const businessId = paramStr(req, 'businessId');
    const id = paramStr(req, 'id');
    const authz = await authorizeBusinessPermission(req, res, businessId, 'procurement.purchasing.view');
    if (!authz.ok) return;

    const [rfq] = await db.select().from(rfqs).where(and(eq(rfqs.id, id), eq(rfqs.businessId, businessId))).limit(1);
    if (!rfq) {
      res.status(404).json({ error: 'RFQ not found.' });
      return;
    }

    const lines = (
      await db.execute(sql`
        SELECT l.*, p.sku, p.name AS product_name
        FROM rfq_lines l
        JOIN products p ON p.id = l.product_id
        WHERE l.rfq_id = ${id} AND l.business_id = ${businessId}
      `)
    ).rows;

    const invitedSuppliers = (
      await db.execute(sql`
        SELECT rs.*, c.name AS supplier_name, c.code AS supplier_code
        FROM rfq_suppliers rs
        JOIN contacts c ON c.id = rs.supplier_id
        WHERE rs.rfq_id = ${id} AND rs.business_id = ${businessId}
      `)
    ).rows;

    const quotes = (
      await db.execute(sql`
        SELECT sq.*, c.name AS supplier_name
        FROM supplier_quotations sq
        JOIN contacts c ON c.id = sq.supplier_id
        WHERE sq.rfq_id = ${id} AND sq.business_id = ${businessId}
        ORDER BY sq.total_amount ASC
      `)
    ).rows;

    const quoteLines = (
      await db.execute(sql`
        SELECT ql.*
        FROM supplier_quotation_lines ql
        JOIN supplier_quotations sq ON sq.id = ql.quotation_id
        WHERE sq.rfq_id = ${id} AND ql.business_id = ${businessId}
      `)
    ).rows;

    res.json({ rfq, lines, invitedSuppliers, quotes, quoteLines });
  } catch (err) {
    handleError(res, err);
  }
});

router.post('/businesses/:businessId/procurement/rfqs', async (req: AuthRequest, res: Response) => {
  try {
    const businessId = paramStr(req, 'businessId');
    const authz = await authorizeBusinessPermission(req, res, businessId, 'procurement.purchasing.create');
    if (!authz.ok) return;
    const body = z
      .object({
        requisitionId: z.string().uuid().nullable().optional(),
        warehouseId: z.string().uuid().nullable().optional(),
        title: z.string().min(2).max(200),
        issueDate: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
        dueDate: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).nullable().optional(),
        notes: optRichText,
        supplierIds: z.array(z.string().uuid()).min(1),
        lines: z
          .array(
            z.object({
              productId: z.string().uuid(),
              description: z.string().min(1).max(300),
              quantity: z.union([z.number(), z.string()]),
            }),
          )
          .min(1),
      })
      .parse(req.body);

    const created = await db.transaction(async (tx) => {
      const rfqNumber = await nextDocumentNumber(tx, businessId, 'RFQ', 'RFQ-', 'Request for Quotation');
      const [rfq] = await tx
        .insert(rfqs)
        .values({
          businessId,
          warehouseId: body.warehouseId ?? null,
          requisitionId: body.requisitionId ?? null,
          rfqNumber,
          title: body.title,
          issueDate: body.issueDate,
          dueDate: body.dueDate ?? null,
          status: 'SENT',
          notes: body.notes ?? null,
          createdBy: req.authUser!.id,
        })
        .returning();

      for (const sid of [...new Set(body.supplierIds)]) {
        const [sup] = await tx
          .select({ id: contacts.id })
          .from(contacts)
          .where(and(eq(contacts.id, sid), eq(contacts.businessId, businessId)))
          .limit(1);
        if (!sup) throw new ProcurementError('One or more suppliers do not belong to this business.', 400);
        await tx.insert(rfqSuppliers).values({ rfqId: rfq.id, businessId, supplierId: sid, status: 'INVITED' });
      }

      for (const l of body.lines) {
        const qty = new Decimal(l.quantity);
        if (qty.lte(0)) throw new ProcurementError('RFQ line quantity must be greater than zero.');
        await tx.insert(rfqLines).values({
          rfqId: rfq.id,
          businessId,
          productId: l.productId,
          description: l.description,
          quantity: qty.toFixed(6),
        });
      }

      await writeAuditLog(
        {
          businessId,
          userId: req.authUser!.id,
          userEmail: req.authUser!.email,
          module: 'procurement',
          entityType: 'rfq',
          entityId: rfq.id,
          action: 'CREATE',
          summary: `Issued RFQ ${rfqNumber}: ${body.title} to ${body.supplierIds.length} supplier(s)`,
        },
        tx,
      );

      return rfq;
    });

    res.status(201).json({ rfq: created });
  } catch (err) {
    handleError(res, err);
  }
});

router.post('/businesses/:businessId/procurement/rfqs/:id/quotations', async (req: AuthRequest, res: Response) => {
  try {
    const businessId = paramStr(req, 'businessId');
    const rfqId = paramStr(req, 'id');
    const authz = await authorizeBusinessPermission(req, res, businessId, 'procurement.purchasing.create');
    if (!authz.ok) return;
    const body = z
      .object({
        supplierId: z.string().uuid(),
        supplierRef: z.string().max(100).optional(),
        quoteDate: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
        validUntil: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).nullable().optional(),
        leadTimeDays: z.number().int().min(0).max(365).default(7),
        paymentTermsDays: z.number().int().min(0).max(365).default(30),
        notes: optRichText,
        lines: z
          .array(
            z.object({
              rfqLineId: z.string().uuid().nullable().optional(),
              productId: z.string().uuid(),
              description: z.string().min(1).max(300),
              quantity: z.union([z.number(), z.string()]),
              bonusQuantity: z.union([z.number(), z.string()]).optional(),
              unitPrice: z.union([z.number(), z.string()]),
              discountPercent: z.union([z.number(), z.string()]).optional(),
              taxCodeId: z.string().uuid().nullable().optional(),
            }),
          )
          .min(1),
      })
      .parse(req.body);

    const quote = await db.transaction(async (tx) => {
      const [rfq] = await tx
        .select()
        .from(rfqs)
        .where(and(eq(rfqs.id, rfqId), eq(rfqs.businessId, businessId)))
        .limit(1);
      if (!rfq) throw new ProcurementError('RFQ not found.', 404);
      if (rfq.status === 'AWARDED') throw new ProcurementError('This RFQ is already awarded.', 409);

      const taxMap = await loadTaxRateMap(
        tx,
        businessId,
        body.lines.map((l) => l.taxCodeId),
      );
      const quoteNumber = await nextDocumentNumber(tx, businessId, 'SUPPLIER_QUOTE', 'SQ-', 'Supplier Quotation');

      let subtotal = new Decimal(0);
      let discountAmount = new Decimal(0);
      let taxAmount = new Decimal(0);
      let totalAmount = new Decimal(0);
      const computed = body.lines.map((l) => {
        const rate = l.taxCodeId ? (taxMap.get(l.taxCodeId) ?? new Decimal(0)) : new Decimal(0);
        const calc = calcLineTotals(l.quantity, l.unitPrice, l.discountPercent ?? 0, rate);
        subtotal = subtotal.plus(calc.gross);
        discountAmount = discountAmount.plus(calc.discountAmount);
        taxAmount = taxAmount.plus(calc.taxAmount);
        totalAmount = totalAmount.plus(calc.total);
        return { l, calc };
      });

      const [sq] = await tx
        .insert(supplierQuotations)
        .values({
          businessId,
          rfqId,
          supplierId: body.supplierId,
          quoteNumber,
          supplierRef: body.supplierRef ?? null,
          quoteDate: body.quoteDate,
          validUntil: body.validUntil ?? null,
          leadTimeDays: body.leadTimeDays,
          paymentTermsDays: body.paymentTermsDays,
          subtotal: subtotal.toFixed(4),
          discountAmount: discountAmount.toFixed(4),
          taxAmount: taxAmount.toFixed(4),
          totalAmount: totalAmount.toFixed(4),
          status: 'SUBMITTED',
          notes: body.notes ?? null,
          createdBy: req.authUser!.id,
        })
        .returning();

      for (const item of computed) {
        await tx.insert(supplierQuotationLines).values({
          quotationId: sq.id,
          businessId,
          rfqLineId: item.l.rfqLineId ?? null,
          productId: item.l.productId,
          description: item.l.description,
          quantity: item.calc.qty.toFixed(6),
          bonusQuantity: new Decimal(item.l.bonusQuantity || 0).toFixed(6),
          unitPrice: item.calc.price.toFixed(6),
          discountPercent: item.calc.discPct.toFixed(4),
          taxCodeId: item.l.taxCodeId ?? null,
          taxRate: item.calc.rate.toFixed(4),
          taxAmount: item.calc.taxAmount.toFixed(4),
          lineTotal: item.calc.total.toFixed(4),
        });
      }

      await tx
        .update(rfqSuppliers)
        .set({ status: 'QUOTED' })
        .where(and(eq(rfqSuppliers.rfqId, rfqId), eq(rfqSuppliers.supplierId, body.supplierId)));

      return sq;
    });

    res.status(201).json({ quotation: quote });
  } catch (err) {
    handleError(res, err);
  }
});

router.post('/businesses/:businessId/procurement/quotations/:id/award', async (req: AuthRequest, res: Response) => {
  try {
    const businessId = paramStr(req, 'businessId');
    const quotationId = paramStr(req, 'id');
    const authz = await authorizeBusinessPermission(req, res, businessId, 'procurement.purchasing.approve');
    if (!authz.ok) return;
    const body = z
      .object({
        warehouseId: z.string().uuid(),
        expectedDeliveryDate: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).nullable().optional(),
      })
      .parse(req.body);

    const po = await db.transaction(async (tx) =>
      awardQuotationAndCreatePo(tx, {
        businessId,
        quotationId,
        warehouseId: body.warehouseId,
        expectedDeliveryDate: body.expectedDeliveryDate ?? null,
        actorUserId: req.authUser!.id,
        actorEmail: req.authUser!.email,
      }),
    );

    res.status(201).json({ purchaseOrder: po });
  } catch (err) {
    handleError(res, err);
  }
});

// =============================================================================
// 3. PURCHASE ORDERS (PO)
// =============================================================================
router.get('/businesses/:businessId/procurement/purchase-orders', async (req: AuthRequest, res: Response) => {
  try {
    const businessId = paramStr(req, 'businessId');
    const authz = await authorizeBusinessPermission(req, res, businessId, 'procurement.purchasing.view');
    if (!authz.ok) return;
    const rows = (
      await db.execute(sql`
        SELECT po.*, c.name AS supplier_name, w.name AS warehouse_name,
          (SELECT count(*)::int FROM purchase_order_lines l WHERE l.purchase_order_id = po.id) AS line_count
        FROM purchase_orders po
        JOIN contacts c ON c.id = po.supplier_id
        JOIN warehouses w ON w.id = po.warehouse_id
        WHERE po.business_id = ${businessId}
        ORDER BY po.created_at DESC
        LIMIT 200
      `)
    ).rows;
    res.json({ purchaseOrders: rows });
  } catch (err) {
    handleError(res, err);
  }
});

router.get('/businesses/:businessId/procurement/purchase-orders/:id', async (req: AuthRequest, res: Response) => {
  try {
    const businessId = paramStr(req, 'businessId');
    const id = paramStr(req, 'id');
    const authz = await authorizeBusinessPermission(req, res, businessId, 'procurement.purchasing.view');
    if (!authz.ok) return;
    const [po] = await db
      .select()
      .from(purchaseOrders)
      .where(and(eq(purchaseOrders.id, id), eq(purchaseOrders.businessId, businessId)))
      .limit(1);
    if (!po) {
      res.status(404).json({ error: 'Purchase order not found.' });
      return;
    }
    const lines = (
      await db.execute(sql`
        SELECT l.*, p.sku, p.name AS product_name
        FROM purchase_order_lines l
        JOIN products p ON p.id = l.product_id
        WHERE l.purchase_order_id = ${id} AND l.business_id = ${businessId}
      `)
    ).rows;
    res.json({ purchaseOrder: po, lines });
  } catch (err) {
    handleError(res, err);
  }
});

router.post('/businesses/:businessId/procurement/purchase-orders', async (req: AuthRequest, res: Response) => {
  try {
    const businessId = paramStr(req, 'businessId');
    const authz = await authorizeBusinessPermission(req, res, businessId, 'procurement.purchasing.create');
    if (!authz.ok) return;
    const body = z
      .object({
        supplierId: z.string().uuid(),
        warehouseId: z.string().uuid(),
        requisitionId: z.string().uuid().nullable().optional(),
        orderDate: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
        expectedDeliveryDate: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).nullable().optional(),
        paymentTermsDays: z.number().int().min(0).max(365).default(30),
        notes: optRichText,
        lines: z
          .array(
            z.object({
              productId: z.string().uuid(),
              description: z.string().min(1).max(300),
              quantity: z.union([z.number(), z.string()]),
              bonusQuantity: z.union([z.number(), z.string()]).optional(),
              unitPrice: z.union([z.number(), z.string()]),
              discountPercent: z.union([z.number(), z.string()]).optional(),
              taxCodeId: z.string().uuid().nullable().optional(),
            }),
          )
          .min(1),
      })
      .parse(req.body);

    const po = await db.transaction(async (tx) => {
      const [wh] = await tx
        .select()
        .from(warehouses)
        .where(and(eq(warehouses.id, body.warehouseId), eq(warehouses.businessId, businessId)))
        .limit(1);
      if (!wh) throw new ProcurementError('Warehouse not found.', 400);

      const [sup] = await tx
        .select()
        .from(contacts)
        .where(and(eq(contacts.id, body.supplierId), eq(contacts.businessId, businessId)))
        .limit(1);
      if (!sup || sup.contactType === 'CUSTOMER') throw new ProcurementError('Select a valid supplier.', 400);

      const taxMap = await loadTaxRateMap(
        tx,
        businessId,
        body.lines.map((l) => l.taxCodeId),
      );

      let subtotal = new Decimal(0);
      let discountAmount = new Decimal(0);
      let taxAmount = new Decimal(0);
      let totalAmount = new Decimal(0);
      const computed = body.lines.map((l) => {
        const rate = l.taxCodeId ? (taxMap.get(l.taxCodeId) ?? new Decimal(0)) : new Decimal(0);
        const calc = calcLineTotals(l.quantity, l.unitPrice, l.discountPercent ?? 0, rate);
        subtotal = subtotal.plus(calc.gross);
        discountAmount = discountAmount.plus(calc.discountAmount);
        taxAmount = taxAmount.plus(calc.taxAmount);
        totalAmount = totalAmount.plus(calc.total);
        return { l, calc };
      });

      const poNumber = await nextDocumentNumber(tx, businessId, 'PURCHASE_ORDER', 'PO-', 'Purchase Order');
      const [created] = await tx
        .insert(purchaseOrders)
        .values({
          businessId,
          branchId: wh.branchId,
          warehouseId: wh.id,
          supplierId: sup.id,
          requisitionId: body.requisitionId ?? null,
          poNumber,
          orderDate: body.orderDate,
          expectedDeliveryDate: body.expectedDeliveryDate ?? null,
          status: 'DRAFT',
          subtotal: subtotal.toFixed(4),
          discountAmount: discountAmount.toFixed(4),
          taxAmount: taxAmount.toFixed(4),
          totalAmount: totalAmount.toFixed(4),
          paymentTermsDays: body.paymentTermsDays,
          notes: body.notes ?? null,
          createdBy: req.authUser!.id,
        })
        .returning();

      for (const item of computed) {
        await tx.insert(purchaseOrderLines).values({
          purchaseOrderId: created.id,
          businessId,
          productId: item.l.productId,
          description: item.l.description,
          quantity: item.calc.qty.toFixed(6),
          bonusQuantity: new Decimal(item.l.bonusQuantity || 0).toFixed(6),
          unitPrice: item.calc.price.toFixed(6),
          discountPercent: item.calc.discPct.toFixed(4),
          taxCodeId: item.l.taxCodeId ?? null,
          taxRate: item.calc.rate.toFixed(4),
          taxAmount: item.calc.taxAmount.toFixed(4),
          lineTotal: item.calc.total.toFixed(4),
        });
      }

      if (body.requisitionId) {
        await tx
          .update(purchaseRequisitions)
          .set({ status: 'CONVERTED', updatedAt: new Date() })
          .where(and(eq(purchaseRequisitions.id, body.requisitionId), eq(purchaseRequisitions.businessId, businessId)));
      }

      await writeAuditLog(
        {
          businessId,
          branchId: wh.branchId,
          userId: req.authUser!.id,
          userEmail: req.authUser!.email,
          module: 'procurement',
          entityType: 'purchase_order',
          entityId: created.id,
          action: 'CREATE',
          summary: `Created PO ${poNumber} for ${sup.name} (${totalAmount.toFixed(2)})`,
        },
        tx,
      );

      return created;
    });

    res.status(201).json({ purchaseOrder: po });
  } catch (err) {
    handleError(res, err);
  }
});

router.post('/businesses/:businessId/procurement/purchase-orders/:id/action', async (req: AuthRequest, res: Response) => {
  try {
    const businessId = paramStr(req, 'businessId');
    const id = paramStr(req, 'id');
    const body = z.object({ action: z.enum(['APPROVE', 'CANCEL', 'CLOSE']) }).parse(req.body);
    const perm =
      body.action === 'APPROVE' ? 'procurement.purchasing.approve' : 'procurement.purchasing.cancel';
    const authz = await authorizeBusinessPermission(req, res, businessId, perm);
    if (!authz.ok) return;

    const updated = await db.transaction(async (tx) => {
      const [po] = await tx
        .select()
        .from(purchaseOrders)
        .where(and(eq(purchaseOrders.id, id), eq(purchaseOrders.businessId, businessId)))
        .limit(1);
      if (!po) throw new ProcurementError('Purchase order not found.', 404);

      if (body.action === 'APPROVE') {
        if (po.status !== 'DRAFT') throw new ProcurementError('Only draft POs can be approved.', 409);
        const [r] = await tx
          .update(purchaseOrders)
          .set({ status: 'APPROVED', approvedBy: req.authUser!.id, approvedAt: new Date(), updatedAt: new Date() })
          .where(eq(purchaseOrders.id, id))
          .returning();
        await writeAuditLog(
          {
            businessId,
            branchId: po.branchId,
            userId: req.authUser!.id,
            userEmail: req.authUser!.email,
            module: 'procurement',
            entityType: 'purchase_order',
            entityId: po.id,
            action: 'APPROVE',
            summary: `Approved Purchase Order ${po.poNumber}`,
          },
          tx,
        );
        return r;
      }

      if (body.action === 'CANCEL') {
        if (!['DRAFT', 'APPROVED'].includes(po.status)) {
          throw new ProcurementError('Cannot cancel a PO that already has receipts.', 409);
        }
        const [r] = await tx
          .update(purchaseOrders)
          .set({ status: 'CANCELLED', updatedAt: new Date() })
          .where(eq(purchaseOrders.id, id))
          .returning();
        return r;
      }

      const [r] = await tx
        .update(purchaseOrders)
        .set({ status: 'CLOSED', updatedAt: new Date() })
        .where(eq(purchaseOrders.id, id))
        .returning();
      return r;
    });

    res.json({ purchaseOrder: updated });
  } catch (err) {
    handleError(res, err);
  }
});

// =============================================================================
// 4. GOODS RECEIVED NOTES (GRN)
// =============================================================================
router.get('/businesses/:businessId/procurement/grns', async (req: AuthRequest, res: Response) => {
  try {
    const businessId = paramStr(req, 'businessId');
    const authz = await authorizeBusinessPermission(req, res, businessId, 'procurement.purchasing.view');
    if (!authz.ok) return;
    const rows = (
      await db.execute(sql`
        SELECT g.*, c.name AS supplier_name, w.name AS warehouse_name, po.po_number
        FROM goods_received_notes g
        JOIN contacts c ON c.id = g.supplier_id
        JOIN warehouses w ON w.id = g.warehouse_id
        LEFT JOIN purchase_orders po ON po.id = g.purchase_order_id
        WHERE g.business_id = ${businessId}
        ORDER BY g.posted_at DESC
        LIMIT 200
      `)
    ).rows;
    res.json({ grns: rows });
  } catch (err) {
    handleError(res, err);
  }
});

router.get('/businesses/:businessId/procurement/grns/:id', async (req: AuthRequest, res: Response) => {
  try {
    const businessId = paramStr(req, 'businessId');
    const id = paramStr(req, 'id');
    const authz = await authorizeBusinessPermission(req, res, businessId, 'procurement.purchasing.view');
    if (!authz.ok) return;
    const [grn] = await db
      .select()
      .from(goodsReceivedNotes)
      .where(and(eq(goodsReceivedNotes.id, id), eq(goodsReceivedNotes.businessId, businessId)))
      .limit(1);
    if (!grn) {
      res.status(404).json({ error: 'GRN not found.' });
      return;
    }
    const lines = (
      await db.execute(sql`
        SELECT l.*, p.sku, p.name AS product_name, p.tax_code_id
        FROM goods_received_note_lines l
        JOIN products p ON p.id = l.product_id
        WHERE l.grn_id = ${id} AND l.business_id = ${businessId}
      `)
    ).rows;
    res.json({ grn, lines });
  } catch (err) {
    handleError(res, err);
  }
});

router.post('/businesses/:businessId/procurement/grns', async (req: AuthRequest, res: Response) => {
  try {
    const businessId = paramStr(req, 'businessId');
    const authz = await authorizeBusinessPermission(req, res, businessId, 'procurement.purchasing.create');
    if (!authz.ok) return;
    const body = z
      .object({
        warehouseId: z.string().uuid(),
        supplierId: z.string().uuid(),
        purchaseOrderId: z.string().uuid().nullable().optional(),
        receivedDate: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
        deliveryNoteRef: z.string().max(100).optional(),
        onTimeRating: z.number().int().min(1).max(5).nullable().optional(),
        qualityRating: z.number().int().min(1).max(5).nullable().optional(),
        notes: optRichText,
        lines: z
          .array(
            z.object({
              purchaseOrderLineId: z.string().uuid().nullable().optional(),
              productId: z.string().uuid(),
              receivedQty: z.union([z.number(), z.string()]),
              bonusQty: z.union([z.number(), z.string()]).optional(),
              unitCost: z.union([z.number(), z.string()]),
              batchNumber: z.string().max(100).nullable().optional(),
              expiryDate: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).nullable().optional(),
              notes: z.string().max(500).optional(),
            }),
          )
          .min(1),
      })
      .parse(req.body);

    const grn = await db.transaction(async (tx) =>
      postGrn(tx, {
        businessId,
        ...body,
        actorUserId: req.authUser!.id,
        actorEmail: req.authUser!.email,
      }),
    );

    res.status(201).json({ grn });
  } catch (err) {
    handleError(res, err);
  }
});

// =============================================================================
// 5. SUPPLIER INVOICES & 3-WAY MATCHING
// =============================================================================
router.get('/businesses/:businessId/procurement/invoices', async (req: AuthRequest, res: Response) => {
  try {
    const businessId = paramStr(req, 'businessId');
    const authz = await authorizeBusinessPermission(req, res, businessId, 'procurement.purchasing.view');
    if (!authz.ok) return;
    const rows = (
      await db.execute(sql`
        SELECT si.*, c.name AS supplier_name, po.po_number, g.grn_number
        FROM supplier_invoices si
        JOIN contacts c ON c.id = si.supplier_id
        LEFT JOIN purchase_orders po ON po.id = si.purchase_order_id
        LEFT JOIN goods_received_notes g ON g.id = si.grn_id
        WHERE si.business_id = ${businessId}
        ORDER BY si.posted_at DESC
        LIMIT 200
      `)
    ).rows;
    res.json({ invoices: rows });
  } catch (err) {
    handleError(res, err);
  }
});

router.post('/businesses/:businessId/procurement/invoices', async (req: AuthRequest, res: Response) => {
  try {
    const businessId = paramStr(req, 'businessId');
    const authz = await authorizeBusinessPermission(req, res, businessId, 'procurement.purchasing.create');
    if (!authz.ok) return;
    const body = z
      .object({
        supplierId: z.string().uuid(),
        purchaseOrderId: z.string().uuid().nullable().optional(),
        grnId: z.string().uuid().nullable().optional(),
        supplierInvoiceRef: z.string().min(1).max(100),
        invoiceDate: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
        dueDate: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
        overrideVariance: z.boolean().optional(),
        notes: optRichText,
        lines: z
          .array(
            z.object({
              purchaseOrderLineId: z.string().uuid().nullable().optional(),
              grnLineId: z.string().uuid().nullable().optional(),
              productId: z.string().uuid().nullable().optional(),
              description: z.string().min(1).max(300),
              quantity: z.union([z.number(), z.string()]),
              unitPrice: z.union([z.number(), z.string()]),
              discountPercent: z.union([z.number(), z.string()]).optional(),
              taxCodeId: z.string().uuid().nullable().optional(),
            }),
          )
          .min(1),
      })
      .parse(req.body);

    if (body.overrideVariance) {
      const authz = await authorizeBusinessPermission(req, res, businessId, 'procurement.purchasing.approve');
    if (!authz.ok) return;
    }

    const invoice = await db.transaction(async (tx) =>
      postSupplierInvoice(tx, {
        businessId,
        ...body,
        actorUserId: req.authUser!.id,
        actorEmail: req.authUser!.email,
      }),
    );

    res.status(201).json({ invoice });
  } catch (err) {
    handleError(res, err);
  }
});

// =============================================================================
// 6. PURCHASE RETURNS (DEBIT NOTES)
// =============================================================================
router.get('/businesses/:businessId/procurement/returns', async (req: AuthRequest, res: Response) => {
  try {
    const businessId = paramStr(req, 'businessId');
    const authz = await authorizeBusinessPermission(req, res, businessId, 'procurement.purchasing.view');
    if (!authz.ok) return;
    const rows = (
      await db.execute(sql`
        SELECT r.*, c.name AS supplier_name, w.name AS warehouse_name, g.grn_number, si.invoice_number
        FROM purchase_returns r
        JOIN contacts c ON c.id = r.supplier_id
        JOIN warehouses w ON w.id = r.warehouse_id
        LEFT JOIN goods_received_notes g ON g.id = r.grn_id
        LEFT JOIN supplier_invoices si ON si.id = r.invoice_id
        WHERE r.business_id = ${businessId}
        ORDER BY r.posted_at DESC
        LIMIT 200
      `)
    ).rows;
    res.json({ returns: rows });
  } catch (err) {
    handleError(res, err);
  }
});

router.post('/businesses/:businessId/procurement/returns', async (req: AuthRequest, res: Response) => {
  try {
    const businessId = paramStr(req, 'businessId');
    const authz = await authorizeBusinessPermission(req, res, businessId, 'procurement.purchasing.create');
    if (!authz.ok) return;
    const body = z
      .object({
        warehouseId: z.string().uuid(),
        supplierId: z.string().uuid(),
        grnId: z.string().uuid().nullable().optional(),
        invoiceId: z.string().uuid().nullable().optional(),
        returnDate: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
        reason: z.string().min(2).max(500),
        lines: z
          .array(
            z.object({
              productId: z.string().uuid(),
              quantity: z.union([z.number(), z.string()]),
              unitCost: z.union([z.number(), z.string()]),
              taxCodeId: z.string().uuid().nullable().optional(),
              notes: z.string().max(300).optional(),
            }),
          )
          .min(1),
      })
      .parse(req.body);

    const ret = await db.transaction(async (tx) =>
      postPurchaseReturn(tx, {
        businessId,
        ...body,
        actorUserId: req.authUser!.id,
        actorEmail: req.authUser!.email,
      }),
    );

    res.status(201).json({ purchaseReturn: ret });
  } catch (err) {
    handleError(res, err);
  }
});

// =============================================================================
// 7. SUPPLIER PAYMENTS (PAYMENT VOUCHERS)
// =============================================================================
router.get('/businesses/:businessId/procurement/payments', async (req: AuthRequest, res: Response) => {
  try {
    const businessId = paramStr(req, 'businessId');
    const authz = await authorizeBusinessPermission(req, res, businessId, 'procurement.purchasing.view');
    if (!authz.ok) return;
    const rows = (
      await db.execute(sql`
        SELECT sp.*, c.name AS supplier_name, coa.name AS account_name, coa.code AS account_code
        FROM supplier_payments sp
        JOIN contacts c ON c.id = sp.supplier_id
        JOIN chart_of_accounts coa ON coa.id = sp.credit_account_id
        WHERE sp.business_id = ${businessId}
        ORDER BY sp.posted_at DESC
        LIMIT 200
      `)
    ).rows;

    const paymentAccounts = await db
      .select({ id: chartOfAccounts.id, code: chartOfAccounts.code, name: chartOfAccounts.name, subType: chartOfAccounts.subType })
      .from(chartOfAccounts)
      .where(and(eq(chartOfAccounts.businessId, businessId), eq(chartOfAccounts.accountType, 'ASSET')));

    res.json({
      payments: rows,
      paymentAccounts: paymentAccounts.filter((a) => ['CASH', 'BANK'].includes(a.subType)),
    });
  } catch (err) {
    handleError(res, err);
  }
});

router.post('/businesses/:businessId/procurement/payments', async (req: AuthRequest, res: Response) => {
  try {
    const businessId = paramStr(req, 'businessId');
    const authz = await authorizeBusinessPermission(req, res, businessId, 'procurement.purchasing.pay');
    if (!authz.ok) return;
    const body = z
      .object({
        supplierId: z.string().uuid(),
        paymentDate: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
        paymentMethod: z.enum(['BANK_TRANSFER', 'CASH', 'MOBILE_MONEY', 'CHEQUE']),
        creditAccountId: z.string().uuid().nullable().optional(),
        reference: z.string().max(100).optional(),
        notes: optRichText,
        allocations: z
          .array(
            z.object({
              invoiceId: z.string().uuid(),
              amount: z.union([z.number(), z.string()]),
            }),
          )
          .min(1),
      })
      .parse(req.body);

    const payment = await db.transaction(async (tx) =>
      postSupplierPayment(tx, {
        businessId,
        ...body,
        actorUserId: req.authUser!.id,
        actorEmail: req.authUser!.email,
      }),
    );

    res.status(201).json({ payment });
  } catch (err) {
    handleError(res, err);
  }
});

// Keep imports referenced for strict linting
void purchaseRequisitionLines;
void rfqLines;
void rfqSuppliers;
void supplierQuotations;
void supplierQuotationLines;
void goodsReceivedNoteLines;
void purchaseReturnLines;
void supplierEvaluations;

export default router;
