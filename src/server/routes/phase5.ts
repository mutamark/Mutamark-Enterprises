import { Router, type Response } from 'express';
import Decimal from 'decimal.js';
import { z } from 'zod';
import { and, asc, desc, eq, sql } from 'drizzle-orm';
import { db } from '../../db/index.ts';
import {
  bankAccounts,
  bankReconciliations,
  cashBankTransactions,
  chartOfAccounts,
  expenses,
  financeCategories,
  fiscalYears,
  openingBalanceBatches,
  otherIncomes,
  taxFilings,
} from '../../db/schema.ts';
import { authorizeBusinessPermission, requireAuth, type AuthRequest } from '../../middleware/auth.ts';
import { sanitizeRichTextServer } from '../../lib/rich-text.ts';
import { writeAuditLog } from '../audit.ts';
import { generateUpperSnakeCode } from '../../lib/sku-barcode.ts';
import {
  AccountingError,
  closeFiscalYear,
  createBankReconciliation,
  createExpense,
  createTaxFiling,
  decideExpense,
  ensurePhase5Defaults,
  FinanceError,
  getBalanceSheetReport,
  getBankReconciliationCandidates,
  getCashBookReport,
  getCashFlowReport,
  getGeneralLedgerStatement,
  getProfitAndLossReport,
  getVatReconciliationReport,
  markTaxFilingFiled,
  payExpense,
  postCashBankTransaction,
  postOpeningBalanceBatch,
  postOtherIncome,
  refundExpense,
  settleTaxFiling,
} from '../services/finance-engine.ts';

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

function paramStr(req: AuthRequest, key: string): string {
  const val = req.params[key];
  return Array.isArray(val) ? val[0] : val ?? '';
}

function queryStr(req: AuthRequest, key: string, fallback = ''): string {
  const val = req.query[key];
  if (typeof val === 'string') return val.trim();
  return fallback;
}

function todayIso(): string {
  return new Date().toISOString().slice(0, 10);
}

function startOfYearIso(): string {
  return `${new Date().getUTCFullYear()}-01-01`;
}

function startOfMonthIso(): string {
  const d = new Date();
  return `${d.getUTCFullYear()}-${String(d.getUTCMonth() + 1).padStart(2, '0')}-01`;
}

function handleError(res: Response, err: unknown) {
  if (err instanceof FinanceError || err instanceof AccountingError) {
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
    res.status(409).json({ error: 'A record with this code or document number already exists.' });
    return;
  }
  if (pgCode === '22P02') {
    res.status(400).json({ error: 'Invalid identifier format.' });
    return;
  }
  console.error('[Finance API]', err);
  res.status(500).json({ error: 'An unexpected error occurred while processing the finance operation.' });
}

// =============================================================================
// 1. FINANCE SUMMARY / KPIs
// =============================================================================
router.get('/businesses/:businessId/finance/summary', async (req: AuthRequest, res: Response) => {
  try {
    const businessId = paramStr(req, 'businessId');
    const authz = await authorizeBusinessPermission(req, res, businessId, 'accounting.ledger.view');
    if (!authz.ok) return;

    await ensurePhase5Defaults(businessId);
    const today = todayIso();
    const yStart = startOfYearIso();
    const mStart = startOfMonthIso();

    const [pnl, cashFlow, vat] = await Promise.all([
      getProfitAndLossReport(businessId, yStart, today),
      getCashFlowReport(businessId, yStart, today),
      getVatReconciliationReport(businessId, mStart, today),
    ]);

    const expRes = await db.execute(sql`
      SELECT
        COALESCE(SUM(CASE WHEN expense_date >= ${mStart} AND status = 'PAID' THEN total_amount ELSE 0 END), 0)::text AS month_expenses,
        COUNT(*) FILTER (WHERE status IN ('DRAFT','SUBMITTED'))::int AS pending_approvals,
        COUNT(*) FILTER (WHERE status = 'APPROVED')::int AS awaiting_payment
      FROM expenses
      WHERE business_id = ${businessId}
    `);
    const expRow = (expRes.rows[0] ?? {}) as Record<string, unknown>;

    res.json({
      currency: 'TZS',
      cashPosition: cashFlow.closingBalance,
      netProfitYtd: pnl.totals.netProfit,
      revenueYtd: pnl.totals.totalRevenue,
      monthExpenses: String(expRow['month_expenses'] ?? '0.0000'),
      pendingApprovals: Number(expRow['pending_approvals'] ?? 0),
      awaitingPayment: Number(expRow['awaiting_payment'] ?? 0),
      netVatMonth: vat.subledger.netTaxPayable,
      outputVatBalance: vat.ledger.outputVatBalance,
      inputVatBalance: vat.ledger.inputVatBalance,
    });
  } catch (err) {
    handleError(res, err);
  }
});

