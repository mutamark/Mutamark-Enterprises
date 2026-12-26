import { Router, type Response } from 'express';
import { z } from 'zod';
import { and, desc, eq, sql } from 'drizzle-orm';
import { db } from '../../db/index.ts';
import {
  branches,
  businesses,
  businessSettings,
  chartOfAccounts,
  contacts,
  deliveryNotes,
  posHeldSales,
  posRegisters,
  posSessions,
  salesInvoiceLines,
  salesInvoicePayments,
  salesInvoices,
  salesOrderLines,
  salesOrders,
  salesQuotationLines,
  salesQuotations,
  salesReturns,
  warehouses,
} from '../../db/schema.ts';
import { authorizeBusinessPermission, requireAuth, type AuthRequest } from '../../middleware/auth.ts';
import { sanitizeRichTextServer } from '../../lib/rich-text.ts';
import { writeAuditLog } from '../audit.ts';
import { AccountingError } from '../services/accounting-engine.ts';
import { InventoryError } from '../services/inventory-engine.ts';
import { ProcurementError } from '../services/procurement-engine.ts';
import {
  closePosSession,
  convertQuotationToOrder,
  createSalesOrder,
  createSalesQuotation,
  openPosSession,
  postCustomerPayment,
  postDeliveryNote,
  postSalesInvoiceOrPosSale,
  postSalesReturn,
  SalesError,
} from '../services/sales-engine.ts';
import { ensureBusinessPhase2Defaults } from '../services/seed-phase2.ts';
import { generateUniqueCodeFromName } from '../../lib/sku-barcode.ts';

const router = Router();
router.use(requireAuth);

const optRichText = z
  .string()
  .max(20000)
  .optional()
  .nullable()
  .transform((v) => {
    if (!v) return null;
    const cleaned = sanitizeRichTextServer(v);
    return cleaned === '' ? null : cleaned;
  });

const dateSchema = z.string().regex(/^\d{4}-\d{2}-\d{2}$/, 'Use YYYY-MM-DD date format.');
const numLike = z.union([z.string(), z.number()]);

const salesLineSchema = z.object({
  salesOrderLineId: z.string().uuid().optional().nullable(),
  productId: z.string().uuid(),
  description: z.string().trim().max(300).optional().nullable(),
  quantity: numLike,
  unitPrice: numLike.optional().nullable(),
  discountPercent: numLike.optional().nullable(),
  taxCodeId: z.string().uuid().optional().nullable(),
});

const tenderPaymentSchema = z.object({
  paymentMethod: z.enum(['CASH', 'MOBILE_MONEY', 'BANK_TRANSFER', 'CARD', 'CHEQUE']),
  accountId: z.string().uuid().optional().nullable(),
  amount: numLike,
  reference: z.string().trim().max(120).optional().nullable(),
});

function paramStr(req: AuthRequest, key: string): string {
  const val = req.params[key];
  return Array.isArray(val) ? val[0] : val ?? '';
}

function handleError(res: Response, err: unknown) {
  if (
    err instanceof SalesError ||
    err instanceof ProcurementError ||
    err instanceof AccountingError ||
    err instanceof InventoryError
  ) {
    res.status(err.status).json({ error: err.message });
    return;
  }
  if (err instanceof z.ZodError) {
    res.status(400).json({ error: err.issues[0]?.message ?? 'Invalid input.' });
    return;
  }
  const pgCode =
    (err as { code?: string; cause?: { code?: string } })?.code ??
    (err as { cause?: { code?: string } })?.cause?.code;
  if (pgCode === '23505') {
    res.status(409).json({ error: 'A duplicate document number or code already exists.' });
    return;
  }
  if (pgCode === '22P02') {
    res.status(400).json({ error: 'Invalid identifier format.' });
    return;
  }
  console.error('[Sales/POS API]', err);
  res.status(500).json({ error: 'An unexpected error occurred while processing the sales operation.' });
}

// =============================================================================
// SALES SUMMARY & KPI OVERVIEW
// =============================================================================
router.get('/businesses/:businessId/sales/summary', async (req: AuthRequest, res: Response) => {
  try {
    const businessId = paramStr(req, 'businessId');
    const authz = await authorizeBusinessPermission(req, res, businessId, 'sales.sales_pos.view');
    if (!authz.ok) return;

    await ensureBusinessPhase2Defaults(businessId);

    const summaryRes = await db.execute(sql`
      SELECT
        (SELECT COUNT(*)::int FROM sales_quotations WHERE business_id = ${businessId} AND status IN ('DRAFT','SENT','APPROVED')) AS open_quotations,
        (SELECT COUNT(*)::int FROM sales_orders WHERE business_id = ${businessId} AND status IN ('DRAFT','CONFIRMED','PARTIALLY_DELIVERED')) AS open_orders,
        (SELECT COUNT(*)::int FROM pos_sessions WHERE business_id = ${businessId} AND status = 'OPEN') AS open_pos_sessions,
        (SELECT COALESCE(SUM(balance_due), 0)::text FROM sales_invoices WHERE business_id = ${businessId} AND status <> 'VOIDED') AS total_receivables,
        (SELECT COALESCE(SUM(balance_due), 0)::text FROM sales_invoices WHERE business_id = ${businessId} AND status <> 'VOIDED' AND balance_due > 0 AND due_date < CURRENT_DATE) AS overdue_receivables,
        (SELECT COALESCE(SUM(total_amount), 0)::text FROM sales_invoices WHERE business_id = ${businessId} AND status <> 'VOIDED' AND date_trunc('month', invoice_date::timestamp) = date_trunc('month', CURRENT_DATE::timestamp)) AS month_sales,
        (SELECT COALESCE(SUM(total_amount), 0)::text FROM sales_invoices WHERE business_id = ${businessId} AND status <> 'VOIDED' AND sale_channel = 'POS' AND invoice_date = CURRENT_DATE) AS today_pos_sales,
        (SELECT COALESCE(SUM(total_amount - tax_amount - total_cogs), 0)::text FROM sales_invoices WHERE business_id = ${businessId} AND status <> 'VOIDED' AND date_trunc('month', invoice_date::timestamp) = date_trunc('month', CURRENT_DATE::timestamp)) AS month_gross_profit
    `);
    res.json({ summary: summaryRes.rows[0] ?? {} });
  } catch (err) {
    handleError(res, err);
  }
});

