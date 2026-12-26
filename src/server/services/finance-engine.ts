import Decimal from 'decimal.js';
import { and, asc, desc, eq, inArray, lte, sql } from 'drizzle-orm';
import { db } from '../../db/index.ts';
import {
  accountingPeriods,
  bankAccounts,
  bankReconciliationLines,
  bankReconciliations,
  businessSettings,
  cashBankTransactions,
  chartOfAccounts,
  expenses,
  financeCategories,
  fiscalYears,
  journalEntries,
  journalEntryLines,
  openingBalanceBatches,
  otherIncomes,
  taxCodes,
  taxFilings,
} from '../../db/schema.ts';
import { writeAuditLog } from '../audit.ts';
import {
  AccountingError,
  ensureBusinessAccountingDefaults,
  postJournalEntry,
} from './accounting-engine.ts';
import { nextDocumentNumber, type DbTx } from './sequence.ts';

Decimal.set({ precision: 28, rounding: Decimal.ROUND_HALF_UP });

export class FinanceError extends Error {
  status: number;
  constructor(message: string, status = 400) {
    super(message);
    this.status = status;
  }
}

export interface TaxBreakdownResult {
  subtotal: string;
  taxAmount: string;
  totalAmount: string;
}

/**
 * Pure Decimal helper for tax-inclusive or tax-exclusive expense/income calculation.
 * Never uses floating-point arithmetic.
 */
export function calcTaxBreakdown(
  amountInput: string | number,
  ratePercentInput: string | number,
  taxInclusive: boolean,
): TaxBreakdownResult {
  const amount = new Decimal(amountInput || 0);
  const rate = new Decimal(ratePercentInput || 0);
  if (amount.lte(0)) {
    throw new FinanceError('Amount must be greater than zero.');
  }
  if (rate.lt(0) || rate.gt(100)) {
    throw new FinanceError('Tax rate must be between 0% and 100%.');
  }
  if (rate.eq(0)) {
    const fixed = amount.toDecimalPlaces(4).toFixed(4);
    return { subtotal: fixed, taxAmount: '0.0000', totalAmount: fixed };
  }
  if (taxInclusive) {
    const divisor = new Decimal(1).plus(rate.div(100));
    const subtotal = amount.div(divisor).toDecimalPlaces(4);
    const taxAmount = amount.minus(subtotal).toDecimalPlaces(4);
    return {
      subtotal: subtotal.toFixed(4),
      taxAmount: taxAmount.toFixed(4),
      totalAmount: amount.toDecimalPlaces(4).toFixed(4),
    };
  }
  const taxAmount = amount.mul(rate.div(100)).toDecimalPlaces(4);
  const totalAmount = amount.plus(taxAmount).toDecimalPlaces(4);
  return {
    subtotal: amount.toDecimalPlaces(4).toFixed(4),
    taxAmount: taxAmount.toFixed(4),
    totalAmount: totalAmount.toFixed(4),
  };
}

export function calcProfitAndLossTotals(
  rows: Array<{ accountType: string; debit: string | number; credit: string | number }>,
) {
  let totalRevenue = new Decimal(0);
  let totalCogs = new Decimal(0);
  let totalExpenses = new Decimal(0);
  for (const r of rows) {
    const dr = new Decimal(r.debit || 0);
    const cr = new Decimal(r.credit || 0);
    if (r.accountType === 'REVENUE') {
      totalRevenue = totalRevenue.plus(cr.minus(dr));
    } else if (r.accountType === 'COGS') {
      totalCogs = totalCogs.plus(dr.minus(cr));
    } else if (r.accountType === 'EXPENSE') {
      totalExpenses = totalExpenses.plus(dr.minus(cr));
    }
  }
  const grossProfit = totalRevenue.minus(totalCogs);
  const netProfit = grossProfit.minus(totalExpenses);
  return {
    totalRevenue: totalRevenue.toDecimalPlaces(4).toFixed(4),
    totalCogs: totalCogs.toDecimalPlaces(4).toFixed(4),
    grossProfit: grossProfit.toDecimalPlaces(4).toFixed(4),
    totalExpenses: totalExpenses.toDecimalPlaces(4).toFixed(4),
    netProfit: netProfit.toDecimalPlaces(4).toFixed(4),
  };
}

async function getAccountByCode(tx: DbTx, businessId: string, code: string) {
  const [acc] = await tx
    .select()
    .from(chartOfAccounts)
    .where(and(eq(chartOfAccounts.businessId, businessId), eq(chartOfAccounts.code, code)))
    .limit(1);
  if (!acc) {
    throw new FinanceError(`Required GL account ${code} is missing for this business.`, 409);
  }
  return acc;
}

async function resolveTaxRate(tx: DbTx, businessId: string, taxCodeId: string | null | undefined) {
  if (!taxCodeId) return { id: null, rate: new Decimal(0) };
  const [tc] = await tx
    .select()
    .from(taxCodes)
    .where(and(eq(taxCodes.id, taxCodeId), eq(taxCodes.businessId, businessId)))
    .limit(1);
  if (!tc) throw new FinanceError('Selected tax code does not belong to this business.', 400);
  return { id: tc.id, rate: new Decimal(tc.rate) };
}

const DEFAULT_BANK_ACCOUNTS: Array<{
  code: string;
  name: string;
  accountType: 'CASH' | 'BANK' | 'MOBILE_MONEY';
  glCode: string;
  institutionName: string;
}> = [
  { code: 'CASH-MAIN', name: 'Main Cash Drawer', accountType: 'CASH', glCode: '1000', institutionName: 'Internal Vault / Till' },
  { code: 'BANK-MAIN', name: 'Main Bank Account (TZS)', accountType: 'BANK', glCode: '1010', institutionName: 'Commercial Bank (TZS)' },
  { code: 'MOB-MPESA', name: 'M-Pesa / Mobile Money Till', accountType: 'MOBILE_MONEY', glCode: '1020', institutionName: 'Vodacom M-Pesa / Tigo / Airtel' },
];

const DEFAULT_FINANCE_CATEGORIES: Array<{
  code: string;
  name: string;
  categoryType: 'EXPENSE' | 'INCOME';
  glCode: string;
  description: string;
}> = [
  { code: 'EXP-RENT', name: 'Rent & Premises', categoryType: 'EXPENSE', glCode: '6000', description: 'Shop, office and warehouse lease expenses' },
  { code: 'EXP-UTIL', name: 'Utilities & Power (TANESCO/Water)', categoryType: 'EXPENSE', glCode: '6000', description: 'Electricity, water, internet and telecom' },
  { code: 'EXP-FUEL', name: 'Fuel, Transport & Delivery', categoryType: 'EXPENSE', glCode: '6000', description: 'Vehicle fuel, logistics and travel costs' },
  { code: 'EXP-OFFICE', name: 'Office Supplies & Stationery', categoryType: 'EXPENSE', glCode: '6000', description: 'Consumables, printing and admin items' },
  { code: 'EXP-SAL', name: 'Salaries & Casual Labor', categoryType: 'EXPENSE', glCode: '6100', description: 'Wages, casual labor and staff allowances' },
  { code: 'EXP-BANK', name: 'Bank & Mobile Money Charges', categoryType: 'EXPENSE', glCode: '6000', description: 'Transfer fees, withdrawal charges and levies' },
  { code: 'EXP-MKT', name: 'Marketing & Promotion', categoryType: 'EXPENSE', glCode: '6000', description: 'Advertising, branding and sales promotions' },
  { code: 'INC-OTHER', name: 'Other Operating Income', categoryType: 'INCOME', glCode: '4000', description: 'Miscellaneous non-inventory revenue' },
  { code: 'INC-INT', name: 'Bank Interest Income', categoryType: 'INCOME', glCode: '4200', description: 'Interest earned on deposit accounts' },
  { code: 'INC-COMM', name: 'Commission & Rebates', categoryType: 'INCOME', glCode: '4200', description: 'Agency commissions and supplier rebates' },
];

/**
 * Idempotently seeds default Phase 5 bank/cash/mobile accounts and expense/income categories.
 */
export async function ensurePhase5Defaults(businessId: string): Promise<void> {
  await db.transaction(async (tx) => {
    await ensurePhase5DefaultsTx(tx, businessId);
  });
}

export async function ensurePhase5DefaultsTx(tx: DbTx, businessId: string): Promise<void> {
  await ensureBusinessAccountingDefaults(tx, businessId);

  const coaRows = await tx
    .select({ id: chartOfAccounts.id, code: chartOfAccounts.code })
    .from(chartOfAccounts)
    .where(eq(chartOfAccounts.businessId, businessId));
  const codeMap = new Map(coaRows.map((a) => [a.code, a.id]));

  const existingBanks = await tx
    .select({ code: bankAccounts.code })
    .from(bankAccounts)
    .where(eq(bankAccounts.businessId, businessId));
  if (existingBanks.length === 0) {
    for (const b of DEFAULT_BANK_ACCOUNTS) {
      const glAccountId = codeMap.get(b.glCode);
      if (!glAccountId) continue;
      await tx
        .insert(bankAccounts)
        .values({
          businessId,
          glAccountId,
          accountType: b.accountType,
          code: b.code,
          name: b.name,
          institutionName: b.institutionName,
          currency: 'TZS',
          openingBalance: '0.0000',
          isActive: true,
        })
        .onConflictDoNothing();
    }
  }

  const existingCats = await tx
    .select({ code: financeCategories.code })
    .from(financeCategories)
    .where(eq(financeCategories.businessId, businessId));
  if (existingCats.length === 0) {
    for (const c of DEFAULT_FINANCE_CATEGORIES) {
      const glAccountId = codeMap.get(c.glCode);
      if (!glAccountId) continue;
      await tx
        .insert(financeCategories)
        .values({
          businessId,
          categoryType: c.categoryType,
          code: c.code,
          name: c.name,
          glAccountId,
          description: c.description,
          isActive: true,
        })
        .onConflictDoNothing();
    }
  }
}