// =============================================================================
// 2. BANK, CASH & MOBILE MONEY ACCOUNTS
// =============================================================================
router.get('/businesses/:businessId/finance/bank-accounts', async (req: AuthRequest, res: Response) => {
  try {
    const businessId = paramStr(req, 'businessId');
    const authz = await authorizeBusinessPermission(req, res, businessId, 'accounting.ledger.view');
    if (!authz.ok) return;

    await ensurePhase5Defaults(businessId);
    const rowsRes = await db.execute(sql`
      SELECT
        ba.id,
        ba.code,
        ba.name,
        ba.account_type,
        ba.institution_name,
        ba.account_number,
        ba.branch_name,
        ba.swift_code,
        ba.currency,
        ba.opening_balance::text,
        ba.gl_account_id,
        ba.is_active,
        ba.notes,
        coa.code AS gl_code,
        coa.name AS gl_name,
        COALESCE(SUM(jel.debit - jel.credit), 0)::text AS book_balance
      FROM bank_accounts ba
      INNER JOIN chart_of_accounts coa ON coa.id = ba.gl_account_id
      LEFT JOIN journal_entry_lines jel
        ON jel.account_id = ba.gl_account_id AND jel.business_id = ba.business_id
      WHERE ba.business_id = ${businessId}
      GROUP BY ba.id, coa.code, coa.name
      ORDER BY ba.account_type ASC, ba.code ASC
    `);

    res.json({
      bankAccounts: rowsRes.rows.map((r) => ({
        id: String(r['id']),
        code: String(r['code']),
        name: String(r['name']),
        accountType: String(r['account_type']),
        institutionName: r['institution_name'] ? String(r['institution_name']) : null,
        accountNumber: r['account_number'] ? String(r['account_number']) : null,
        branchName: r['branch_name'] ? String(r['branch_name']) : null,
        swiftCode: r['swift_code'] ? String(r['swift_code']) : null,
        currency: String(r['currency']),
        openingBalance: String(r['opening_balance'] ?? '0.0000'),
        glAccountId: String(r['gl_account_id']),
        glCode: String(r['gl_code']),
        glName: String(r['gl_name']),
        bookBalance: new Decimal(String(r['book_balance'] ?? '0')).toFixed(4),
        isActive: Boolean(r['is_active']),
        notes: r['notes'] ? String(r['notes']) : null,
      })),
    });
  } catch (err) {
    handleError(res, err);
  }
});

router.post('/businesses/:businessId/finance/bank-accounts', async (req: AuthRequest, res: Response) => {
  try {
    const businessId = paramStr(req, 'businessId');
    const authz = await authorizeBusinessPermission(req, res, businessId, 'accounting.ledger.manage_settings');
    if (!authz.ok) return;

    const schema = z.object({
      code: z
        .string()
        .trim()
        .max(30)
        .optional()
        .default('')
        .transform((v) => v.toUpperCase())
        .refine((v) => !v || (v.length >= 2 && /^[A-Z0-9_-]+$/.test(v)), {
          message: 'Account code must be 2–30 letters, numbers, _ or -.',
        }),
      name: z.string().trim().min(2).max(120),
      accountType: z.enum(['BANK', 'CASH', 'MOBILE_MONEY']),
      glAccountId: z.string().uuid(),
      institutionName: z.string().trim().max(120).optional().nullable(),
      accountNumber: z.string().trim().max(80).optional().nullable(),
      branchName: z.string().trim().max(120).optional().nullable(),
      swiftCode: z.string().trim().max(30).optional().nullable(),
      currency: z.string().trim().min(3).max(5).default('TZS'),
      notes: optRichText,
    });
    const body = schema.parse(req.body);

    const [glAcc] = await db
      .select({ id: chartOfAccounts.id })
      .from(chartOfAccounts)
      .where(and(eq(chartOfAccounts.id, body.glAccountId), eq(chartOfAccounts.businessId, businessId)))
      .limit(1);
    if (!glAcc) {
      res.status(400).json({ error: 'Selected GL account does not belong to this business.' });
      return;
    }

    let resolvedCode = body.code;
    if (!resolvedCode) {
      const existing = await db
        .select({ code: bankAccounts.code })
        .from(bankAccounts)
        .where(eq(bankAccounts.businessId, businessId));
      resolvedCode = generateUpperSnakeCode(
        body.name,
        existing.map((r) => r.code),
        30,
      );
    }

    const [created] = await db
      .insert(bankAccounts)
      .values({
        businessId,
        code: resolvedCode,
        name: body.name,
        accountType: body.accountType,
        glAccountId: body.glAccountId,
        institutionName: body.institutionName ?? null,
        accountNumber: body.accountNumber ?? null,
        branchName: body.branchName ?? null,
        swiftCode: body.swiftCode ?? null,
        currency: body.currency.toUpperCase(),
        notes: body.notes ?? null,
        createdBy: req.authUser!.id,
      })
      .returning();

    await writeAuditLog({
      businessId,
      userId: req.authUser!.id,
      userEmail: req.authUser!.email,
      module: 'finance',
      entityType: 'bank_account',
      entityId: created.id,
      action: 'CREATE',
      summary: `Created ${created.accountType} account ${created.code} — ${created.name}`,
      afterData: { code: created.code, name: created.name, accountType: created.accountType },
    });

    res.status(201).json({ bankAccount: created });
  } catch (err) {
    handleError(res, err);
  }
});