// =============================================================================
// QUOTATIONS & PROFORMA INVOICES
// =============================================================================
router.get('/businesses/:businessId/sales/quotations', async (req: AuthRequest, res: Response) => {
  try {
    const businessId = paramStr(req, 'businessId');
    const authz = await authorizeBusinessPermission(req, res, businessId, 'sales.sales_pos.view');
    if (!authz.ok) return;

    const rows = await db.execute(sql`
      SELECT q.*, c.name AS customer_name, c.code AS customer_code, w.name AS warehouse_name
      FROM sales_quotations q
      JOIN contacts c ON c.id = q.customer_id
      LEFT JOIN warehouses w ON w.id = q.warehouse_id
      WHERE q.business_id = ${businessId}
      ORDER BY q.created_at DESC
      LIMIT 250
    `);
    res.json({ quotations: rows.rows });
  } catch (err) {
    handleError(res, err);
  }
});

router.get('/businesses/:businessId/sales/quotations/:id', async (req: AuthRequest, res: Response) => {
  try {
    const businessId = paramStr(req, 'businessId');
    const id = paramStr(req, 'id');
    const authz = await authorizeBusinessPermission(req, res, businessId, 'sales.sales_pos.view');
    if (!authz.ok) return;

    const [quotation] = await db
      .select()
      .from(salesQuotations)
      .where(and(eq(salesQuotations.id, id), eq(salesQuotations.businessId, businessId)))
      .limit(1);
    if (!quotation) {
      res.status(404).json({ error: 'Quotation not found.' });
      return;
    }
    const lines = await db
      .select()
      .from(salesQuotationLines)
      .where(eq(salesQuotationLines.quotationId, quotation.id));
    res.json({ quotation, lines });
  } catch (err) {
    handleError(res, err);
  }
});

router.post('/businesses/:businessId/sales/quotations', async (req: AuthRequest, res: Response) => {
  try {
    const businessId = paramStr(req, 'businessId');
    const authz = await authorizeBusinessPermission(req, res, businessId, 'sales.sales_pos.create');
    if (!authz.ok) return;

    const body = z
      .object({
        customerId: z.string().uuid(),
        warehouseId: z.string().uuid().optional().nullable(),
        docType: z.enum(['QUOTATION', 'PROFORMA']).default('QUOTATION'),
        quoteDate: dateSchema,
        validUntil: dateSchema.optional().nullable().or(z.literal('')).transform((v) => v || null),
        taxInclusive: z.boolean().default(false),
        terms: optRichText,
        notes: optRichText,
        lines: z.array(salesLineSchema).min(1),
      })
      .parse(req.body);

    const quotation = await db.transaction(async (tx) =>
      createSalesQuotation(tx, {
        businessId,
        ...body,
        actorUserId: req.authUser!.id,
        actorEmail: req.authUser!.email,
      }),
    );
    res.status(201).json({ quotation });
  } catch (err) {
    handleError(res, err);
  }
});

router.post('/businesses/:businessId/sales/quotations/:id/status', async (req: AuthRequest, res: Response) => {
  try {
    const businessId = paramStr(req, 'businessId');
    const id = paramStr(req, 'id');
    const authz = await authorizeBusinessPermission(req, res, businessId, 'sales.sales_pos.approve');
    if (!authz.ok) return;

    const { status } = z.object({ status: z.enum(['SENT', 'APPROVED', 'REJECTED', 'EXPIRED']) }).parse(req.body);
    const updated = await db.transaction(async (tx) => {
      const [existing] = await tx
        .select()
        .from(salesQuotations)
        .where(and(eq(salesQuotations.id, id), eq(salesQuotations.businessId, businessId)))
        .limit(1);
      if (!existing) throw new SalesError('Quotation not found.', 404);
      if (existing.status === 'CONVERTED') throw new SalesError('Converted quotations cannot be changed.', 409);

      const [row] = await tx
        .update(salesQuotations)
        .set({
          status,
          approvedBy: status === 'APPROVED' ? req.authUser!.id : existing.approvedBy,
          approvedAt: status === 'APPROVED' ? new Date() : existing.approvedAt,
          updatedAt: new Date(),
        })
        .where(eq(salesQuotations.id, existing.id))
        .returning();

      await writeAuditLog(
        {
          businessId,
          branchId: existing.branchId,
          userId: req.authUser!.id,
          userEmail: req.authUser!.email,
          module: 'sales',
          entityType: 'sales_quotation',
          entityId: existing.id,
          action: status === 'APPROVED' ? 'APPROVE' : status === 'REJECTED' ? 'REJECT' : 'UPDATE',
          summary: `Updated ${existing.quoteNumber} status to ${status}`,
        },
        tx,
      );
      return row;
    });
    res.json({ quotation: updated });
  } catch (err) {
    handleError(res, err);
  }
});