// =============================================================================
// 1. CASH & BANK TRANSACTIONS / TRANSFERS
// =============================================================================
export async function postCashBankTransaction(params: {
  businessId: string;
  branchId?: string | null;
  txType: 'DEPOSIT' | 'WITHDRAWAL' | 'TRANSFER' | 'BANK_CHARGE' | 'INTEREST';
  txDate: string;
  bankAccountId: string;
  counterpartyBankAccountId?: string | null;
  offsetGlAccountId?: string | null;
  amount: string | number;
  reference?: string | null;
  description: string;
  notes?: string | null;
  actorUserId: string;
  actorEmail: string;
}) {
  const amt = new Decimal(params.amount || 0).toDecimalPlaces(4);
  if (amt.lte(0)) {
    throw new FinanceError('Transaction amount must be greater than zero.');
  }

  return db.transaction(async (tx) => {
    await ensurePhase5DefaultsTx(tx, params.businessId);

    const [bankAcc] = await tx
      .select()
      .from(bankAccounts)
      .where(and(eq(bankAccounts.id, params.bankAccountId), eq(bankAccounts.businessId, params.businessId)))
      .limit(1);
    if (!bankAcc) throw new FinanceError('Selected bank/cash account was not found.', 404);
    if (!bankAcc.isActive) throw new FinanceError('Selected bank/cash account is inactive.', 409);

    let debitAccountId: string;
    let creditAccountId: string;
    let offsetGlAccountId: string | null = params.offsetGlAccountId ?? null;
    let counterpartyId: string | null = params.counterpartyBankAccountId ?? null;

    if (params.txType === 'TRANSFER') {
      if (!counterpartyId || counterpartyId === bankAcc.id) {
        throw new FinanceError('Select a different destination bank/cash account for a transfer.');
      }
      const [dest] = await tx
        .select()
        .from(bankAccounts)
        .where(and(eq(bankAccounts.id, counterpartyId), eq(bankAccounts.businessId, params.businessId)))
        .limit(1);
      if (!dest) throw new FinanceError('Destination bank/cash account was not found.', 404);
      if (!dest.isActive) throw new FinanceError('Destination bank/cash account is inactive.', 409);
      debitAccountId = dest.glAccountId;
      creditAccountId = bankAcc.glAccountId;
    } else if (params.txType === 'DEPOSIT') {
      const offsetId = offsetGlAccountId ?? (await getAccountByCode(tx, params.businessId, '3100')).id;
      offsetGlAccountId = offsetId;
      debitAccountId = bankAcc.glAccountId;
      creditAccountId = offsetId;
      counterpartyId = null;
    } else if (params.txType === 'WITHDRAWAL') {
      const offsetId = offsetGlAccountId ?? (await getAccountByCode(tx, params.businessId, '3100')).id;
      offsetGlAccountId = offsetId;
      debitAccountId = offsetId;
      creditAccountId = bankAcc.glAccountId;
      counterpartyId = null;
    } else if (params.txType === 'BANK_CHARGE') {
      const offsetId = offsetGlAccountId ?? (await getAccountByCode(tx, params.businessId, '6000')).id;
      offsetGlAccountId = offsetId;
      debitAccountId = offsetId;
      creditAccountId = bankAcc.glAccountId;
      counterpartyId = null;
    } else {
      // INTEREST
      const offsetId = offsetGlAccountId ?? (await getAccountByCode(tx, params.businessId, '4200')).id;
      offsetGlAccountId = offsetId;
      debitAccountId = bankAcc.glAccountId;
      creditAccountId = offsetId;
      counterpartyId = null;
    }

    const txNumber = await nextDocumentNumber(tx, params.businessId, 'CASH_BANK_TX', 'CBT-', 'Cash/Bank Transaction');

    const je = await postJournalEntry(tx, {
      businessId: params.businessId,
      branchId: params.branchId ?? bankAcc.branchId ?? null,
      entryDate: params.txDate,
      sourceModule: 'CASH_BANK',
      sourceType: params.txType,
      reference: params.reference ?? txNumber,
      description: `${params.txType.replace(/_/g, ' ')} (${txNumber}): ${params.description}`,
      actorUserId: params.actorUserId,
      actorEmail: params.actorEmail,
      lines: [
        { accountId: debitAccountId, description: params.description, debit: amt, credit: 0 },
        { accountId: creditAccountId, description: params.description, debit: 0, credit: amt },
      ],
    });

    const [created] = await tx
      .insert(cashBankTransactions)
      .values({
        businessId: params.businessId,
        branchId: params.branchId ?? bankAcc.branchId ?? null,
        txNumber,
        txType: params.txType,
        txDate: params.txDate,
        bankAccountId: bankAcc.id,
        counterpartyBankAccountId: counterpartyId,
        offsetGlAccountId,
        amount: amt.toFixed(4),
        reference: params.reference ?? null,
        description: params.description,
        notes: params.notes ?? null,
        status: 'POSTED',
        journalEntryId: je.id,
        createdBy: params.actorUserId,
      })
      .returning();

    await writeAuditLog(
      {
        businessId: params.businessId,
        branchId: params.branchId ?? bankAcc.branchId ?? null,
        userId: params.actorUserId,
        userEmail: params.actorEmail,
        module: 'finance',
        entityType: 'cash_bank_transaction',
        entityId: created.id,
        action: 'CREATE',
        summary: `Posted ${params.txType} ${txNumber} (${amt.toFixed(2)}) on ${bankAcc.name}`,
        afterData: { txNumber, txType: params.txType, amount: amt.toFixed(4), journalEntryId: je.id },
      },
      tx,
    );

    return { transaction: created, journalEntry: je };
  });
}

// =============================================================================
// 2. BANK RECONCILIATION
// =============================================================================
export async function getBankReconciliationCandidates(
  businessId: string,
  bankAccountId: string,
  asOfDate: string,
) {
  const [bankAcc] = await db
    .select()
    .from(bankAccounts)
    .where(and(eq(bankAccounts.id, bankAccountId), eq(bankAccounts.businessId, businessId)))
    .limit(1);
  if (!bankAcc) throw new FinanceError('Bank/cash account not found.', 404);

  const bookRes = await db.execute(sql`
    SELECT COALESCE(SUM(jel.debit - jel.credit), 0)::text AS book_balance
    FROM journal_entry_lines jel
    INNER JOIN journal_entries je ON je.id = jel.journal_entry_id
    WHERE jel.business_id = ${businessId}
      AND jel.account_id = ${bankAcc.glAccountId}
      AND je.entry_date <= ${asOfDate}
  `);
  const bookBalance = new Decimal(String((bookRes.rows[0] as { book_balance?: string })?.book_balance ?? '0')).toFixed(4);

  const clearedPriorRes = await db.execute(sql`
    SELECT COALESCE(SUM(brl.amount_signed), 0)::text AS cleared_prior
    FROM bank_reconciliation_lines brl
    INNER JOIN bank_reconciliations br ON br.id = brl.reconciliation_id
    WHERE br.business_id = ${businessId}
      AND br.bank_account_id = ${bankAccountId}
      AND br.status = 'RECONCILED'
      AND brl.is_cleared = true
  `);
  const clearedPrior = new Decimal(String((clearedPriorRes.rows[0] as { cleared_prior?: string })?.cleared_prior ?? '0')).toFixed(4);

  const candidatesRes = await db.execute(sql`
    SELECT
      jel.id AS journal_entry_line_id,
      je.id AS journal_entry_id,
      je.entry_number,
      je.entry_date,
      je.source_module,
      je.reference,
      jel.description,
      jel.debit::text,
      jel.credit::text,
      (jel.debit - jel.credit)::text AS amount_signed,
      EXISTS (
        SELECT 1
        FROM bank_reconciliation_lines brl
        INNER JOIN bank_reconciliations br ON br.id = brl.reconciliation_id
        WHERE brl.journal_entry_line_id = jel.id
          AND br.business_id = ${businessId}
          AND br.status = 'RECONCILED'
          AND brl.is_cleared = true
      ) AS already_cleared
    FROM journal_entry_lines jel
    INNER JOIN journal_entries je ON je.id = jel.journal_entry_id
    WHERE jel.business_id = ${businessId}
      AND jel.account_id = ${bankAcc.glAccountId}
      AND je.entry_date <= ${asOfDate}
    ORDER BY je.entry_date ASC, je.entry_number ASC, jel.line_number ASC
  `);

  return {
    bankAccount: bankAcc,
    asOfDate,
    bookBalance,
    clearedPrior,
    lines: candidatesRes.rows.map((r) => ({
      journalEntryLineId: String(r['journal_entry_line_id']),
      journalEntryId: String(r['journal_entry_id']),
      entryNumber: String(r['entry_number']),
      entryDate: String(r['entry_date']),
      sourceModule: String(r['source_module']),
      reference: r['reference'] ? String(r['reference']) : null,
      description: String(r['description']),
      debit: String(r['debit']),
      credit: String(r['credit']),
      amountSigned: String(r['amount_signed']),
      alreadyCleared: Boolean(r['already_cleared']),
    })),
  };
}