// =============================================================================
// 3. CASH & BANK TRANSACTIONS / TRANSFERS & CASH BOOK
// =============================================================================
router.get('/businesses/:businessId/finance/cash-bank-transactions', async (req: AuthRequest, res: Response) => {
  try {
    const businessId = paramStr(req, 'businessId');
    const authz = await authorizeBusinessPermission(req, res, businessId, 'accounting.ledger.view');
    if (!authz.ok) return;

    const rowsRes = await db.execute(sql`
      SELECT
        t.id,
        t.tx_number,
        t.tx_type,
        t.tx_date,
        t.amount::text,
        t.reference,
        t.description,
        t.notes,
        t.status,
        t.reconciled,
        t.journal_entry_id,
        t.posted_at,
        ba.name AS bank_account_name,
        ba.code AS bank_account_code,
        cp.name AS counterparty_name,
        coa.code AS offset_gl_code,
        coa.name AS offset_gl_name,
        je.entry_number AS journal_entry_number
      FROM cash_bank_transactions t
      INNER JOIN bank_accounts ba ON ba.id = t.bank_account_id
      LEFT JOIN bank_accounts cp ON cp.id = t.counterparty_bank_account_id
      LEFT JOIN chart_of_accounts coa ON coa.id = t.offset_gl_account_id
      LEFT JOIN journal_entries je ON je.id = t.journal_entry_id
      WHERE t.business_id = ${businessId}
      ORDER BY t.tx_date DESC, t.posted_at DESC
      LIMIT 200
    `);

    res.json({
      transactions: rowsRes.rows.map((r) => ({
        id: String(r['id']),
        txNumber: String(r['tx_number']),
        txType: String(r['tx_type']),
        txDate: String(r['tx_date']),
        amount: String(r['amount']),
        reference: r['reference'] ? String(r['reference']) : null,
        description: String(r['description']),
        notes: r['notes'] ? String(r['notes']) : null,
        status: String(r['status']),
        reconciled: Boolean(r['reconciled']),
        bankAccountName: String(r['bank_account_name']),
        bankAccountCode: String(r['bank_account_code']),
        counterpartyName: r['counterparty_name'] ? String(r['counterparty_name']) : null,
        offsetGlCode: r['offset_gl_code'] ? String(r['offset_gl_code']) : null,
        offsetGlName: r['offset_gl_name'] ? String(r['offset_gl_name']) : null,
        journalEntryNumber: r['journal_entry_number'] ? String(r['journal_entry_number']) : null,
      })),
    });
  } catch (err) {
    handleError(res, err);
  }
});

router.post('/businesses/:businessId/finance/cash-bank-transactions', async (req: AuthRequest, res: Response) => {
  try {
    const businessId = paramStr(req, 'businessId');
    const authz = await authorizeBusinessPermission(req, res, businessId, 'accounting.ledger.create');
    if (!authz.ok) return;

    const schema = z.object({
      txType: z.enum(['DEPOSIT', 'WITHDRAWAL', 'TRANSFER', 'BANK_CHARGE', 'INTEREST']),
      txDate: dateSchema,
      bankAccountId: z.string().uuid(),
      counterpartyBankAccountId: z.string().uuid().optional().nullable(),
      offsetGlAccountId: z.string().uuid().optional().nullable(),
      amount: numLike,
      reference: z.string().trim().max(120).optional().nullable(),
      description: z.string().trim().min(2).max(240),
      notes: optRichText,
    });
    const body = schema.parse(req.body);
    const result = await postCashBankTransaction({
      businessId,
      ...body,
      actorUserId: req.authUser!.id,
      actorEmail: req.authUser!.email,
    });
    res.status(201).json(result);
  } catch (err) {
    handleError(res, err);
  }
});

router.get('/businesses/:businessId/finance/cash-book', async (req: AuthRequest, res: Response) => {
  try {
    const businessId = paramStr(req, 'businessId');
    const authz = await authorizeBusinessPermission(req, res, businessId, 'accounting.ledger.view');
    if (!authz.ok) return;

    const fromDate = queryStr(req, 'from', startOfYearIso());
    const toDate = queryStr(req, 'to', todayIso());
    const bankAccountId = queryStr(req, 'bankAccountId') || null;
    const report = await getCashBookReport(businessId, fromDate, toDate, bankAccountId);
    res.json(report);
  } catch (err) {
    handleError(res, err);
  }
});