router.post('/businesses/:businessId/sales/quotations/:id/convert-to-order', async (req: AuthRequest, res: Response) => {
  try {
    const businessId = paramStr(req, 'businessId');
    const id = paramStr(req, 'id');
    const authz = await authorizeBusinessPermission(req, res, businessId, 'sales.sales_pos.create');
    if (!authz.ok) return;

    const body = z
      .object({
        warehouseId: z.string().uuid(),
        expectedDeliveryDate: dateSchema.optional().nullable().or(z.literal('')).transform((v) => v || null),
      })
      .parse(req.body);

    const order = await db.transaction(async (tx) =>
      convertQuotationToOrder(tx, {
        businessId,
        quotationId: id,
        warehouseId: body.warehouseId,
        expectedDeliveryDate: body.expectedDeliveryDate,
        actorUserId: req.authUser!.id,
        actorEmail: req.authUser!.email,
      }),
    );
    res.status(201).json({ order });
  } catch (err) {
    handleError(res, err);
  }
});

// =============================================================================
// SALES ORDERS
// =============================================================================
router.get('/businesses/:businessId/sales/orders', async (req: AuthRequest, res: Response) => {
  try {
    const businessId = paramStr(req, 'businessId');
    const authz = await authorizeBusinessPermission(req, res, businessId, 'sales.sales_pos.view');
    if (!authz.ok) return;

    const rows = await db.execute(sql`
      SELECT o.*, c.name AS customer_name, c.code AS customer_code, w.name AS warehouse_name
      FROM sales_orders o
      JOIN contacts c ON c.id = o.customer_id
      JOIN warehouses w ON w.id = o.warehouse_id
      WHERE o.business_id = ${businessId}
      ORDER BY o.created_at DESC
      LIMIT 250
    `);
    res.json({ orders: rows.rows });
  } catch (err) {
    handleError(res, err);
  }
});

router.get('/businesses/:businessId/sales/orders/:id', async (req: AuthRequest, res: Response) => {
  try {
    const businessId = paramStr(req, 'businessId');
    const id = paramStr(req, 'id');
    const authz = await authorizeBusinessPermission(req, res, businessId, 'sales.sales_pos.view');
    if (!authz.ok) return;

    const [order] = await db
      .select()
      .from(salesOrders)
      .where(and(eq(salesOrders.id, id), eq(salesOrders.businessId, businessId)))
      .limit(1);
    if (!order) {
      res.status(404).json({ error: 'Sales Order not found.' });
      return;
    }
    const lines = await db.select().from(salesOrderLines).where(eq(salesOrderLines.salesOrderId, order.id));
    res.json({ order, lines });
  } catch (err) {
    handleError(res, err);
  }
});

router.post('/businesses/:businessId/sales/orders', async (req: AuthRequest, res: Response) => {
  try {
    const businessId = paramStr(req, 'businessId');
    const authz = await authorizeBusinessPermission(req, res, businessId, 'sales.sales_pos.create');
    if (!authz.ok) return;

    const body = z
      .object({
        customerId: z.string().uuid(),
        warehouseId: z.string().uuid(),
        orderDate: dateSchema,
        expectedDeliveryDate: dateSchema.optional().nullable().or(z.literal('')).transform((v) => v || null),
        customerReference: z.string().trim().max(120).optional().nullable(),
        shippingAddress: z.string().trim().max(300).optional().nullable(),
        taxInclusive: z.boolean().default(false),
        notes: optRichText,
        lines: z.array(salesLineSchema).min(1),
      })
      .parse(req.body);

    const order = await db.transaction(async (tx) =>
      createSalesOrder(tx, {
        businessId,
        ...body,
        actorUserId: req.authUser!.id,
        actorEmail: req.authUser!.email,
      }),
    );
    res.status(201).json({ order });
  } catch (err) {
    handleError(res, err);
  }
});

router.post('/businesses/:businessId/sales/orders/:id/status', async (req: AuthRequest, res: Response) => {
  try {
    const businessId = paramStr(req, 'businessId');
    const id = paramStr(req, 'id');
    const authz = await authorizeBusinessPermission(req, res, businessId, 'sales.sales_pos.approve');
    if (!authz.ok) return;

    const { status } = z.object({ status: z.enum(['CONFIRMED', 'CANCELLED']) }).parse(req.body);
    const updated = await db.transaction(async (tx) => {
      const [existing] = await tx
        .select()
        .from(salesOrders)
        .where(and(eq(salesOrders.id, id), eq(salesOrders.businessId, businessId)))
        .limit(1);
      if (!existing) throw new SalesError('Sales Order not found.', 404);
      if (['DELIVERED', 'INVOICED', 'CANCELLED'].includes(existing.status)) {
        throw new SalesError(`Cannot change status of Sales Order in status "${existing.status}".`, 409);
      }

      const [row] = await tx
        .update(salesOrders)
        .set({
          status,
          confirmedBy: status === 'CONFIRMED' ? req.authUser!.id : existing.confirmedBy,
          confirmedAt: status === 'CONFIRMED' ? new Date() : existing.confirmedAt,
          updatedAt: new Date(),
        })
        .where(eq(salesOrders.id, existing.id))
        .returning();

      await writeAuditLog(
        {
          businessId,
          branchId: existing.branchId,
          userId: req.authUser!.id,
          userEmail: req.authUser!.email,
          module: 'sales',
          entityType: 'sales_order',
          entityId: existing.id,
          action: status === 'CONFIRMED' ? 'APPROVE' : 'CANCEL',
          summary: `Updated Sales Order ${existing.orderNumber} status to ${status}`,
        },
        tx,
      );
      return row;
    });
    res.json({ order: updated });
  } catch (err) {
    handleError(res, err);
  }
});