export async function createBankReconciliation(params: {
  businessId: string;
  bankAccountId: string;
  statementDate: string;
  statementBalance: string | number;
  clearedJournalEntryLineIds: string[];
  finalize: boolean;
  notes?: string | null;
  actorUserId: string;
  actorEmail: string;
}) {
  const statementBalance = new Decimal(params.statementBalance || 0).toDecimalPlaces(4);
  const uniqueLineIds = [...new Set(params.clearedJournalEntryLineIds)];

  return db.transaction(async (tx) => {
    const [bankAcc] = await tx
      .select()
      .from(bankAccounts)
      .where(and(eq(bankAccounts.id, params.bankAccountId), eq(bankAccounts.businessId, params.businessId)))
      .limit(1);
    if (!bankAcc) throw new FinanceError('Bank/cash account not found.', 404);

    const bookRes = await tx.execute(sql`
      SELECT COALESCE(SUM(jel.debit - jel.credit), 0)::text AS book_balance
      FROM journal_entry_lines jel
      INNER JOIN journal_entries je ON je.id = jel.journal_entry_id
      WHERE jel.business_id = ${params.businessId}
        AND jel.account_id = ${bankAcc.glAccountId}
        AND je.entry_date <= ${params.statementDate}
    `);
    const bookBalance = new Decimal(String((bookRes.rows[0] as { book_balance?: string })?.book_balance ?? '0')).toDecimalPlaces(4);

    let selectedLines: Array<{ id: string; amountSigned: Decimal }> = [];
    if (uniqueLineIds.length > 0) {
      const rows = await tx
        .select({
          id: journalEntryLines.id,
          debit: journalEntryLines.debit,
          credit: journalEntryLines.credit,
          accountId: journalEntryLines.accountId,
        })
        .from(journalEntryLines)
        .where(
          and(
            eq(journalEntryLines.businessId, params.businessId),
            eq(journalEntryLines.accountId, bankAcc.glAccountId),
            inArray(journalEntryLines.id, uniqueLineIds),
          ),
        );
      if (rows.length !== uniqueLineIds.length) {
        throw new FinanceError('One or more selected ledger lines do not belong to this bank account.');
      }
      selectedLines = rows.map((r) => ({
        id: r.id,
        amountSigned: new Decimal(r.debit).minus(new Decimal(r.credit)).toDecimalPlaces(4),
      }));
    }

    const clearedBalance = selectedLines.reduce((acc, l) => acc.plus(l.amountSigned), new Decimal(0)).toDecimalPlaces(4);
    const difference = statementBalance.minus(clearedBalance).toDecimalPlaces(4);

    if (params.finalize && !difference.eq(0)) {
      throw new FinanceError(
        `Cannot finalize reconciliation while difference is ${difference.toFixed(2)}. Cleared items (${clearedBalance.toFixed(2)}) must equal statement balance (${statementBalance.toFixed(2)}).`,
        409,
      );
    }

    const reconNumber = await nextDocumentNumber(tx, params.businessId, 'BANK_RECON', 'BR-', 'Bank Reconciliation');
    const [recon] = await tx
      .insert(bankReconciliations)
      .values({
        businessId: params.businessId,
        bankAccountId: bankAcc.id,
        reconNumber,
        statementDate: params.statementDate,
        statementBalance: statementBalance.toFixed(4),
        bookBalance: bookBalance.toFixed(4),
        clearedBalance: clearedBalance.toFixed(4),
        difference: difference.toFixed(4),
        status: params.finalize ? 'RECONCILED' : 'DRAFT',
        notes: params.notes ?? null,
        reconciledBy: params.finalize ? params.actorUserId : null,
        reconciledAt: params.finalize ? new Date() : null,
        createdBy: params.actorUserId,
      })
      .returning();

    if (selectedLines.length > 0) {
      await tx.insert(bankReconciliationLines).values(
        selectedLines.map((l) => ({
          reconciliationId: recon.id,
          businessId: params.businessId,
          journalEntryLineId: l.id,
          amountSigned: l.amountSigned.toFixed(4),
          isCleared: true,
        })),
      );
    }

    await writeAuditLog(
      {
        businessId: params.businessId,
        userId: params.actorUserId,
        userEmail: params.actorEmail,
        module: 'finance',
        entityType: 'bank_reconciliation',
        entityId: recon.id,
        action: params.finalize ? 'APPROVE' : 'CREATE',
        summary: `${params.finalize ? 'Finalized' : 'Saved draft'} bank reconciliation ${reconNumber} for ${bankAcc.name} (diff: ${difference.toFixed(2)})`,
        afterData: {
          reconNumber,
          statementBalance: statementBalance.toFixed(4),
          clearedBalance: clearedBalance.toFixed(4),
          difference: difference.toFixed(4),
          status: recon.status,
        },
      },
      tx,
    );

    return recon;
  });
}

// =============================================================================
// 3. EXPENSES: REQUEST -> APPROVE/REJECT -> PAY -> REFUND
// =============================================================================
export async function createExpense(params: {
  businessId: string;
  branchId?: string | null;
  categoryId: string;
  supplierId?: string | null;
  payeeName: string;
  expenseDate: string;
  amount: string | number;
  taxCodeId?: string | null;
  taxInclusive?: boolean;
  paymentMethod?: 'CASH' | 'BANK_TRANSFER' | 'MOBILE_MONEY' | 'CHEQUE' | 'CARD';
  reference?: string | null;
  description: string;
  notes?: string | null;
  submitImmediately?: boolean;
  actorUserId: string;
  actorEmail: string;
}) {
  return db.transaction(async (tx) => {
    await ensurePhase5DefaultsTx(tx, params.businessId);

    const [cat] = await tx
      .select()
      .from(financeCategories)
      .where(
        and(
          eq(financeCategories.id, params.categoryId),
          eq(financeCategories.businessId, params.businessId),
          eq(financeCategories.categoryType, 'EXPENSE'),
        ),
      )
      .limit(1);
    if (!cat) throw new FinanceError('Selected expense category was not found.', 404);

    const taxInfo = await resolveTaxRate(tx, params.businessId, params.taxCodeId ?? cat.defaultTaxCodeId);
    const breakdown = calcTaxBreakdown(params.amount, taxInfo.rate.toString(), Boolean(params.taxInclusive));

    const expenseNumber = await nextDocumentNumber(tx, params.businessId, 'EXPENSE', 'EXP-', 'Expense Voucher');
    const [created] = await tx
      .insert(expenses)
      .values({
        businessId: params.businessId,
        branchId: params.branchId ?? null,
        categoryId: cat.id,
        supplierId: params.supplierId ?? null,
        payeeName: params.payeeName.trim(),
        expenseNumber,
        expenseDate: params.expenseDate,
        taxCodeId: taxInfo.id,
        taxInclusive: Boolean(params.taxInclusive),
        subtotal: breakdown.subtotal,
        taxAmount: breakdown.taxAmount,
        totalAmount: breakdown.totalAmount,
        paymentMethod: params.paymentMethod ?? 'CASH',
        reference: params.reference ?? null,
        description: params.description.trim(),
        notes: params.notes ?? null,
        status: params.submitImmediately === false ? 'DRAFT' : 'SUBMITTED',
        requestedBy: params.actorUserId,
      })
      .returning();

    await writeAuditLog(
      {
        businessId: params.businessId,
        branchId: params.branchId ?? null,
        userId: params.actorUserId,
        userEmail: params.actorEmail,
        module: 'finance',
        entityType: 'expense',
        entityId: created.id,
        action: 'CREATE',
        summary: `Created expense ${expenseNumber} for ${created.payeeName} (${created.totalAmount})`,
        afterData: { expenseNumber, totalAmount: created.totalAmount, status: created.status },
      },
      tx,
    );

    return created;
  });
}

export async function decideExpense(params: {
  businessId: string;
  expenseId: string;
  decision: 'APPROVE' | 'REJECT';
  reason?: string | null;
  actorUserId: string;
  actorEmail: string;
}) {
  return db.transaction(async (tx) => {
    const [exp] = await tx
      .select()
      .from(expenses)
      .where(and(eq(expenses.id, params.expenseId), eq(expenses.businessId, params.businessId)))
      .limit(1);
    if (!exp) throw new FinanceError('Expense voucher not found.', 404);
    if (!['DRAFT', 'SUBMITTED'].includes(exp.status)) {
      throw new FinanceError(`Expense ${exp.expenseNumber} is ${exp.status} and cannot be ${params.decision.toLowerCase()}d.`, 409);
    }

    const [settings] = await tx
      .select({ enforceMakerChecker: businessSettings.enforceMakerChecker })
      .from(businessSettings)
      .where(eq(businessSettings.businessId, params.businessId))
      .limit(1);
    if (params.decision === 'APPROVE' && settings?.enforceMakerChecker && exp.requestedBy === params.actorUserId) {
      throw new FinanceError(
        'Maker-checker policy is enabled: a different authorized user must approve an expense you created.',
        403,
      );
    }

    const nextStatus = params.decision === 'APPROVE' ? 'APPROVED' : 'REJECTED';
    const [updated] = await tx
      .update(expenses)
      .set({
        status: nextStatus,
        approvedBy: params.actorUserId,
        approvedAt: new Date(),
        rejectedReason: params.decision === 'REJECT' ? (params.reason ?? 'Rejected by approver') : null,
        updatedAt: new Date(),
      })
      .where(eq(expenses.id, exp.id))
      .returning();

    await writeAuditLog(
      {
        businessId: params.businessId,
        branchId: exp.branchId,
        userId: params.actorUserId,
        userEmail: params.actorEmail,
        module: 'finance',
        entityType: 'expense',
        entityId: exp.id,
        action: params.decision === 'APPROVE' ? 'APPROVE' : 'REJECT',
        summary: `${params.decision === 'APPROVE' ? 'Approved' : 'Rejected'} expense ${exp.expenseNumber}`,
        afterData: { status: nextStatus, reason: params.reason ?? null },
      },
      tx,
    );

    return updated;
  });
}