// =============================================================================
// 4. BANK RECONCILIATIONS
// =============================================================================
router.get('/businesses/:businessId/finance/reconciliations', async (req: AuthRequest, res: Response) => {
  try {
    const businessId = paramStr(req, 'businessId');
    const authz = await authorizeBusinessPermission(req, res, businessId, 'accounting.ledger.view');
    if (!authz.ok) return;

    const rowsRes = await db.execute(sql`
      SELECT
        br.id,
        br.recon_number,
        br.statement_date,
        br.statement_balance::text,
        br.book_balance::text,
        br.cleared_balance::text,
        br.difference::text,
        br.status,
        br.notes,
        br.reconciled_at,
        br.created_at,
        ba.name AS bank_account_name,
        ba.code AS bank_account_code,
        u.full_name AS reconciled_by_name
      FROM bank_reconciliations br
      INNER JOIN bank_accounts ba ON ba.id = br.bank_account_id
      LEFT JOIN users u ON u.id = br.reconciled_by
      WHERE br.business_id = ${businessId}
      ORDER BY br.statement_date DESC, br.created_at DESC
    `);

    res.json({
      reconciliations: rowsRes.rows.map((r) => ({
        id: String(r['id']),
        reconNumber: String(r['recon_number']),
        statementDate: String(r['statement_date']),
        statementBalance: String(r['statement_balance']),
        bookBalance: String(r['book_balance']),
        clearedBalance: String(r['cleared_balance']),
        difference: String(r['difference']),
        status: String(r['status']),
        notes: r['notes'] ? String(r['notes']) : null,
        reconciledAt: r['reconciled_at'] ? String(r['reconciled_at']) : null,
        bankAccountName: String(r['bank_account_name']),
        bankAccountCode: String(r['bank_account_code']),
        reconciledByName: r['reconciled_by_name'] ? String(r['reconciled_by_name']) : null,
      })),
    });
  } catch (err) {
    handleError(res, err);
  }
});

router.get('/businesses/:businessId/finance/reconciliations/candidates/:bankAccountId', async (req: AuthRequest, res: Response) => {
  try {
    const businessId = paramStr(req, 'businessId');
    const bankAccountId = paramStr(req, 'bankAccountId');
    const authz = await authorizeBusinessPermission(req, res, businessId, 'accounting.ledger.view');
    if (!authz.ok) return;

    const asOfDate = queryStr(req, 'asOf', todayIso());
    const data = await getBankReconciliationCandidates(businessId, bankAccountId, asOfDate);
    res.json(data);
  } catch (err) {
    handleError(res, err);
  }
});

router.post('/businesses/:businessId/finance/reconciliations', async (req: AuthRequest, res: Response) => {
  try {
    const businessId = paramStr(req, 'businessId');
    const authz = await authorizeBusinessPermission(req, res, businessId, 'accounting.ledger.approve');
    if (!authz.ok) return;

    const schema = z.object({
      bankAccountId: z.string().uuid(),
      statementDate: dateSchema,
      statementBalance: numLike,
      clearedJournalEntryLineIds: z.array(z.string().uuid()),
      finalize: z.boolean().default(false),
      notes: optRichText,
    });
    const body = schema.parse(req.body);
    const reconciliation = await createBankReconciliation({
      businessId,
      ...body,
      actorUserId: req.authUser!.id,
      actorEmail: req.authUser!.email,
    });
    res.status(201).json({ reconciliation });
  } catch (err) {
    handleError(res, err);
  }
});

// =============================================================================
// 5. EXPENSE & INCOME CATEGORIES
// =============================================================================
router.get('/businesses/:businessId/finance/categories', async (req: AuthRequest, res: Response) => {
  try {
    const businessId = paramStr(req, 'businessId');
    const authz = await authorizeBusinessPermission(req, res, businessId, 'accounting.ledger.view');
    if (!authz.ok) return;

    await ensurePhase5Defaults(businessId);
    const rowsRes = await db.execute(sql`
      SELECT
        fc.id,
        fc.category_type,
        fc.code,
        fc.name,
        fc.gl_account_id,
        fc.default_tax_code_id,
        fc.description,
        fc.is_active,
        coa.code AS gl_code,
        coa.name AS gl_name
      FROM finance_categories fc
      INNER JOIN chart_of_accounts coa ON coa.id = fc.gl_account_id
      WHERE fc.business_id = ${businessId}
      ORDER BY fc.category_type ASC, fc.code ASC
    `);

    res.json({
      categories: rowsRes.rows.map((r) => ({
        id: String(r['id']),
        categoryType: String(r['category_type']),
        code: String(r['code']),
        name: String(r['name']),
        glAccountId: String(r['gl_account_id']),
        defaultTaxCodeId: r['default_tax_code_id'] ? String(r['default_tax_code_id']) : null,
        description: r['description'] ? String(r['description']) : null,
        isActive: Boolean(r['is_active']),
        glCode: String(r['gl_code']),
        glName: String(r['gl_name']),
      })),
    });
  } catch (err) {
    handleError(res, err);
  }
});