// =============================================================================
// DELIVERY NOTES
// =============================================================================
router.get('/businesses/:businessId/sales/deliveries', async (req: AuthRequest, res: Response) => {
  try {
    const businessId = paramStr(req, 'businessId');
    const authz = await authorizeBusinessPermission(req, res, businessId, 'sales.sales_pos.view');
    if (!authz.ok) return;

    const rows = await db.execute(sql`
      SELECT d.*, c.name AS customer_name, w.name AS warehouse_name, o.order_number
      FROM delivery_notes d
      JOIN contacts c ON c.id = d.customer_id
      JOIN warehouses w ON w.id = d.warehouse_id
      LEFT JOIN sales_orders o ON o.id = d.sales_order_id
      WHERE d.business_id = ${businessId}
      ORDER BY d.posted_at DESC
      LIMIT 250
    `);
    res.json({ deliveries: rows.rows });
  } catch (err) {
    handleError(res, err);
  }
});

router.post('/businesses/:businessId/sales/deliveries', async (req: AuthRequest, res: Response) => {
  try {
    const businessId = paramStr(req, 'businessId');
    const authz = await authorizeBusinessPermission(req, res, businessId, 'sales.sales_pos.create');
    if (!authz.ok) return;

    const body = z
      .object({
        warehouseId: z.string().uuid(),
        customerId: z.string().uuid(),
        salesOrderId: z.string().uuid().optional().nullable(),
        deliveryDate: dateSchema,
        driverName: z.string().trim().max(120).optional().nullable(),
        vehicleNumber: z.string().trim().max(60).optional().nullable(),
        deliveryAddress: z.string().trim().max(300).optional().nullable(),
        notes: optRichText,
        lines: z
          .array(
            z.object({
              salesOrderLineId: z.string().uuid().optional().nullable(),
              productId: z.string().uuid(),
              quantity: numLike,
              notes: z.string().trim().max(240).optional().nullable(),
            }),
          )
          .min(1),
      })
      .parse(req.body);

    const delivery = await db.transaction(async (tx) =>
      postDeliveryNote(tx, {
        businessId,
        ...body,
        actorUserId: req.authUser!.id,
        actorEmail: req.authUser!.email,
      }),
    );
    res.status(201).json({ delivery });
  } catch (err) {
    handleError(res, err);
  }
});

// =============================================================================
// SALES INVOICES
// =============================================================================
router.get('/businesses/:businessId/sales/invoices', async (req: AuthRequest, res: Response) => {
  try {
    const businessId = paramStr(req, 'businessId');
    const authz = await authorizeBusinessPermission(req, res, businessId, 'sales.sales_pos.view');
    if (!authz.ok) return;

    const channel = typeof req.query['channel'] === 'string' ? req.query['channel'] : null;
    const rows = channel
      ? await db.execute(sql`
          SELECT i.*, w.name AS warehouse_name, c.code AS customer_code
          FROM sales_invoices i
          JOIN warehouses w ON w.id = i.warehouse_id
          LEFT JOIN contacts c ON c.id = i.customer_id
          WHERE i.business_id = ${businessId} AND i.sale_channel = ${channel}
          ORDER BY i.posted_at DESC
          LIMIT 300
        `)
      : await db.execute(sql`
          SELECT i.*, w.name AS warehouse_name, c.code AS customer_code
          FROM sales_invoices i
          JOIN warehouses w ON w.id = i.warehouse_id
          LEFT JOIN contacts c ON c.id = i.customer_id
          WHERE i.business_id = ${businessId}
          ORDER BY i.posted_at DESC
          LIMIT 300
        `);
    res.json({ invoices: rows.rows });
  } catch (err) {
    handleError(res, err);
  }
});