export async function payExpense(params: {
  businessId: string;
  expenseId: string;
  paidFromAccountId: string; // GL account id or bankAccounts.glAccountId
  paymentMethod: 'CASH' | 'BANK_TRANSFER' | 'MOBILE_MONEY' | 'CHEQUE' | 'CARD';
  paymentDate: string;
  reference?: string | null;
  actorUserId: string;
  actorEmail: string;
}) {
  return db.transaction(async (tx) => {
    await ensurePhase5DefaultsTx(tx, params.businessId);

    const [exp] = await tx
      .select()
      .from(expenses)
      .where(and(eq(expenses.id, params.expenseId), eq(expenses.businessId, params.businessId)))
      .limit(1);
    if (!exp) throw new FinanceError('Expense voucher not found.', 404);
    if (exp.status !== 'APPROVED') {
      throw new FinanceError(`Expense ${exp.expenseNumber} must be APPROVED before payment (currently ${exp.status}).`, 409);
    }

    const [cat] = await tx
      .select()
      .from(financeCategories)
      .where(and(eq(financeCategories.id, exp.categoryId), eq(financeCategories.businessId, params.businessId)))
      .limit(1);
    if (!cat) throw new FinanceError('Expense category account mapping is missing.', 409);

    const subtotal = new Decimal(exp.subtotal);
    const taxAmt = new Decimal(exp.taxAmount);
    const totalAmt = new Decimal(exp.totalAmount);

    const lines: Array<{ accountId: string; description: string; debit: Decimal | number; credit: Decimal | number }> = [
      { accountId: cat.glAccountId, description: `${exp.expenseNumber}: ${exp.description}`, debit: subtotal, credit: 0 },
    ];
    if (taxAmt.gt(0)) {
      const inputVat = await getAccountByCode(tx, params.businessId, '1300');
      lines.push({ accountId: inputVat.id, description: `Input VAT on ${exp.expenseNumber}`, debit: taxAmt, credit: 0 });
    }
    lines.push({
      accountId: params.paidFromAccountId,
      description: `Payment of ${exp.expenseNumber} to ${exp.payeeName}`,
      debit: 0,
      credit: totalAmt,
    });

    const je = await postJournalEntry(tx, {
      businessId: params.businessId,
      branchId: exp.branchId,
      entryDate: params.paymentDate,
      sourceModule: 'EXPENSE',
      sourceType: 'EXPENSE_PAYMENT',
      sourceId: exp.id,
      reference: params.reference ?? exp.expenseNumber,
      description: `Expense payment ${exp.expenseNumber} (${exp.payeeName})`,
      idempotencyKey: `expense-pay-${exp.id}`,
      actorUserId: params.actorUserId,
      actorEmail: params.actorEmail,
      lines,
    });

    const [updated] = await tx
      .update(expenses)
      .set({
        status: 'PAID',
        paymentMethod: params.paymentMethod,
        paidFromAccountId: params.paidFromAccountId,
        reference: params.reference ?? exp.reference,
        journalEntryId: je.id,
        paidAt: new Date(),
        updatedAt: new Date(),
      })
      .where(eq(expenses.id, exp.id))
      .returning();

    await writeAuditLog(
      {
        businessId: params.businessId,
        branchId: exp.branchId,
        userId: params.actorUserId,
        userEmail: params.actorEmail,
        module: 'finance',
        entityType: 'expense',
        entityId: exp.id,
        action: 'PAY',
        summary: `Paid expense ${exp.expenseNumber} (${totalAmt.toFixed(2)}) via ${params.paymentMethod}`,
        afterData: { status: 'PAID', journalEntryId: je.id, totalAmount: totalAmt.toFixed(4) },
      },
      tx,
    );

    return { expense: updated, journalEntry: je };
  });
}

export async function refundExpense(params: {
  businessId: string;
  expenseId: string;
  refundDate: string;
  reason: string;
  actorUserId: string;
  actorEmail: string;
}) {
  return db.transaction(async (tx) => {
    const [exp] = await tx
      .select()
      .from(expenses)
      .where(and(eq(expenses.id, params.expenseId), eq(expenses.businessId, params.businessId)))
      .limit(1);
    if (!exp) throw new FinanceError('Expense voucher not found.', 404);
    if (exp.status !== 'PAID' || !exp.journalEntryId || !exp.paidFromAccountId) {
      throw new FinanceError('Only PAID expenses can be refunded.', 409);
    }

    const origLines = await tx
      .select()
      .from(journalEntryLines)
      .where(eq(journalEntryLines.journalEntryId, exp.journalEntryId));

    const refundJe = await postJournalEntry(tx, {
      businessId: params.businessId,
      branchId: exp.branchId,
      entryDate: params.refundDate,
      sourceModule: 'EXPENSE',
      sourceType: 'EXPENSE_REFUND',
      sourceId: exp.id,
      reference: exp.expenseNumber,
      description: `Refund of expense ${exp.expenseNumber}: ${params.reason}`,
      reversalOfId: exp.journalEntryId,
      idempotencyKey: `expense-refund-${exp.id}`,
      actorUserId: params.actorUserId,
      actorEmail: params.actorEmail,
      lines: origLines.map((l) => ({
        accountId: l.accountId,
        description: `Refund: ${l.description}`,
        debit: l.credit,
        credit: l.debit,
      })),
    });

    const [updated] = await tx
      .update(expenses)
      .set({
        status: 'REFUNDED',
        refundJournalEntryId: refundJe.id,
        updatedAt: new Date(),
      })
      .where(eq(expenses.id, exp.id))
      .returning();

    await writeAuditLog(
      {
        businessId: params.businessId,
        branchId: exp.branchId,
        userId: params.actorUserId,
        userEmail: params.actorEmail,
        module: 'finance',
        entityType: 'expense',
        entityId: exp.id,
        action: 'REVERSE',
        summary: `Refunded expense ${exp.expenseNumber}: ${params.reason}`,
        afterData: { status: 'REFUNDED', refundJournalEntryId: refundJe.id },
      },
      tx,
    );

    return { expense: updated, journalEntry: refundJe };
  });
}

// =============================================================================
// 4. OTHER INCOME REGISTRATION
// =============================================================================
export async function postOtherIncome(params: {
  businessId: string;
  branchId?: string | null;
  categoryId: string;
  customerId?: string | null;
  payerName: string;
  incomeDate: string;
  amount: string | number;
  taxCodeId?: string | null;
  taxInclusive?: boolean;
  paymentMethod: 'CASH' | 'BANK_TRANSFER' | 'MOBILE_MONEY' | 'CHEQUE' | 'CARD';
  depositAccountId: string;
  reference?: string | null;
  description: string;
  notes?: string | null;
  actorUserId: string;
  actorEmail: string;
}) {
  return db.transaction(async (tx) => {
    await ensurePhase5DefaultsTx(tx, params.businessId);

    const [cat] = await tx
      .select()
      .from(financeCategories)
      .where(
        and(
          eq(financeCategories.id, params.categoryId),
          eq(financeCategories.businessId, params.businessId),
          eq(financeCategories.categoryType, 'INCOME'),
        ),
      )
      .limit(1);
    if (!cat) throw new FinanceError('Selected income category was not found.', 404);

    const taxInfo = await resolveTaxRate(tx, params.businessId, params.taxCodeId ?? cat.defaultTaxCodeId);
    const breakdown = calcTaxBreakdown(params.amount, taxInfo.rate.toString(), Boolean(params.taxInclusive));
    const subtotal = new Decimal(breakdown.subtotal);
    const taxAmt = new Decimal(breakdown.taxAmount);
    const totalAmt = new Decimal(breakdown.totalAmount);

    const incomeNumber = await nextDocumentNumber(tx, params.businessId, 'OTHER_INCOME', 'INC-', 'Other Income Receipt');

    const lines: Array<{ accountId: string; description: string; debit: Decimal | number; credit: Decimal | number }> = [
      {
        accountId: params.depositAccountId,
        description: `Receipt ${incomeNumber} from ${params.payerName}`,
        debit: totalAmt,
        credit: 0,
      },
      {
        accountId: cat.glAccountId,
        description: `${incomeNumber}: ${params.description}`,
        debit: 0,
        credit: subtotal,
      },
    ];
    if (taxAmt.gt(0)) {
      const outputVat = await getAccountByCode(tx, params.businessId, '2100');
      lines.push({
        accountId: outputVat.id,
        description: `Output VAT on ${incomeNumber}`,
        debit: 0,
        credit: taxAmt,
      });
    }

    const je = await postJournalEntry(tx, {
      businessId: params.businessId,
      branchId: params.branchId ?? null,
      entryDate: params.incomeDate,
      sourceModule: 'OTHER_INCOME',
      sourceType: 'INCOME_RECEIPT',
      reference: params.reference ?? incomeNumber,
      description: `Other income ${incomeNumber} (${params.payerName})`,
      actorUserId: params.actorUserId,
      actorEmail: params.actorEmail,
      lines,
    });

    const [created] = await tx
      .insert(otherIncomes)
      .values({
        businessId: params.businessId,
        branchId: params.branchId ?? null,
        categoryId: cat.id,
        customerId: params.customerId ?? null,
        payerName: params.payerName.trim(),
        incomeNumber,
        incomeDate: params.incomeDate,
        taxCodeId: taxInfo.id,
        taxInclusive: Boolean(params.taxInclusive),
        subtotal: breakdown.subtotal,
        taxAmount: breakdown.taxAmount,
        totalAmount: breakdown.totalAmount,
        paymentMethod: params.paymentMethod,
        depositAccountId: params.depositAccountId,
        reference: params.reference ?? null,
        description: params.description.trim(),
        notes: params.notes ?? null,
        status: 'POSTED',
        journalEntryId: je.id,
        createdBy: params.actorUserId,
      })
      .returning();

    await writeAuditLog(
      {
        businessId: params.businessId,
        branchId: params.branchId ?? null,
        userId: params.actorUserId,
        userEmail: params.actorEmail,
        module: 'finance',
        entityType: 'other_income',
        entityId: created.id,
        action: 'CREATE',
        summary: `Posted other income ${incomeNumber} from ${created.payerName} (${totalAmt.toFixed(2)})`,
        afterData: { incomeNumber, totalAmount: totalAmt.toFixed(4), journalEntryId: je.id },
      },
      tx,
    );

    return { income: created, journalEntry: je };
  });
}