router.post('/businesses/:businessId/finance/categories', async (req: AuthRequest, res: Response) => {
  try {
    const businessId = paramStr(req, 'businessId');
    const authz = await authorizeBusinessPermission(req, res, businessId, 'accounting.ledger.manage_settings');
    if (!authz.ok) return;

    const schema = z.object({
      categoryType: z.enum(['EXPENSE', 'INCOME']),
      code: z
        .string()
        .trim()
        .max(30)
        .optional()
        .default('')
        .transform((v) => v.toUpperCase())
        .refine((v) => !v || (v.length >= 2 && /^[A-Z0-9_-]+$/.test(v)), {
          message: 'Category code must be 2–30 letters, numbers, _ or -.',
        }),
      name: z.string().trim().min(2).max(120),
      glAccountId: z.string().uuid(),
      defaultTaxCodeId: z.string().uuid().optional().nullable(),
      description: optRichText,
    });
    const body = schema.parse(req.body);

    let resolvedCode = body.code;
    if (!resolvedCode) {
      const existing = await db
        .select({ code: financeCategories.code })
        .from(financeCategories)
        .where(eq(financeCategories.businessId, businessId));
      resolvedCode = generateUpperSnakeCode(
        body.name,
        existing.map((r) => r.code),
        30,
      );
    }

    const [created] = await db
      .insert(financeCategories)
      .values({
        businessId,
        categoryType: body.categoryType,
        code: resolvedCode,
        name: body.name,
        glAccountId: body.glAccountId,
        defaultTaxCodeId: body.defaultTaxCodeId ?? null,
        description: body.description ?? null,
      })
      .returning();

    res.status(201).json({ category: created });
  } catch (err) {
    handleError(res, err);
  }
});

// =============================================================================
// 6. EXPENSES WORKFLOW
// =============================================================================
router.get('/businesses/:businessId/finance/expenses', async (req: AuthRequest, res: Response) => {
  try {
    const businessId = paramStr(req, 'businessId');
    const authz = await authorizeBusinessPermission(req, res, businessId, 'accounting.ledger.view');
    if (!authz.ok) return;

    const rowsRes = await db.execute(sql`
      SELECT
        e.id,
        e.expense_number,
        e.expense_date,
        e.payee_name,
        e.subtotal::text,
        e.tax_amount::text,
        e.total_amount::text,
        e.tax_inclusive,
        e.payment_method,
        e.reference,
        e.description,
        e.notes,
        e.status,
        e.rejected_reason,
        e.requested_by,
        e.approved_by,
        e.approved_at,
        e.paid_at,
        e.journal_entry_id,
        fc.name AS category_name,
        fc.code AS category_code,
        req_u.full_name AS requested_by_name,
        app_u.full_name AS approved_by_name,
        je.entry_number AS journal_entry_number
      FROM expenses e
      INNER JOIN finance_categories fc ON fc.id = e.category_id
      LEFT JOIN users req_u ON req_u.id = e.requested_by
      LEFT JOIN users app_u ON app_u.id = e.approved_by
      LEFT JOIN journal_entries je ON je.id = e.journal_entry_id
      WHERE e.business_id = ${businessId}
      ORDER BY e.expense_date DESC, e.created_at DESC
      LIMIT 300
    `);

    res.json({
      expenses: rowsRes.rows.map((r) => ({
        id: String(r['id']),
        expenseNumber: String(r['expense_number']),
        expenseDate: String(r['expense_date']),
        payeeName: String(r['payee_name']),
        subtotal: String(r['subtotal']),
        taxAmount: String(r['tax_amount']),
        totalAmount: String(r['total_amount']),
        taxInclusive: Boolean(r['tax_inclusive']),
        paymentMethod: String(r['payment_method']),
        reference: r['reference'] ? String(r['reference']) : null,
        description: String(r['description']),
        notes: r['notes'] ? String(r['notes']) : null,
        status: String(r['status']),
        rejectedReason: r['rejected_reason'] ? String(r['rejected_reason']) : null,
        requestedBy: r['requested_by'] ? String(r['requested_by']) : null,
        requestedByName: r['requested_by_name'] ? String(r['requested_by_name']) : null,
        approvedByName: r['approved_by_name'] ? String(r['approved_by_name']) : null,
        categoryName: String(r['category_name']),
        categoryCode: String(r['category_code']),
        journalEntryNumber: r['journal_entry_number'] ? String(r['journal_entry_number']) : null,
      })),
    });
  } catch (err) {
    handleError(res, err);
  }
});

router.post('/businesses/:businessId/finance/expenses', async (req: AuthRequest, res: Response) => {
  try {
    const businessId = paramStr(req, 'businessId');
    const authz = await authorizeBusinessPermission(req, res, businessId, 'accounting.ledger.create');
    if (!authz.ok) return;

    const schema = z.object({
      categoryId: z.string().uuid(),
      supplierId: z.string().uuid().optional().nullable(),
      payeeName: z.string().trim().min(2).max(160),
      expenseDate: dateSchema,
      amount: numLike,
      taxCodeId: z.string().uuid().optional().nullable(),
      taxInclusive: z.boolean().default(false),
      paymentMethod: z.enum(['CASH', 'BANK_TRANSFER', 'MOBILE_MONEY', 'CHEQUE', 'CARD']).default('CASH'),
      reference: z.string().trim().max(120).optional().nullable(),
      description: z.string().trim().min(2).max(240),
      notes: optRichText,
      submitImmediately: z.boolean().default(true),
    });
    const body = schema.parse(req.body);
    const expense = await createExpense({
      businessId,
      ...body,
      actorUserId: req.authUser!.id,
      actorEmail: req.authUser!.email,
    });
    res.status(201).json({ expense });
  } catch (err) {
    handleError(res, err);
  }
});