router.get('/businesses/:businessId/sales/invoices/:id', async (req: AuthRequest, res: Response) => {
  try {
    const businessId = paramStr(req, 'businessId');
    const id = paramStr(req, 'id');
    const authz = await authorizeBusinessPermission(req, res, businessId, 'sales.sales_pos.view');
    if (!authz.ok) return;

    const [invoice] = await db
      .select()
      .from(salesInvoices)
      .where(and(eq(salesInvoices.id, id), eq(salesInvoices.businessId, businessId)))
      .limit(1);
    if (!invoice) {
      res.status(404).json({ error: 'Invoice not found.' });
      return;
    }

    const [biz] = await db.select().from(businesses).where(eq(businesses.id, businessId)).limit(1);
    const [settings] = await db
      .select()
      .from(businessSettings)
      .where(eq(businessSettings.businessId, businessId))
      .limit(1);
    const lines = await db.select().from(salesInvoiceLines).where(eq(salesInvoiceLines.invoiceId, invoice.id));
    const payments = await db
      .select()
      .from(salesInvoicePayments)
      .where(eq(salesInvoicePayments.invoiceId, invoice.id));
    const customer = invoice.customerId
      ? (
          await db
            .select()
            .from(contacts)
            .where(and(eq(contacts.id, invoice.customerId), eq(contacts.businessId, businessId)))
            .limit(1)
        )[0] ?? null
      : null;

    res.json({
      invoice,
      lines,
      payments,
      customer,
      business: biz
        ? {
            legalName: biz.legalName,
            tradingName: biz.tradingName,
            tinNumber: biz.tinNumber,
            vrnNumber: biz.vrnNumber,
            phone: biz.phone,
            email: biz.email,
            physicalAddress: biz.physicalAddress,
            city: biz.city,
            baseCurrency: biz.baseCurrency,
          }
        : null,
      invoiceTermsText: settings?.invoiceTermsText ?? null,
      receiptFooterText: settings?.receiptFooterText ?? null,
    });
  } catch (err) {
    handleError(res, err);
  }
});

router.post('/businesses/:businessId/sales/invoices', async (req: AuthRequest, res: Response) => {
  try {
    const businessId = paramStr(req, 'businessId');
    const authz = await authorizeBusinessPermission(req, res, businessId, 'sales.sales_pos.create');
    if (!authz.ok) return;

    const body = z
      .object({
        warehouseId: z.string().uuid(),
        customerId: z.string().uuid().optional().nullable(),
        salesOrderId: z.string().uuid().optional().nullable(),
        deliveryNoteId: z.string().uuid().optional().nullable(),
        invoiceDate: dateSchema,
        dueDate: dateSchema.optional().nullable().or(z.literal('')).transform((v) => v || null),
        taxInclusive: z.boolean().optional(),
        isGiftReceipt: z.boolean().default(false),
        idempotencyKey: z.string().trim().max(120).optional().nullable(),
        terms: optRichText,
        notes: optRichText,
        lines: z.array(salesLineSchema).min(1),
        payments: z.array(tenderPaymentSchema).default([]),
      })
      .parse(req.body);

    const result = await db.transaction(async (tx) =>
      postSalesInvoiceOrPosSale(tx, {
        businessId,
        ...body,
        saleChannel: 'SALES',
        actorUserId: req.authUser!.id,
        actorEmail: req.authUser!.email,
      }),
    );
    res.status(result.deduplicated ? 200 : 201).json(result);
  } catch (err) {
    handleError(res, err);
  }
});

// =============================================================================
// SALES RETURNS / CREDIT NOTES
// =============================================================================
router.get('/businesses/:businessId/sales/returns', async (req: AuthRequest, res: Response) => {
  try {
    const businessId = paramStr(req, 'businessId');
    const authz = await authorizeBusinessPermission(req, res, businessId, 'sales.sales_pos.view');
    if (!authz.ok) return;

    const rows = await db.execute(sql`
      SELECT r.*, i.invoice_number, i.customer_name_snapshot AS customer_name, w.name AS warehouse_name
      FROM sales_returns r
      JOIN sales_invoices i ON i.id = r.sales_invoice_id
      JOIN warehouses w ON w.id = r.warehouse_id
      WHERE r.business_id = ${businessId}
      ORDER BY r.posted_at DESC
      LIMIT 250
    `);
    res.json({ returns: rows.rows });
  } catch (err) {
    handleError(res, err);
  }
});

router.post('/businesses/:businessId/sales/returns', async (req: AuthRequest, res: Response) => {
  try {
    const businessId = paramStr(req, 'businessId');
    const authz = await authorizeBusinessPermission(req, res, businessId, 'sales.sales_pos.reverse');
    if (!authz.ok) return;

    const body = z
      .object({
        warehouseId: z.string().uuid(),
        salesInvoiceId: z.string().uuid(),
        posSessionId: z.string().uuid().optional().nullable(),
        returnDate: dateSchema,
        reason: z.string().trim().min(2).max(500),
        restock: z.boolean().default(true),
        refundMethod: z.enum(['CREDIT_ACCOUNT', 'CASH', 'MOBILE_MONEY', 'BANK_TRANSFER']).default('CREDIT_ACCOUNT'),
        lines: z
          .array(
            z.object({
              productId: z.string().uuid(),
              quantity: numLike,
              unitPrice: numLike,
              unitCost: numLike.optional(),
              taxCodeId: z.string().uuid().optional().nullable(),
              notes: z.string().trim().max(240).optional().nullable(),
            }),
          )
          .min(1),
      })
      .parse(req.body);

    const salesReturn = await db.transaction(async (tx) =>
      postSalesReturn(tx, {
        businessId,
        ...body,
        actorUserId: req.authUser!.id,
        actorEmail: req.authUser!.email,
      }),
    );
    res.status(201).json({ salesReturn });
  } catch (err) {
    handleError(res, err);
  }
});