// =============================================================================
// 5. FINANCIAL STATEMENTS (RECONCILED DIRECTLY TO THE GENERAL LEDGER)
// =============================================================================
export async function getProfitAndLossReport(businessId: string, fromDate: string, toDate: string) {
  const cleanRes = await db.execute(sql`
    SELECT
      coa.id,
      coa.code,
      coa.name,
      coa.account_type,
      coa.sub_type,
      COALESCE(SUM(x.debit), 0)::text AS debit,
      COALESCE(SUM(x.credit), 0)::text AS credit
    FROM chart_of_accounts coa
    LEFT JOIN (
      SELECT jel.account_id, jel.debit, jel.credit
      FROM journal_entry_lines jel
      INNER JOIN journal_entries je ON je.id = jel.journal_entry_id
      WHERE jel.business_id = ${businessId}
        AND je.entry_date >= ${fromDate}
        AND je.entry_date <= ${toDate}
        AND COALESCE(je.source_type, '') <> 'YEAR_END_CLOSE'
    ) x ON x.account_id = coa.id
    WHERE coa.business_id = ${businessId}
      AND coa.account_type IN ('REVENUE', 'COGS', 'EXPENSE')
    GROUP BY coa.id, coa.code, coa.name, coa.account_type, coa.sub_type
    ORDER BY coa.code ASC
  `);

  const lines = cleanRes.rows.map((r) => {
    const accountType = String(r['account_type']);
    const dr = new Decimal(String(r['debit'] ?? '0'));
    const cr = new Decimal(String(r['credit'] ?? '0'));
    const amount = accountType === 'REVENUE' ? cr.minus(dr) : dr.minus(cr);
    return {
      accountId: String(r['id']),
      code: String(r['code']),
      name: String(r['name']),
      accountType,
      subType: String(r['sub_type']),
      debit: dr.toFixed(4),
      credit: cr.toFixed(4),
      amount: amount.toFixed(4),
    };
  });

  const totals = calcProfitAndLossTotals(lines);
  return {
    fromDate,
    toDate,
    revenue: lines.filter((l) => l.accountType === 'REVENUE' && !new Decimal(l.amount).eq(0)),
    cogs: lines.filter((l) => l.accountType === 'COGS' && !new Decimal(l.amount).eq(0)),
    expenses: lines.filter((l) => l.accountType === 'EXPENSE' && !new Decimal(l.amount).eq(0)),
    allLines: lines,
    totals,
  };
}

export async function getBalanceSheetReport(businessId: string, asOfDate: string) {
  const res = await db.execute(sql`
    SELECT
      coa.id,
      coa.code,
      coa.name,
      coa.account_type,
      coa.sub_type,
      COALESCE(SUM(x.debit), 0)::text AS debit,
      COALESCE(SUM(x.credit), 0)::text AS credit
    FROM chart_of_accounts coa
    LEFT JOIN (
      SELECT jel.account_id, jel.debit, jel.credit
      FROM journal_entry_lines jel
      INNER JOIN journal_entries je ON je.id = jel.journal_entry_id
      WHERE jel.business_id = ${businessId}
        AND je.entry_date <= ${asOfDate}
    ) x ON x.account_id = coa.id
    WHERE coa.business_id = ${businessId}
    GROUP BY coa.id, coa.code, coa.name, coa.account_type, coa.sub_type
    ORDER BY coa.code ASC
  `);

  const assets: Array<{ accountId: string; code: string; name: string; subType: string; balance: string }> = [];
  const liabilities: Array<{ accountId: string; code: string; name: string; subType: string; balance: string }> = [];
  const equity: Array<{ accountId: string; code: string; name: string; subType: string; balance: string }> = [];

  let totalAssets = new Decimal(0);
  let totalLiabilities = new Decimal(0);
  let totalEquity = new Decimal(0);
  let unclosedEarnings = new Decimal(0);

  for (const r of res.rows) {
    const accountType = String(r['account_type']);
    const dr = new Decimal(String(r['debit'] ?? '0'));
    const cr = new Decimal(String(r['credit'] ?? '0'));

    if (accountType === 'ASSET') {
      const bal = dr.minus(cr).toDecimalPlaces(4);
      totalAssets = totalAssets.plus(bal);
      if (!bal.eq(0)) {
        assets.push({ accountId: String(r['id']), code: String(r['code']), name: String(r['name']), subType: String(r['sub_type']), balance: bal.toFixed(4) });
      }
    } else if (accountType === 'LIABILITY') {
      const bal = cr.minus(dr).toDecimalPlaces(4);
      totalLiabilities = totalLiabilities.plus(bal);
      if (!bal.eq(0)) {
        liabilities.push({ accountId: String(r['id']), code: String(r['code']), name: String(r['name']), subType: String(r['sub_type']), balance: bal.toFixed(4) });
      }
    } else if (accountType === 'EQUITY') {
      const bal = cr.minus(dr).toDecimalPlaces(4);
      totalEquity = totalEquity.plus(bal);
      if (!bal.eq(0)) {
        equity.push({ accountId: String(r['id']), code: String(r['code']), name: String(r['name']), subType: String(r['sub_type']), balance: bal.toFixed(4) });
      }
    } else if (accountType === 'REVENUE') {
      unclosedEarnings = unclosedEarnings.plus(cr.minus(dr));
    } else {
      unclosedEarnings = unclosedEarnings.minus(dr.minus(cr));
    }
  }

  unclosedEarnings = unclosedEarnings.toDecimalPlaces(4);
  const totalEquityWithEarnings = totalEquity.plus(unclosedEarnings).toDecimalPlaces(4);
  const totalLiabilitiesAndEquity = totalLiabilities.plus(totalEquityWithEarnings).toDecimalPlaces(4);
  const variance = totalAssets.minus(totalLiabilitiesAndEquity).toDecimalPlaces(4);

  return {
    asOfDate,
    assets,
    liabilities,
    equity,
    unclosedEarnings: unclosedEarnings.toFixed(4),
    totals: {
      totalAssets: totalAssets.toFixed(4),
      totalLiabilities: totalLiabilities.toFixed(4),
      totalEquity: totalEquity.toFixed(4),
      totalEquityWithEarnings: totalEquityWithEarnings.toFixed(4),
      totalLiabilitiesAndEquity: totalLiabilitiesAndEquity.toFixed(4),
      variance: variance.toFixed(4),
      isBalanced: variance.eq(0),
    },
  };
}

export async function getCashFlowReport(businessId: string, fromDate: string, toDate: string) {
  const cashAccounts = await db
    .select({ id: chartOfAccounts.id, code: chartOfAccounts.code, name: chartOfAccounts.name })
    .from(chartOfAccounts)
    .where(and(eq(chartOfAccounts.businessId, businessId), inArray(chartOfAccounts.subType, ['CASH', 'BANK'])));

  const ids = cashAccounts.map((a) => a.id);
  if (ids.length === 0) {
    return {
      fromDate,
      toDate,
      openingBalance: '0.0000',
      totalInflows: '0.0000',
      totalOutflows: '0.0000',
      netChange: '0.0000',
      closingBalance: '0.0000',
      byModule: [],
      byAccount: [],
    };
  }

  const openingRes = await db.execute(sql`
    SELECT COALESCE(SUM(jel.debit - jel.credit), 0)::text AS bal
    FROM journal_entry_lines jel
    INNER JOIN journal_entries je ON je.id = jel.journal_entry_id
    INNER JOIN chart_of_accounts coa ON coa.id = jel.account_id
    WHERE jel.business_id = ${businessId}
      AND coa.sub_type IN ('CASH', 'BANK')
      AND je.entry_date < ${fromDate}
  `);
  const openingBalance = new Decimal(String((openingRes.rows[0] as { bal?: string })?.bal ?? '0')).toDecimalPlaces(4);

  const byModRes = await db.execute(sql`
    SELECT
      je.source_module,
      COALESCE(SUM(jel.debit), 0)::text AS inflow,
      COALESCE(SUM(jel.credit), 0)::text AS outflow,
      COALESCE(SUM(jel.debit - jel.credit), 0)::text AS net_amount
    FROM journal_entry_lines jel
    INNER JOIN journal_entries je ON je.id = jel.journal_entry_id
    INNER JOIN chart_of_accounts coa ON coa.id = jel.account_id
    WHERE jel.business_id = ${businessId}
      AND coa.sub_type IN ('CASH', 'BANK')
      AND je.entry_date >= ${fromDate}
      AND je.entry_date <= ${toDate}
    GROUP BY je.source_module
    ORDER BY je.source_module ASC
  `);

  let totalInflows = new Decimal(0);
  let totalOutflows = new Decimal(0);
  const byModule = byModRes.rows.map((r) => {
    const inf = new Decimal(String(r['inflow'] ?? '0'));
    const out = new Decimal(String(r['outflow'] ?? '0'));
    totalInflows = totalInflows.plus(inf);
    totalOutflows = totalOutflows.plus(out);
    return {
      sourceModule: String(r['source_module']),
      inflow: inf.toFixed(4),
      outflow: out.toFixed(4),
      net: new Decimal(String(r['net_amount'] ?? '0')).toFixed(4),
    };
  });

  const byAccRes = await db.execute(sql`
    SELECT
      coa.id,
      coa.code,
      coa.name,
      COALESCE(SUM(CASE WHEN je.entry_date < ${fromDate} THEN jel.debit - jel.credit ELSE 0 END), 0)::text AS opening,
      COALESCE(SUM(CASE WHEN je.entry_date >= ${fromDate} AND je.entry_date <= ${toDate} THEN jel.debit - jel.credit ELSE 0 END), 0)::text AS period_net,
      COALESCE(SUM(CASE WHEN je.entry_date <= ${toDate} THEN jel.debit - jel.credit ELSE 0 END), 0)::text AS closing
    FROM chart_of_accounts coa
    LEFT JOIN journal_entry_lines jel ON jel.account_id = coa.id AND jel.business_id = ${businessId}
    LEFT JOIN journal_entries je ON je.id = jel.journal_entry_id
    WHERE coa.business_id = ${businessId}
      AND coa.sub_type IN ('CASH', 'BANK')
    GROUP BY coa.id, coa.code, coa.name
    ORDER BY coa.code ASC
  `);

  const netChange = totalInflows.minus(totalOutflows).toDecimalPlaces(4);
  const closingBalance = openingBalance.plus(netChange).toDecimalPlaces(4);

  return {
    fromDate,
    toDate,
    openingBalance: openingBalance.toFixed(4),
    totalInflows: totalInflows.toFixed(4),
    totalOutflows: totalOutflows.toFixed(4),
    netChange: netChange.toFixed(4),
    closingBalance: closingBalance.toFixed(4),
    byModule,
    byAccount: byAccRes.rows.map((r) => ({
      accountId: String(r['id']),
      code: String(r['code']),
      name: String(r['name']),
      opening: new Decimal(String(r['opening'] ?? '0')).toFixed(4),
      periodNet: new Decimal(String(r['period_net'] ?? '0')).toFixed(4),
      closing: new Decimal(String(r['closing'] ?? '0')).toFixed(4),
    })),
  };
}