router.post('/businesses/:businessId/finance/expenses/:id/approve', async (req: AuthRequest, res: Response) => {
  try {
    const businessId = paramStr(req, 'businessId');
    const authz = await authorizeBusinessPermission(req, res, businessId, 'accounting.ledger.approve');
    if (!authz.ok) return;

    const expense = await decideExpense({
      businessId,
      expenseId: paramStr(req, 'id'),
      decision: 'APPROVE',
      actorUserId: req.authUser!.id,
      actorEmail: req.authUser!.email,
    });
    res.json({ expense });
  } catch (err) {
    handleError(res, err);
  }
});

router.post('/businesses/:businessId/finance/expenses/:id/reject', async (req: AuthRequest, res: Response) => {
  try {
    const businessId = paramStr(req, 'businessId');
    const authz = await authorizeBusinessPermission(req, res, businessId, 'accounting.ledger.reject');
    if (!authz.ok) return;

    const body = z.object({ reason: z.string().trim().max(300).optional().nullable() }).parse(req.body ?? {});
    const expense = await decideExpense({
      businessId,
      expenseId: paramStr(req, 'id'),
      decision: 'REJECT',
      reason: body.reason ?? null,
      actorUserId: req.authUser!.id,
      actorEmail: req.authUser!.email,
    });
    res.json({ expense });
  } catch (err) {
    handleError(res, err);
  }
});

router.post('/businesses/:businessId/finance/expenses/:id/pay', async (req: AuthRequest, res: Response) => {
  try {
    const businessId = paramStr(req, 'businessId');
    const authz = await authorizeBusinessPermission(req, res, businessId, 'accounting.ledger.pay');
    if (!authz.ok) return;

    const body = z
      .object({
        paidFromAccountId: z.string().uuid(),
        paymentMethod: z.enum(['CASH', 'BANK_TRANSFER', 'MOBILE_MONEY', 'CHEQUE', 'CARD']),
        paymentDate: dateSchema,
        reference: z.string().trim().max(120).optional().nullable(),
      })
      .parse(req.body);

    const result = await payExpense({
      businessId,
      expenseId: paramStr(req, 'id'),
      ...body,
      actorUserId: req.authUser!.id,
      actorEmail: req.authUser!.email,
    });
    res.json(result);
  } catch (err) {
    handleError(res, err);
  }
});

router.post('/businesses/:businessId/finance/expenses/:id/refund', async (req: AuthRequest, res: Response) => {
  try {
    const businessId = paramStr(req, 'businessId');
    const authz = await authorizeBusinessPermission(req, res, businessId, 'accounting.ledger.reverse');
    if (!authz.ok) return;

    const body = z
      .object({
        refundDate: dateSchema,
        reason: z.string().trim().min(3).max(300),
      })
      .parse(req.body);

    const result = await refundExpense({
      businessId,
      expenseId: paramStr(req, 'id'),
      ...body,
      actorUserId: req.authUser!.id,
      actorEmail: req.authUser!.email,
    });
    res.json(result);
  } catch (err) {
    handleError(res, err);
  }
});

// =============================================================================
// 7. OTHER INCOME
// =============================================================================
router.get('/businesses/:businessId/finance/income', async (req: AuthRequest, res: Response) => {
  try {
    const businessId = paramStr(req, 'businessId');
    const authz = await authorizeBusinessPermission(req, res, businessId, 'accounting.ledger.view');
    if (!authz.ok) return;

    const rowsRes = await db.execute(sql`
      SELECT
        i.id,
        i.income_number,
        i.income_date,
        i.payer_name,
        i.subtotal::text,
        i.tax_amount::text,
        i.total_amount::text,
        i.payment_method,
        i.reference,
        i.description,
        i.notes,
        i.status,
        fc.name AS category_name,
        coa.name AS deposit_account_name,
        je.entry_number AS journal_entry_number
      FROM other_incomes i
      INNER JOIN finance_categories fc ON fc.id = i.category_id
      INNER JOIN chart_of_accounts coa ON coa.id = i.deposit_account_id
      LEFT JOIN journal_entries je ON je.id = i.journal_entry_id
      WHERE i.business_id = ${businessId}
      ORDER BY i.income_date DESC, i.posted_at DESC
      LIMIT 300
    `);

    res.json({
      incomes: rowsRes.rows.map((r) => ({
        id: String(r['id']),
        incomeNumber: String(r['income_number']),
        incomeDate: String(r['income_date']),
        payerName: String(r['payer_name']),
        subtotal: String(r['subtotal']),
        taxAmount: String(r['tax_amount']),
        totalAmount: String(r['total_amount']),
        paymentMethod: String(r['payment_method']),
        reference: r['reference'] ? String(r['reference']) : null,
        description: String(r['description']),
        notes: r['notes'] ? String(r['notes']) : null,
        status: String(r['status']),
        categoryName: String(r['category_name']),
        depositAccountName: String(r['deposit_account_name']),
        journalEntryNumber: r['journal_entry_number'] ? String(r['journal_entry_number']) : null,
      })),
    });
  } catch (err) {
    handleError(res, err);
  }
});