// =============================================================================
// CUSTOMER PAYMENTS, AR AGING & CUSTOMER STATEMENT
// =============================================================================
router.get('/businesses/:businessId/sales/payments', async (req: AuthRequest, res: Response) => {
  try {
    const businessId = paramStr(req, 'businessId');
    const authz = await authorizeBusinessPermission(req, res, businessId, 'sales.sales_pos.view');
    if (!authz.ok) return;

    const rows = await db.execute(sql`
      SELECT p.*, c.name AS customer_name, a.code AS account_code, a.name AS account_name
      FROM customer_payments p
      JOIN contacts c ON c.id = p.customer_id
      JOIN chart_of_accounts a ON a.id = p.deposit_account_id
      WHERE p.business_id = ${businessId}
      ORDER BY p.posted_at DESC
      LIMIT 250
    `);
    res.json({ payments: rows.rows });
  } catch (err) {
    handleError(res, err);
  }
});

router.post('/businesses/:businessId/sales/payments', async (req: AuthRequest, res: Response) => {
  try {
    const businessId = paramStr(req, 'businessId');
    const authz = await authorizeBusinessPermission(req, res, businessId, 'sales.sales_pos.pay');
    if (!authz.ok) return;

    const body = z
      .object({
        customerId: z.string().uuid(),
        paymentDate: dateSchema,
        paymentMethod: z.enum(['BANK_TRANSFER', 'CASH', 'MOBILE_MONEY', 'CARD', 'CHEQUE']).default('BANK_TRANSFER'),
        depositAccountId: z.string().uuid().optional().nullable(),
        reference: z.string().trim().max(120).optional().nullable(),
        notes: optRichText,
        allocations: z
          .array(
            z.object({
              invoiceId: z.string().uuid(),
              amount: numLike,
            }),
          )
          .min(1),
      })
      .parse(req.body);

    const payment = await db.transaction(async (tx) =>
      postCustomerPayment(tx, {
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

router.get('/businesses/:businessId/sales/ar-aging', async (req: AuthRequest, res: Response) => {
  try {
    const businessId = paramStr(req, 'businessId');
    const authz = await authorizeBusinessPermission(req, res, businessId, 'sales.sales_pos.view');
    if (!authz.ok) return;

    const rows = await db.execute(sql`
      SELECT
        i.customer_id,
        COALESCE(c.name, i.customer_name_snapshot) AS customer_name,
        COALESCE(c.credit_limit, 0)::text AS credit_limit,
        COALESCE(SUM(CASE WHEN i.due_date >= CURRENT_DATE THEN i.balance_due ELSE 0 END), 0)::text AS current_due,
        COALESCE(SUM(CASE WHEN CURRENT_DATE - i.due_date BETWEEN 1 AND 30 THEN i.balance_due ELSE 0 END), 0)::text AS days_1_30,
        COALESCE(SUM(CASE WHEN CURRENT_DATE - i.due_date BETWEEN 31 AND 60 THEN i.balance_due ELSE 0 END), 0)::text AS days_31_60,
        COALESCE(SUM(CASE WHEN CURRENT_DATE - i.due_date > 60 THEN i.balance_due ELSE 0 END), 0)::text AS days_over_60,
        COALESCE(SUM(i.balance_due), 0)::text AS total_due
      FROM sales_invoices i
      LEFT JOIN contacts c ON c.id = i.customer_id
      WHERE i.business_id = ${businessId} AND i.status <> 'VOIDED' AND i.balance_due > 0
      GROUP BY i.customer_id, COALESCE(c.name, i.customer_name_snapshot), c.credit_limit
      ORDER BY SUM(i.balance_due) DESC
    `);
    res.json({ aging: rows.rows });
  } catch (err) {
    handleError(res, err);
  }
});

router.get('/businesses/:businessId/sales/customers/:customerId/statement', async (req: AuthRequest, res: Response) => {
  try {
    const businessId = paramStr(req, 'businessId');
    const customerId = paramStr(req, 'customerId');
    const authz = await authorizeBusinessPermission(req, res, businessId, 'sales.sales_pos.view');
    if (!authz.ok) return;

    const [customer] = await db
      .select()
      .from(contacts)
      .where(and(eq(contacts.id, customerId), eq(contacts.businessId, businessId)))
      .limit(1);
    if (!customer) {
      res.status(404).json({ error: 'Customer not found.' });
      return;
    }

    const ledgerRes = await db.execute(sql`
      SELECT invoice_date AS tx_date, invoice_number AS ref_no, 'INVOICE' AS tx_type, total_amount::text AS debit, '0.0000' AS credit, balance_due::text AS balance_due
      FROM sales_invoices
      WHERE business_id = ${businessId} AND customer_id = ${customerId} AND status <> 'VOIDED'
      UNION ALL
      SELECT payment_date AS tx_date, receipt_number AS ref_no, 'RECEIPT' AS tx_type, '0.0000' AS debit, amount::text AS credit, '0.0000' AS balance_due
      FROM customer_payments
      WHERE business_id = ${businessId} AND customer_id = ${customerId} AND status = 'POSTED'
      UNION ALL
      SELECT return_date AS tx_date, return_number AS ref_no, 'CREDIT_NOTE' AS tx_type, '0.0000' AS debit, total_amount::text AS credit, '0.0000' AS balance_due
      FROM sales_returns
      WHERE business_id = ${businessId} AND customer_id = ${customerId} AND status = 'POSTED' AND refund_method = 'CREDIT_ACCOUNT'
      ORDER BY tx_date ASC, ref_no ASC
    `);

    res.json({ customer, entries: ledgerRes.rows });
  } catch (err) {
    handleError(res, err);
  }
});

// =============================================================================
// POINT OF SALE — REGISTERS, SESSIONS, HELD SALES & CHECKOUT
// =============================================================================
router.get('/businesses/:businessId/pos/registers', async (req: AuthRequest, res: Response) => {
  try {
    const businessId = paramStr(req, 'businessId');
    const authz = await authorizeBusinessPermission(req, res, businessId, 'sales.sales_pos.view');
    if (!authz.ok) return;

    const rows = await db.execute(sql`
      SELECT
        r.*,
        b.name AS branch_name,
        w.name AS warehouse_name,
        s.id AS open_session_id,
        s.session_number AS open_session_number,
        s.opened_at AS open_session_at,
        s.opening_float AS open_session_float,
        s.cash_sales_total AS open_cash_sales,
        s.non_cash_sales_total AS open_non_cash_sales,
        s.credit_sales_total AS open_credit_sales,
        s.cash_returns_total AS open_cash_returns,
        s.expected_closing_cash AS open_expected_cash,
        s.transactions_count AS open_tx_count
      FROM pos_registers r
      JOIN branches b ON b.id = r.branch_id
      JOIN warehouses w ON w.id = r.warehouse_id
      LEFT JOIN pos_sessions s ON s.register_id = r.id AND s.status = 'OPEN'
      WHERE r.business_id = ${businessId}
      ORDER BY r.code ASC
    `);
    res.json({ registers: rows.rows });
  } catch (err) {
    handleError(res, err);
  }
});

router.post('/businesses/:businessId/pos/registers', async (req: AuthRequest, res: Response) => {
  try {
    const businessId = paramStr(req, 'businessId');
    const authz = await authorizeBusinessPermission(req, res, businessId, 'sales.sales_pos.approve');
    if (!authz.ok) return;

    const body = z
      .object({
        branchId: z.string().uuid(),
        warehouseId: z.string().uuid(),
        code: z
          .string()
          .trim()
          .max(20)
          .optional()
          .default('')
          .transform((v) => v.toUpperCase())
          .refine((v) => !v || (v.length >= 2 && /^[A-Z0-9_-]+$/.test(v)), {
            message: 'Register code must be 2–20 letters, numbers, _ or -.',
          }),
        name: z.string().trim().min(2).max(120),
        defaultCashAccountId: z.string().uuid().optional().nullable(),
      })
      .parse(req.body);

    const register = await db.transaction(async (tx) => {
      const [br] = await tx
        .select()
        .from(branches)
        .where(and(eq(branches.id, body.branchId), eq(branches.businessId, businessId)))
        .limit(1);
      if (!br) throw new SalesError('Branch does not belong to this business.', 400);
      const [wh] = await tx
        .select()
        .from(warehouses)
        .where(and(eq(warehouses.id, body.warehouseId), eq(warehouses.businessId, businessId)))
        .limit(1);
      if (!wh) throw new SalesError('Warehouse does not belong to this business.', 400);

      let resolvedCode = body.code;
      if (!resolvedCode) {
        const existing = await tx
          .select({ code: posRegisters.code })
          .from(posRegisters)
          .where(eq(posRegisters.businessId, businessId));
        resolvedCode = generateUniqueCodeFromName(
          body.name,
          existing.map((r) => r.code),
          20,
          'POS',
        );
      }

      let cashAccId = body.defaultCashAccountId ?? null;
      if (!cashAccId) {
        const [acc] = await tx
          .select({ id: chartOfAccounts.id })
          .from(chartOfAccounts)
          .where(and(eq(chartOfAccounts.businessId, businessId), eq(chartOfAccounts.code, '1000')))
          .limit(1);
        cashAccId = acc?.id ?? null;
      }

      const [created] = await tx
        .insert(posRegisters)
        .values({
          businessId,
          branchId: body.branchId,
          warehouseId: body.warehouseId,
          code: resolvedCode,
          name: body.name,
          defaultCashAccountId: cashAccId,
          createdBy: req.authUser!.id,
        })
        .returning();

      await writeAuditLog(
        {
          businessId,
          branchId: body.branchId,
          userId: req.authUser!.id,
          userEmail: req.authUser!.email,
          module: 'pos',
          entityType: 'pos_register',
          entityId: created.id,
          action: 'CREATE',
          summary: `Created POS register ${created.code} — ${created.name}`,
        },
        tx,
      );
      return created;
    });
    res.status(201).json({ register });
  } catch (err) {
    handleError(res, err);
  }
});

router.get('/businesses/:businessId/pos/sessions', async (req: AuthRequest, res: Response) => {
  try {
    const businessId = paramStr(req, 'businessId');
    const authz = await authorizeBusinessPermission(req, res, businessId, 'sales.sales_pos.view');
    if (!authz.ok) return;

    const rows = await db.execute(sql`
      SELECT s.*, r.code AS register_code, r.name AS register_name, u.full_name AS cashier_name
      FROM pos_sessions s
      JOIN pos_registers r ON r.id = s.register_id
      JOIN users u ON u.id = s.cashier_user_id
      WHERE s.business_id = ${businessId}
      ORDER BY s.opened_at DESC
      LIMIT 100
    `);
    res.json({ sessions: rows.rows });
  } catch (err) {
    handleError(res, err);
  }
});

router.post('/businesses/:businessId/pos/sessions/open', async (req: AuthRequest, res: Response) => {
  try {
    const businessId = paramStr(req, 'businessId');
    const authz = await authorizeBusinessPermission(req, res, businessId, 'sales.sales_pos.create');
    if (!authz.ok) return;

    const body = z
      .object({
        registerId: z.string().uuid(),
        openingFloat: numLike,
        openingNotes: z.string().trim().max(300).optional().nullable(),
      })
      .parse(req.body);

    const session = await db.transaction(async (tx) =>
      openPosSession(tx, {
        businessId,
        ...body,
        actorUserId: req.authUser!.id,
        actorEmail: req.authUser!.email,
      }),
    );
    res.status(201).json({ session });
  } catch (err) {
    handleError(res, err);
  }
});

router.post('/businesses/:businessId/pos/sessions/:id/close', async (req: AuthRequest, res: Response) => {
  try {
    const businessId = paramStr(req, 'businessId');
    const sessionId = paramStr(req, 'id');
    const authz = await authorizeBusinessPermission(req, res, businessId, 'sales.sales_pos.pay');
    if (!authz.ok) return;

    const body = z
      .object({
        countedClosingCash: numLike,
        denominationBreakdown: z.record(z.string(), z.number().int().min(0)).optional().nullable(),
        closingNotes: z.string().trim().max(500).optional().nullable(),
      })
      .parse(req.body);

    const session = await db.transaction(async (tx) =>
      closePosSession(tx, {
        businessId,
        sessionId,
        ...body,
        actorUserId: req.authUser!.id,
        actorEmail: req.authUser!.email,
      }),
    );
    res.json({ session });
  } catch (err) {
    handleError(res, err);
  }
});

router.get('/businesses/:businessId/pos/held-sales', async (req: AuthRequest, res: Response) => {
  try {
    const businessId = paramStr(req, 'businessId');
    const authz = await authorizeBusinessPermission(req, res, businessId, 'sales.sales_pos.view');
    if (!authz.ok) return;

    const rows = await db
      .select()
      .from(posHeldSales)
      .where(eq(posHeldSales.businessId, businessId))
      .orderBy(desc(posHeldSales.createdAt));
    res.json({ heldSales: rows });
  } catch (err) {
    handleError(res, err);
  }
});

router.post('/businesses/:businessId/pos/held-sales', async (req: AuthRequest, res: Response) => {
  try {
    const businessId = paramStr(req, 'businessId');
    const authz = await authorizeBusinessPermission(req, res, businessId, 'sales.sales_pos.create');
    if (!authz.ok) return;

    const body = z
      .object({
        registerId: z.string().uuid(),
        sessionId: z.string().uuid().optional().nullable(),
        customerId: z.string().uuid().optional().nullable(),
        label: z.string().trim().min(1).max(120),
        cartJson: z.unknown(),
      })
      .parse(req.body);

    const [held] = await db
      .insert(posHeldSales)
      .values({
        businessId,
        registerId: body.registerId,
        sessionId: body.sessionId ?? null,
        cashierUserId: req.authUser!.id,
        customerId: body.customerId ?? null,
        label: body.label,
        cartJson: body.cartJson as Record<string, unknown>,
      })
      .returning();
    res.status(201).json({ heldSale: held });
  } catch (err) {
    handleError(res, err);
  }
});

router.delete('/businesses/:businessId/pos/held-sales/:id', async (req: AuthRequest, res: Response) => {
  try {
    const businessId = paramStr(req, 'businessId');
    const id = paramStr(req, 'id');
    const authz = await authorizeBusinessPermission(req, res, businessId, 'sales.sales_pos.create');
    if (!authz.ok) return;

    await db
      .delete(posHeldSales)
      .where(and(eq(posHeldSales.id, id), eq(posHeldSales.businessId, businessId)));
    res.json({ ok: true });
  } catch (err) {
    handleError(res, err);
  }
});

router.post('/businesses/:businessId/pos/checkout', async (req: AuthRequest, res: Response) => {
  try {
    const businessId = paramStr(req, 'businessId');
    const authz = await authorizeBusinessPermission(req, res, businessId, 'sales.sales_pos.create');
    if (!authz.ok) return;

    const body = z
      .object({
        registerId: z.string().uuid(),
        sessionId: z.string().uuid(),
        warehouseId: z.string().uuid(),
        customerId: z.string().uuid().optional().nullable(),
        taxInclusive: z.boolean().optional(),
        isGiftReceipt: z.boolean().default(false),
        idempotencyKey: z.string().trim().min(6).max(120),
        notes: optRichText,
        lines: z.array(salesLineSchema).min(1),
        payments: z.array(tenderPaymentSchema).default([]),
      })
      .parse(req.body);

    const today = new Date().toISOString().slice(0, 10);
    const result = await db.transaction(async (tx) =>
      postSalesInvoiceOrPosSale(tx, {
        businessId,
        warehouseId: body.warehouseId,
        customerId: body.customerId ?? null,
        posRegisterId: body.registerId,
        posSessionId: body.sessionId,
        saleChannel: 'POS',
        invoiceDate: today,
        taxInclusive: body.taxInclusive,
        isGiftReceipt: body.isGiftReceipt,
        idempotencyKey: body.idempotencyKey,
        notes: body.notes,
        lines: body.lines,
        payments: body.payments,
        actorUserId: req.authUser!.id,
        actorEmail: req.authUser!.email,
      }),
    );
    res.status(result.deduplicated ? 200 : 201).json(result);
  } catch (err) {
    handleError(res, err);
  }
});

export default router;