export async function getGeneralLedgerStatement(
  businessId: string,
  accountId: string,
  fromDate: string,
  toDate: string,
) {
  const [account] = await db
    .select()
    .from(chartOfAccounts)
    .where(and(eq(chartOfAccounts.id, accountId), eq(chartOfAccounts.businessId, businessId)))
    .limit(1);
  if (!account) throw new FinanceError('GL account not found.', 404);

  const isDebitNormal = account.normalBalance === 'DEBIT';

  const openRes = await db.execute(sql`
    SELECT COALESCE(SUM(jel.debit), 0)::text AS dr, COALESCE(SUM(jel.credit), 0)::text AS cr
    FROM journal_entry_lines jel
    INNER JOIN journal_entries je ON je.id = jel.journal_entry_id
    WHERE jel.business_id = ${businessId}
      AND jel.account_id = ${accountId}
      AND je.entry_date < ${fromDate}
  `);
  const openDr = new Decimal(String((openRes.rows[0] as { dr?: string })?.dr ?? '0'));
  const openCr = new Decimal(String((openRes.rows[0] as { cr?: string })?.cr ?? '0'));
  const openingBalance = (isDebitNormal ? openDr.minus(openCr) : openCr.minus(openDr)).toDecimalPlaces(4);

  const rowsRes = await db.execute(sql`
    SELECT
      jel.id,
      je.entry_number,
      je.entry_date,
      je.source_module,
      je.reference,
      jel.description,
      jel.debit::text,
      jel.credit::text
    FROM journal_entry_lines jel
    INNER JOIN journal_entries je ON je.id = jel.journal_entry_id
    WHERE jel.business_id = ${businessId}
      AND jel.account_id = ${accountId}
      AND je.entry_date >= ${fromDate}
      AND je.entry_date <= ${toDate}
    ORDER BY je.entry_date ASC, je.entry_number ASC, jel.line_number ASC
  `);

  let running = openingBalance;
  const entries = rowsRes.rows.map((r) => {
    const dr = new Decimal(String(r['debit'] ?? '0'));
    const cr = new Decimal(String(r['credit'] ?? '0'));
    running = isDebitNormal ? running.plus(dr).minus(cr) : running.plus(cr).minus(dr);
    return {
      id: String(r['id']),
      entryNumber: String(r['entry_number']),
      entryDate: String(r['entry_date']),
      sourceModule: String(r['source_module']),
      reference: r['reference'] ? String(r['reference']) : null,
      description: String(r['description']),
      debit: dr.toFixed(4),
      credit: cr.toFixed(4),
      runningBalance: running.toDecimalPlaces(4).toFixed(4),
    };
  });

  return {
    account,
    fromDate,
    toDate,
    openingBalance: openingBalance.toFixed(4),
    closingBalance: running.toDecimalPlaces(4).toFixed(4),
    entries,
  };
}

export async function getCashBookReport(
  businessId: string,
  fromDate: string,
  toDate: string,
  bankAccountId?: string | null,
) {
  let glAccountFilterIds: string[] = [];
  if (bankAccountId) {
    const [acc] = await db
      .select({ glAccountId: bankAccounts.glAccountId })
      .from(bankAccounts)
      .where(and(eq(bankAccounts.id, bankAccountId), eq(bankAccounts.businessId, businessId)))
      .limit(1);
    if (!acc) throw new FinanceError('Bank/cash account not found.', 404);
    glAccountFilterIds = [acc.glAccountId];
  } else {
    const accs = await db
      .select({ id: chartOfAccounts.id })
      .from(chartOfAccounts)
      .where(and(eq(chartOfAccounts.businessId, businessId), inArray(chartOfAccounts.subType, ['CASH', 'BANK'])));
    glAccountFilterIds = accs.map((a) => a.id);
  }

  if (glAccountFilterIds.length === 0) {
    return { fromDate, toDate, openingBalance: '0.0000', closingBalance: '0.0000', entries: [] };
  }

  const idListSql = sql.join(glAccountFilterIds.map((id) => sql`${id}::uuid`), sql`, `);

  const openRes = await db.execute(sql`
    SELECT COALESCE(SUM(jel.debit - jel.credit), 0)::text AS bal
    FROM journal_entry_lines jel
    INNER JOIN journal_entries je ON je.id = jel.journal_entry_id
    WHERE jel.business_id = ${businessId}
      AND jel.account_id IN (${idListSql})
      AND je.entry_date < ${fromDate}
  `);
  const openingBalance = new Decimal(String((openRes.rows[0] as { bal?: string })?.bal ?? '0')).toDecimalPlaces(4);

  const txRes = await db.execute(sql`
    SELECT
      jel.id,
      je.entry_number,
      je.entry_date,
      je.source_module,
      je.reference,
      coa.code AS account_code,
      coa.name AS account_name,
      jel.description,
      jel.debit::text,
      jel.credit::text
    FROM journal_entry_lines jel
    INNER JOIN journal_entries je ON je.id = jel.journal_entry_id
    INNER JOIN chart_of_accounts coa ON coa.id = jel.account_id
    WHERE jel.business_id = ${businessId}
      AND jel.account_id IN (${idListSql})
      AND je.entry_date >= ${fromDate}
      AND je.entry_date <= ${toDate}
    ORDER BY je.entry_date ASC, je.entry_number ASC, jel.line_number ASC
  `);

  let running = openingBalance;
  const entries = txRes.rows.map((r) => {
    const dr = new Decimal(String(r['debit'] ?? '0'));
    const cr = new Decimal(String(r['credit'] ?? '0'));
    running = running.plus(dr).minus(cr);
    return {
      id: String(r['id']),
      entryNumber: String(r['entry_number']),
      entryDate: String(r['entry_date']),
      sourceModule: String(r['source_module']),
      reference: r['reference'] ? String(r['reference']) : null,
      accountCode: String(r['account_code']),
      accountName: String(r['account_name']),
      description: String(r['description']),
      moneyIn: dr.toFixed(4),
      moneyOut: cr.toFixed(4),
      runningBalance: running.toDecimalPlaces(4).toFixed(4),
    };
  });

  return {
    fromDate,
    toDate,
    openingBalance: openingBalance.toFixed(4),
    closingBalance: running.toDecimalPlaces(4).toFixed(4),
    entries,
  };
}