router.post('/businesses/:businessId/finance/income', async (req: AuthRequest, res: Response) => {
  try {
    const businessId = paramStr(req, 'businessId');
    const authz = await authorizeBusinessPermission(req, res, businessId, 'accounting.ledger.create');
    if (!authz.ok) return;

    const body = z
      .object({
        categoryId: z.string().uuid(),
        customerId: z.string().uuid().optional().nullable(),
        payerName: z.string().trim().min(2).max(160),
        incomeDate: dateSchema,
        amount: numLike,
        taxCodeId: z.string().uuid().optional().nullable(),
        taxInclusive: z.boolean().default(false),
        paymentMethod: z.enum(['CASH', 'BANK_TRANSFER', 'MOBILE_MONEY', 'CHEQUE', 'CARD']).default('BANK_TRANSFER'),
        depositAccountId: z.string().uuid(),
        reference: z.string().trim().max(120).optional().nullable(),
        description: z.string().trim().min(2).max(240),
        notes: optRichText,
      })
      .parse(req.body);

    const result = await postOtherIncome({
      businessId,
      ...body,
      actorUserId: req.authUser!.id,
      actorEmail: req.authUser!.email,
    });
    res.status(201).json(result);
  } catch (err) {
    handleError(res, err);
  }
});

// =============================================================================
// 8. FINANCIAL STATEMENTS & GENERAL LEDGER DRILL-DOWN
// =============================================================================
router.get('/businesses/:businessId/finance/reports/pnl', async (req: AuthRequest, res: Response) => {
  try {
    const businessId = paramStr(req, 'businessId');
    const authz = await authorizeBusinessPermission(req, res, businessId, 'accounting.ledger.view');
    if (!authz.ok) return;

    const fromDate = queryStr(req, 'from', startOfYearIso());
    const toDate = queryStr(req, 'to', todayIso());
    res.json(await getProfitAndLossReport(businessId, fromDate, toDate));
  } catch (err) {
    handleError(res, err);
  }
});

router.get('/businesses/:businessId/finance/reports/balance-sheet', async (req: AuthRequest, res: Response) => {
  try {
    const businessId = paramStr(req, 'businessId');
    const authz = await authorizeBusinessPermission(req, res, businessId, 'accounting.ledger.view');
    if (!authz.ok) return;

    const asOfDate = queryStr(req, 'asOf', todayIso());
    res.json(await getBalanceSheetReport(businessId, asOfDate));
  } catch (err) {
    handleError(res, err);
  }
});

router.get('/businesses/:businessId/finance/reports/cash-flow', async (req: AuthRequest, res: Response) => {
  try {
    const businessId = paramStr(req, 'businessId');
    const authz = await authorizeBusinessPermission(req, res, businessId, 'accounting.ledger.view');
    if (!authz.ok) return;

    const fromDate = queryStr(req, 'from', startOfYearIso());
    const toDate = queryStr(req, 'to', todayIso());
    res.json(await getCashFlowReport(businessId, fromDate, toDate));
  } catch (err) {
    handleError(res, err);
  }
});

router.get('/businesses/:businessId/finance/reports/general-ledger', async (req: AuthRequest, res: Response) => {
  try {
    const businessId = paramStr(req, 'businessId');
    const authz = await authorizeBusinessPermission(req, res, businessId, 'accounting.ledger.view');
    if (!authz.ok) return;

    const accountId = queryStr(req, 'accountId');
    if (!accountId) {
      res.status(400).json({ error: 'Select a GL account to inspect.' });
      return;
    }
    const fromDate = queryStr(req, 'from', startOfYearIso());
    const toDate = queryStr(req, 'to', todayIso());
    res.json(await getGeneralLedgerStatement(businessId, accountId, fromDate, toDate));
  } catch (err) {
    handleError(res, err);
  }
});

router.get('/businesses/:businessId/finance/reports/vat', async (req: AuthRequest, res: Response) => {
  try {
    const businessId = paramStr(req, 'businessId');
    const authz = await authorizeBusinessPermission(req, res, businessId, 'accounting.ledger.view');
    if (!authz.ok) return;

    const fromDate = queryStr(req, 'from', startOfMonthIso());
    const toDate = queryStr(req, 'to', todayIso());
    res.json(await getVatReconciliationReport(businessId, fromDate, toDate));
  } catch (err) {
    handleError(res, err);
  }
});

// =============================================================================
// 9. TAX FILINGS & STATUTORY SETTLEMENTS
// =============================================================================
router.get('/businesses/:businessId/finance/tax-filings', async (req: AuthRequest, res: Response) => {
  try {
    const businessId = paramStr(req, 'businessId');
    const authz = await authorizeBusinessPermission(req, res, businessId, 'accounting.ledger.view');
    if (!authz.ok) return;

    const rows = await db
      .select()
      .from(taxFilings)
      .where(eq(taxFilings.businessId, businessId))
      .orderBy(desc(taxFilings.periodEnd), desc(taxFilings.createdAt));

    res.json({ taxFilings: rows });
  } catch (err) {
    handleError(res, err);
  }
});

router.post('/businesses/:businessId/finance/tax-filings', async (req: AuthRequest, res: Response) => {
  try {
    const businessId = paramStr(req, 'businessId');
    const authz = await authorizeBusinessPermission(req, res, businessId, 'accounting.ledger.create');
    if (!authz.ok) return;

    const body = z
      .object({
        taxType: z.enum(['VAT', 'WITHHOLDING', 'SDL']).default('VAT'),
        periodStart: dateSchema,
        periodEnd: dateSchema,
        notes: optRichText,
      })
      .parse(req.body);

    if (body.periodEnd < body.periodStart) {
      res.status(400).json({ error: 'Period end date must be on or after the start date.' });
      return;
    }

    const filing = await createTaxFiling({
      businessId,
      ...body,
      actorUserId: req.authUser!.id,
      actorEmail: req.authUser!.email,
    });
    res.status(201).json({ filing });
  } catch (err) {
    handleError(res, err);
  }
});

router.post('/businesses/:businessId/finance/tax-filings/:id/file', async (req: AuthRequest, res: Response) => {
  try {
    const businessId = paramStr(req, 'businessId');
    const authz = await authorizeBusinessPermission(req, res, businessId, 'accounting.ledger.approve');
    if (!authz.ok) return;

    const body = z.object({ paymentReference: z.string().trim().max(120).optional().nullable() }).parse(req.body ?? {});
    const filing = await markTaxFilingFiled({
      businessId,
      filingId: paramStr(req, 'id'),
      paymentReference: body.paymentReference ?? null,
      actorUserId: req.authUser!.id,
      actorEmail: req.authUser!.email,
    });
    res.json({ filing });
  } catch (err) {
    handleError(res, err);
  }
});

router.post('/businesses/:businessId/finance/tax-filings/:id/pay', async (req: AuthRequest, res: Response) => {
  try {
    const businessId = paramStr(req, 'businessId');
    const authz = await authorizeBusinessPermission(req, res, businessId, 'accounting.ledger.pay');
    if (!authz.ok) return;

    const body = z
      .object({
        paymentAccountId: z.string().uuid(),
        paymentDate: dateSchema,
        paymentReference: z.string().trim().min(2).max(120),
      })
      .parse(req.body);

    const result = await settleTaxFiling({
      businessId,
      filingId: paramStr(req, 'id'),
      ...body,
      actorUserId: req.authUser!.id,
      actorEmail: req.authUser!.email,
    });
    res.json(result);
  } catch (err) {
    handleError(res, err);
  }
});

// =============================================================================
// 10. OPENING BALANCES & FISCAL YEAR-END CLOSING
// =============================================================================
router.get('/businesses/:businessId/finance/opening-balances', async (req: AuthRequest, res: Response) => {
  try {
    const businessId = paramStr(req, 'businessId');
    const authz = await authorizeBusinessPermission(req, res, businessId, 'accounting.ledger.view');
    if (!authz.ok) return;

    const [batches, years] = await Promise.all([
      db
        .select()
        .from(openingBalanceBatches)
        .where(eq(openingBalanceBatches.businessId, businessId))
        .orderBy(desc(openingBalanceBatches.postedAt)),
      db
        .select()
        .from(fiscalYears)
        .where(eq(fiscalYears.businessId, businessId))
        .orderBy(asc(fiscalYears.startDate)),
    ]);

    res.json({ batches, fiscalYears: years });
  } catch (err) {
    handleError(res, err);
  }
});

router.post('/businesses/:businessId/finance/opening-balances', async (req: AuthRequest, res: Response) => {
  try {
    const businessId = paramStr(req, 'businessId');
    const authz = await authorizeBusinessPermission(req, res, businessId, 'accounting.ledger.manage_settings');
    if (!authz.ok) return;

    const body = z
      .object({
        asOfDate: dateSchema,
        description: z.string().trim().min(3).max(240),
        autoBalanceEquity: z.boolean().default(true),
        lines: z
          .array(
            z.object({
              accountId: z.string().uuid(),
              debit: numLike,
              credit: numLike,
              description: z.string().trim().max(200).optional().nullable(),
            }),
          )
          .min(1),
      })
      .parse(req.body);

    const result = await postOpeningBalanceBatch({
      businessId,
      ...body,
      actorUserId: req.authUser!.id,
      actorEmail: req.authUser!.email,
    });
    res.status(201).json(result);
  } catch (err) {
    handleError(res, err);
  }
});

router.post('/businesses/:businessId/finance/fiscal-years/:fiscalYearId/close', async (req: AuthRequest, res: Response) => {
  try {
    const businessId = paramStr(req, 'businessId');
    const authz = await authorizeBusinessPermission(req, res, businessId, 'accounting.ledger.manage_settings');
    if (!authz.ok) return;

    const result = await closeFiscalYear({
      businessId,
      fiscalYearId: paramStr(req, 'fiscalYearId'),
      actorUserId: req.authUser!.id,
      actorEmail: req.authUser!.email,
    });
    res.json(result);
  } catch (err) {
    handleError(res, err);
  }
});

// Keep unused imports clean by referencing them nowhere
void cashBankTransactions;
void bankReconciliations;
void expenses;
void otherIncomes;

export default router;