// =============================================================================
// 6. TAX / VAT RECONCILIATION & STATUTORY FILINGS (TANZANIA 18% VAT)
// =============================================================================
export async function getVatReconciliationReport(businessId: string, fromDate: string, toDate: string) {
  const salesRes = await db.execute(sql`
    SELECT
      COALESCE(SUM(subtotal), 0)::text AS taxable_sales,
      COALESCE(SUM(tax_amount), 0)::text AS output_tax
    FROM sales_invoices
    WHERE business_id = ${businessId}
      AND status <> 'VOIDED'
      AND invoice_date >= ${fromDate}
      AND invoice_date <= ${toDate}
  `);
  const salesRetRes = await db.execute(sql`
    SELECT
      COALESCE(SUM(subtotal), 0)::text AS taxable_returns,
      COALESCE(SUM(tax_amount), 0)::text AS tax_returns
    FROM sales_returns
    WHERE business_id = ${businessId}
      AND status = 'POSTED'
      AND return_date >= ${fromDate}
      AND return_date <= ${toDate}
  `);
  const otherIncRes = await db.execute(sql`
    SELECT
      COALESCE(SUM(subtotal), 0)::text AS taxable_inc,
      COALESCE(SUM(tax_amount), 0)::text AS tax_inc
    FROM other_incomes
    WHERE business_id = ${businessId}
      AND status = 'POSTED'
      AND income_date >= ${fromDate}
      AND income_date <= ${toDate}
  `);
  const purchRes = await db.execute(sql`
    SELECT
      COALESCE(SUM(subtotal), 0)::text AS taxable_purch,
      COALESCE(SUM(tax_amount), 0)::text AS input_tax
    FROM supplier_invoices
    WHERE business_id = ${businessId}
      AND invoice_date >= ${fromDate}
      AND invoice_date <= ${toDate}
  `);
  const purchRetRes = await db.execute(sql`
    SELECT
      COALESCE(SUM(subtotal), 0)::text AS taxable_ret,
      COALESCE(SUM(tax_amount), 0)::text AS tax_ret
    FROM purchase_returns
    WHERE business_id = ${businessId}
      AND status = 'POSTED'
      AND return_date >= ${fromDate}
      AND return_date <= ${toDate}
  `);
  const expRes = await db.execute(sql`
    SELECT
      COALESCE(SUM(subtotal), 0)::text AS taxable_exp,
      COALESCE(SUM(tax_amount), 0)::text AS tax_exp
    FROM expenses
    WHERE business_id = ${businessId}
      AND status = 'PAID'
      AND expense_date >= ${fromDate}
      AND expense_date <= ${toDate}
  `);

  const glRes = await db.execute(sql`
    SELECT
      coa.code,
      COALESCE(SUM(CASE WHEN je.entry_date >= ${fromDate} AND je.entry_date <= ${toDate} THEN jel.debit ELSE 0 END), 0)::text AS period_dr,
      COALESCE(SUM(CASE WHEN je.entry_date >= ${fromDate} AND je.entry_date <= ${toDate} THEN jel.credit ELSE 0 END), 0)::text AS period_cr,
      COALESCE(SUM(CASE WHEN je.entry_date <= ${toDate} THEN jel.debit ELSE 0 END), 0)::text AS cum_dr,
      COALESCE(SUM(CASE WHEN je.entry_date <= ${toDate} THEN jel.credit ELSE 0 END), 0)::text AS cum_cr
    FROM chart_of_accounts coa
    LEFT JOIN journal_entry_lines jel ON jel.account_id = coa.id AND jel.business_id = ${businessId}
    LEFT JOIN journal_entries je ON je.id = jel.journal_entry_id
    WHERE coa.business_id = ${businessId}
      AND coa.code IN ('1300', '2100')
    GROUP BY coa.code
  `);

  const getRow = (res: { rows: Array<Record<string, unknown>> }) => res.rows[0] ?? {};
  const sr = getRow(salesRes);
  const srr = getRow(salesRetRes);
  const oir = getRow(otherIncRes);
  const pr = getRow(purchRes);
  const prr = getRow(purchRetRes);
  const er = getRow(expRes);

  const taxableSales = new Decimal(String(sr['taxable_sales'] ?? '0'))
    .minus(String(srr['taxable_returns'] ?? '0'))
    .plus(String(oir['taxable_inc'] ?? '0'))
    .toDecimalPlaces(4);
  const outputTax = new Decimal(String(sr['output_tax'] ?? '0'))
    .minus(String(srr['tax_returns'] ?? '0'))
    .plus(String(oir['tax_inc'] ?? '0'))
    .toDecimalPlaces(4);

  const taxablePurchases = new Decimal(String(pr['taxable_purch'] ?? '0'))
    .minus(String(prr['taxable_ret'] ?? '0'))
    .plus(String(er['taxable_exp'] ?? '0'))
    .toDecimalPlaces(4);
  const inputTax = new Decimal(String(pr['input_tax'] ?? '0'))
    .minus(String(prr['tax_ret'] ?? '0'))
    .plus(String(er['tax_exp'] ?? '0'))
    .toDecimalPlaces(4);

  const netTaxPayable = outputTax.minus(inputTax).toDecimalPlaces(4);

  const glMap = new Map(glRes.rows.map((r) => [String(r['code']), r]));
  const gl1300 = glMap.get('1300') ?? {};
  const gl2100 = glMap.get('2100') ?? {};
  const glInputPeriod = new Decimal(String(gl1300['period_dr'] ?? '0')).minus(String(gl1300['period_cr'] ?? '0')).toDecimalPlaces(4);
  const glOutputPeriod = new Decimal(String(gl2100['period_cr'] ?? '0')).minus(String(gl2100['period_dr'] ?? '0')).toDecimalPlaces(4);
  const glInputBalance = new Decimal(String(gl1300['cum_dr'] ?? '0')).minus(String(gl1300['cum_cr'] ?? '0')).toDecimalPlaces(4);
  const glOutputBalance = new Decimal(String(gl2100['cum_cr'] ?? '0')).minus(String(gl2100['cum_dr'] ?? '0')).toDecimalPlaces(4);

  return {
    fromDate,
    toDate,
    subledger: {
      salesTaxable: String(sr['taxable_sales'] ?? '0.0000'),
      salesOutputVat: String(sr['output_tax'] ?? '0.0000'),
      salesReturnsTaxable: String(srr['taxable_returns'] ?? '0.0000'),
      salesReturnsVat: String(srr['tax_returns'] ?? '0.0000'),
      otherIncomeTaxable: String(oir['taxable_inc'] ?? '0.0000'),
      otherIncomeVat: String(oir['tax_inc'] ?? '0.0000'),
      purchasesTaxable: String(pr['taxable_purch'] ?? '0.0000'),
      purchasesInputVat: String(pr['input_tax'] ?? '0.0000'),
      purchaseReturnsTaxable: String(prr['taxable_ret'] ?? '0.0000'),
      purchaseReturnsVat: String(prr['tax_ret'] ?? '0.0000'),
      expensesTaxable: String(er['taxable_exp'] ?? '0.0000'),
      expensesInputVat: String(er['tax_exp'] ?? '0.0000'),
      taxableSales: taxableSales.toFixed(4),
      outputTax: outputTax.toFixed(4),
      taxablePurchases: taxablePurchases.toFixed(4),
      inputTax: inputTax.toFixed(4),
      netTaxPayable: netTaxPayable.toFixed(4),
    },
    ledger: {
      outputVatPeriod: glOutputPeriod.toFixed(4),
      inputVatPeriod: glInputPeriod.toFixed(4),
      netVatPeriod: glOutputPeriod.minus(glInputPeriod).toFixed(4),
      outputVatBalance: glOutputBalance.toFixed(4),
      inputVatBalance: glInputBalance.toFixed(4),
      netVatBalance: glOutputBalance.minus(glInputBalance).toFixed(4),
      outputVariance: outputTax.minus(glOutputPeriod).toFixed(4),
      inputVariance: inputTax.minus(glInputPeriod).toFixed(4),
    },
  };
}

export async function createTaxFiling(params: {
  businessId: string;
  taxType: 'VAT' | 'WITHHOLDING' | 'SDL';
  periodStart: string;
  periodEnd: string;
  notes?: string | null;
  actorUserId: string;
  actorEmail: string;
}) {
  const report = await getVatReconciliationReport(params.businessId, params.periodStart, params.periodEnd);

  return db.transaction(async (tx) => {
    const filingNumber = await nextDocumentNumber(tx, params.businessId, 'TAX_FILING', 'TAX-', 'Tax Return Filing');
    const [created] = await tx
      .insert(taxFilings)
      .values({
        businessId: params.businessId,
        filingNumber,
        taxType: params.taxType,
        periodStart: params.periodStart,
        periodEnd: params.periodEnd,
        taxableSales: report.subledger.taxableSales,
        outputTax: report.subledger.outputTax,
        taxablePurchases: report.subledger.taxablePurchases,
        inputTax: report.subledger.inputTax,
        netTaxPayable: report.subledger.netTaxPayable,
        status: 'DRAFT',
        notes: params.notes ?? null,
        filedBy: params.actorUserId,
      })
      .returning();

    await writeAuditLog(
      {
        businessId: params.businessId,
        userId: params.actorUserId,
        userEmail: params.actorEmail,
        module: 'finance',
        entityType: 'tax_filing',
        entityId: created.id,
        action: 'CREATE',
        summary: `Prepared ${params.taxType} return ${filingNumber} (${params.periodStart} to ${params.periodEnd})`,
        afterData: { filingNumber, netTaxPayable: created.netTaxPayable },
      },
      tx,
    );

    return created;
  });
}

export async function markTaxFilingFiled(params: {
  businessId: string;
  filingId: string;
  paymentReference?: string | null;
  actorUserId: string;
  actorEmail: string;
}) {
  return db.transaction(async (tx) => {
    const [filing] = await tx
      .select()
      .from(taxFilings)
      .where(and(eq(taxFilings.id, params.filingId), eq(taxFilings.businessId, params.businessId)))
      .limit(1);
    if (!filing) throw new FinanceError('Tax filing not found.', 404);
    if (filing.status !== 'DRAFT') {
      throw new FinanceError(`Tax filing ${filing.filingNumber} is already ${filing.status}.`, 409);
    }

    const [updated] = await tx
      .update(taxFilings)
      .set({
        status: 'FILED',
        paymentReference: params.paymentReference ?? filing.paymentReference,
        filedBy: params.actorUserId,
        filedAt: new Date(),
      })
      .where(eq(taxFilings.id, filing.id))
      .returning();

    await writeAuditLog(
      {
        businessId: params.businessId,
        userId: params.actorUserId,
        userEmail: params.actorEmail,
        module: 'finance',
        entityType: 'tax_filing',
        entityId: filing.id,
        action: 'APPROVE',
        summary: `Marked ${filing.taxType} return ${filing.filingNumber} as FILED`,
        afterData: { status: 'FILED', paymentReference: updated.paymentReference },
      },
      tx,
    );

    return updated;
  });
}

export async function settleTaxFiling(params: {
  businessId: string;
  filingId: string;
  paymentAccountId: string;
  paymentDate: string;
  paymentReference: string;
  actorUserId: string;
  actorEmail: string;
}) {
  return db.transaction(async (tx) => {
    await ensurePhase5DefaultsTx(tx, params.businessId);
    const [filing] = await tx
      .select()
      .from(taxFilings)
      .where(and(eq(taxFilings.id, params.filingId), eq(taxFilings.businessId, params.businessId)))
      .limit(1);
    if (!filing) throw new FinanceError('Tax filing not found.', 404);
    if (filing.status === 'PAID') throw new FinanceError('This tax filing has already been settled.', 409);

    const outputVatAcc = await getAccountByCode(tx, params.businessId, '2100');
    const inputVatAcc = await getAccountByCode(tx, params.businessId, '1300');
    const outputAmt = new Decimal(filing.outputTax);
    const inputAmt = new Decimal(filing.inputTax);
    const netPayable = outputAmt.minus(inputAmt).toDecimalPlaces(4);

    if (outputAmt.eq(0) && inputAmt.eq(0)) {
      throw new FinanceError('Nothing to settle: both Output VAT and Input VAT are zero.', 409);
    }

    const lines: Array<{ accountId: string; description: string; debit: Decimal | number; credit: Decimal | number }> = [];
    if (outputAmt.gt(0)) {
      lines.push({
        accountId: outputVatAcc.id,
        description: `Clear Output VAT for ${filing.filingNumber}`,
        debit: outputAmt,
        credit: 0,
      });
    }
    if (inputAmt.gt(0)) {
      lines.push({
        accountId: inputVatAcc.id,
        description: `Claim Input VAT for ${filing.filingNumber}`,
        debit: 0,
        credit: inputAmt,
      });
    }
    if (netPayable.gt(0)) {
      lines.push({
        accountId: params.paymentAccountId,
        description: `Remit net VAT (${filing.filingNumber}) Ref: ${params.paymentReference}`,
        debit: 0,
        credit: netPayable,
      });
    } else if (netPayable.lt(0)) {
      lines.push({
        accountId: inputVatAcc.id,
        description: `Carry-forward VAT credit for ${filing.filingNumber}`,
        debit: netPayable.abs(),
        credit: 0,
      });
    }

    const je = await postJournalEntry(tx, {
      businessId: params.businessId,
      entryDate: params.paymentDate,
      sourceModule: 'TAX',
      sourceType: 'VAT_SETTLEMENT',
      sourceId: filing.id,
      reference: params.paymentReference,
      description: `VAT return settlement ${filing.filingNumber} (${filing.periodStart} to ${filing.periodEnd})`,
      idempotencyKey: `tax-settle-${filing.id}`,
      actorUserId: params.actorUserId,
      actorEmail: params.actorEmail,
      lines,
    });

    const [updated] = await tx
      .update(taxFilings)
      .set({
        status: 'PAID',
        paymentReference: params.paymentReference,
        journalEntryId: je.id,
        filedBy: filing.filedBy ?? params.actorUserId,
        filedAt: filing.filedAt ?? new Date(),
      })
      .where(eq(taxFilings.id, filing.id))
      .returning();

    await writeAuditLog(
      {
        businessId: params.businessId,
        userId: params.actorUserId,
        userEmail: params.actorEmail,
        module: 'finance',
        entityType: 'tax_filing',
        entityId: filing.id,
        action: 'PAY',
        summary: `Settled tax return ${filing.filingNumber} (net VAT ${netPayable.toFixed(2)})`,
        afterData: { status: 'PAID', journalEntryId: je.id, netTaxPayable: netPayable.toFixed(4) },
      },
      tx,
    );

    return { filing: updated, journalEntry: je };
  });
}

// =============================================================================
// 7. CONTROLLED OPENING BALANCE BATCHES & YEAR-END CLOSING
// =============================================================================
export async function postOpeningBalanceBatch(params: {
  businessId: string;
  asOfDate: string;
  description: string;
  autoBalanceEquity: boolean;
  lines: Array<{ accountId: string; debit: string | number; credit: string | number; description?: string | null }>;
  actorUserId: string;
  actorEmail: string;
}) {
  if (params.lines.length === 0) {
    throw new FinanceError('Add at least one opening balance line.');
  }

  return db.transaction(async (tx) => {
    await ensurePhase5DefaultsTx(tx, params.businessId);

    let totalDr = new Decimal(0);
    let totalCr = new Decimal(0);
    const prepared = params.lines.map((l) => {
      const dr = new Decimal(l.debit || 0).toDecimalPlaces(4);
      const cr = new Decimal(l.credit || 0).toDecimalPlaces(4);
      if (dr.lt(0) || cr.lt(0)) throw new FinanceError('Opening balances cannot be negative.');
      if (dr.gt(0) && cr.gt(0)) throw new FinanceError('Each line must be either a debit or a credit.');
      if (dr.eq(0) && cr.eq(0)) throw new FinanceError('Each opening balance line must have a non-zero amount.');
      totalDr = totalDr.plus(dr);
      totalCr = totalCr.plus(cr);
      return {
        accountId: l.accountId,
        description: l.description?.trim() || params.description,
        debit: dr,
        credit: cr,
      };
    });

    const diff = totalDr.minus(totalCr).toDecimalPlaces(4);
    if (!diff.eq(0)) {
      if (!params.autoBalanceEquity) {
        throw new FinanceError(
          `Opening balances are out of balance by ${diff.abs().toFixed(2)}. Enable auto-balance to Opening Balance Equity (3100) or adjust lines.`,
        );
      }
      const equityAcc = await getAccountByCode(tx, params.businessId, '3100');
      if (diff.gt(0)) {
        prepared.push({
          accountId: equityAcc.id,
          description: 'Auto-balance to Opening Balance Equity',
          debit: new Decimal(0),
          credit: diff,
        });
        totalCr = totalCr.plus(diff);
      } else {
        const absDiff = diff.abs();
        prepared.push({
          accountId: equityAcc.id,
          description: 'Auto-balance to Opening Balance Equity',
          debit: absDiff,
          credit: new Decimal(0),
        });
        totalDr = totalDr.plus(absDiff);
      }
    }

    const batchNumber = await nextDocumentNumber(tx, params.businessId, 'OPENING_BAL', 'OB-', 'Opening Balance Batch');
    const je = await postJournalEntry(tx, {
      businessId: params.businessId,
      entryDate: params.asOfDate,
      sourceModule: 'ACCOUNTING',
      sourceType: 'OPENING_BALANCE',
      reference: batchNumber,
      description: `Opening Balances (${batchNumber}): ${params.description}`,
      actorUserId: params.actorUserId,
      actorEmail: params.actorEmail,
      lines: prepared,
    });

    const [batch] = await tx
      .insert(openingBalanceBatches)
      .values({
        businessId: params.businessId,
        batchNumber,
        asOfDate: params.asOfDate,
        description: params.description,
        totalDebit: totalDr.toFixed(4),
        totalCredit: totalCr.toFixed(4),
        status: 'POSTED',
        journalEntryId: je.id,
        postedBy: params.actorUserId,
      })
      .returning();

    await writeAuditLog(
      {
        businessId: params.businessId,
        userId: params.actorUserId,
        userEmail: params.actorEmail,
        module: 'finance',
        entityType: 'opening_balance_batch',
        entityId: batch.id,
        action: 'CREATE',
        summary: `Posted opening balance batch ${batchNumber} (${totalDr.toFixed(2)})`,
        afterData: { batchNumber, totalDebit: totalDr.toFixed(4), journalEntryId: je.id },
      },
      tx,
    );

    return { batch, journalEntry: je };
  });
}

export async function closeFiscalYear(params: {
  businessId: string;
  fiscalYearId: string;
  actorUserId: string;
  actorEmail: string;
}) {
  return db.transaction(async (tx) => {
    await ensurePhase5DefaultsTx(tx, params.businessId);
    const [fy] = await tx
      .select()
      .from(fiscalYears)
      .where(and(eq(fiscalYears.id, params.fiscalYearId), eq(fiscalYears.businessId, params.businessId)))
      .limit(1);
    if (!fy) throw new FinanceError('Fiscal year not found.', 404);
    if (fy.status !== 'OPEN') {
      throw new FinanceError(`Fiscal year ${fy.name} is already ${fy.status}.`, 409);
    }

    const res = await tx.execute(sql`
      SELECT
        coa.id,
        coa.code,
        coa.name,
        coa.account_type,
        COALESCE(SUM(jel.debit), 0)::text AS dr,
        COALESCE(SUM(jel.credit), 0)::text AS cr
      FROM chart_of_accounts coa
      INNER JOIN journal_entry_lines jel ON jel.account_id = coa.id AND jel.business_id = ${params.businessId}
      INNER JOIN journal_entries je ON je.id = jel.journal_entry_id
      WHERE coa.business_id = ${params.businessId}
        AND coa.account_type IN ('REVENUE', 'COGS', 'EXPENSE')
        AND je.entry_date >= ${fy.startDate}
        AND je.entry_date <= ${fy.endDate}
        AND COALESCE(je.source_type, '') <> 'YEAR_END_CLOSE'
      GROUP BY coa.id, coa.code, coa.name, coa.account_type
    `);

    const closingLines: Array<{ accountId: string; description: string; debit: Decimal | number; credit: Decimal | number }> = [];
    let netIncome = new Decimal(0);

    for (const r of res.rows) {
      const dr = new Decimal(String(r['dr'] ?? '0'));
      const cr = new Decimal(String(r['cr'] ?? '0'));
      const diff = cr.minus(dr).toDecimalPlaces(4); // positive = net credit balance
      if (diff.eq(0)) continue;
      netIncome = netIncome.plus(diff);
      if (diff.gt(0)) {
        // Close credit balance with a debit
        closingLines.push({
          accountId: String(r['id']),
          description: `Year-end close ${fy.name}: ${String(r['code'])} ${String(r['name'])}`,
          debit: diff,
          credit: 0,
        });
      } else {
        // Close debit balance with a credit
        closingLines.push({
          accountId: String(r['id']),
          description: `Year-end close ${fy.name}: ${String(r['code'])} ${String(r['name'])}`,
          debit: 0,
          credit: diff.abs(),
        });
      }
    }

    let closingJournal = null;
    if (closingLines.length > 0 && !netIncome.eq(0)) {
      const retainedAcc = await getAccountByCode(tx, params.businessId, '3200');
      if (netIncome.gt(0)) {
        closingLines.push({
          accountId: retainedAcc.id,
          description: `Transfer net profit (${fy.name}) to Retained Earnings`,
          debit: 0,
          credit: netIncome,
        });
      } else {
        closingLines.push({
          accountId: retainedAcc.id,
          description: `Transfer net loss (${fy.name}) to Retained Earnings`,
          debit: netIncome.abs(),
          credit: 0,
        });
      }

      closingJournal = await postJournalEntry(tx, {
        businessId: params.businessId,
        entryDate: fy.endDate,
        sourceModule: 'ACCOUNTING',
        sourceType: 'YEAR_END_CLOSE',
        sourceId: fy.id,
        reference: fy.name,
        description: `Year-end closing entry for ${fy.name}`,
        idempotencyKey: `fy-close-${fy.id}`,
        actorUserId: params.actorUserId,
        actorEmail: params.actorEmail,
        lines: closingLines,
      });
    }

    // Close all open periods inside the fiscal year
    await tx
      .update(accountingPeriods)
      .set({ status: 'CLOSED', closedAt: new Date(), closedBy: params.actorUserId })
      .where(and(eq(accountingPeriods.businessId, params.businessId), eq(accountingPeriods.fiscalYearId, fy.id)));

    const [updatedFy] = await tx
      .update(fiscalYears)
      .set({ status: 'CLOSED', closedAt: new Date(), closedBy: params.actorUserId })
      .where(eq(fiscalYears.id, fy.id))
      .returning();

    await writeAuditLog(
      {
        businessId: params.businessId,
        userId: params.actorUserId,
        userEmail: params.actorEmail,
        module: 'finance',
        entityType: 'fiscal_year',
        entityId: fy.id,
        action: 'PERIOD_CLOSE',
        summary: `Closed fiscal year ${fy.name} (net earnings transferred: ${netIncome.toFixed(2)})`,
        afterData: {
          status: 'CLOSED',
          netIncomeTransferred: netIncome.toFixed(4),
          closingJournalId: closingJournal?.id ?? null,
        },
      },
      tx,
    );

    return { fiscalYear: updatedFy, closingJournal, netIncomeTransferred: netIncome.toFixed(4) };
  });
}

// Re-export AccountingError and Drizzle helpers used by route layer
export { AccountingError, asc, desc, lte, journalEntries };
