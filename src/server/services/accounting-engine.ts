import Decimal from 'decimal.js';
import { and, eq, gte, inArray, lte } from 'drizzle-orm';
import {
  accountingPeriods,
  accountPostingRules,
  chartOfAccounts,
  journalEntries,
  journalEntryLines,
} from '../../db/schema.ts';
import { nextDocumentNumber, type DbTx } from './sequence.ts';
import { writeAuditLog } from '../audit.ts';

Decimal.set({ precision: 28, rounding: Decimal.ROUND_HALF_UP });

export class AccountingError extends Error {
  status: number;
  constructor(message: string, status = 400) {
    super(message);
    this.status = status;
  }
}

export const DEFAULT_ACCOUNTS: Array<{
  code: string;
  name: string;
  accountType: 'ASSET' | 'LIABILITY' | 'EQUITY' | 'REVENUE' | 'COGS' | 'EXPENSE';
  subType: string;
  normalBalance: 'DEBIT' | 'CREDIT';
  isControlAccount?: boolean;
}> = [
  { code: '1000', name: 'Cash on Hand', accountType: 'ASSET', subType: 'CASH', normalBalance: 'DEBIT' },
  { code: '1010', name: 'Main Bank Account (TZS)', accountType: 'ASSET', subType: 'BANK', normalBalance: 'DEBIT' },
  { code: '1020', name: 'Mobile Money Clearing (M-Pesa / Tigo / Airtel)', accountType: 'ASSET', subType: 'CASH', normalBalance: 'DEBIT' },
  { code: '1100', name: 'Accounts Receivable', accountType: 'ASSET', subType: 'AR', normalBalance: 'DEBIT', isControlAccount: true },
  { code: '1200', name: 'Merchandise Inventory', accountType: 'ASSET', subType: 'INVENTORY', normalBalance: 'DEBIT', isControlAccount: true },
  { code: '1210', name: 'Goods Received Not Invoiced (GRNI)', accountType: 'LIABILITY', subType: 'GRNI', normalBalance: 'CREDIT', isControlAccount: true },
  { code: '1300', name: 'Input VAT Receivable (18%)', accountType: 'ASSET', subType: 'TAX_RECEIVABLE', normalBalance: 'DEBIT' },
  { code: '2000', name: 'Accounts Payable', accountType: 'LIABILITY', subType: 'AP', normalBalance: 'CREDIT', isControlAccount: true },
  { code: '2100', name: 'Output VAT Payable (18%)', accountType: 'LIABILITY', subType: 'TAX_PAYABLE', normalBalance: 'CREDIT' },
  { code: '2200', name: 'Salaries & Statutory Payables', accountType: 'LIABILITY', subType: 'PAYROLL_PAYABLE', normalBalance: 'CREDIT' },
  { code: '3000', name: 'Share Capital', accountType: 'EQUITY', subType: 'EQUITY_CAPITAL', normalBalance: 'CREDIT' },
  { code: '3100', name: 'Opening Balance Equity', accountType: 'EQUITY', subType: 'EQUITY_OPENING', normalBalance: 'CREDIT' },
  { code: '3200', name: 'Retained Earnings', accountType: 'EQUITY', subType: 'RETAINED_EARNINGS', normalBalance: 'CREDIT' },
  { code: '4000', name: 'Sales Revenue', accountType: 'REVENUE', subType: 'SALES', normalBalance: 'CREDIT' },
  { code: '4100', name: 'Sales Returns & Allowances', accountType: 'REVENUE', subType: 'SALES_RETURNS', normalBalance: 'DEBIT' },
  { code: '4200', name: 'Inventory Adjustment Gain', accountType: 'REVENUE', subType: 'INVENTORY_GAIN', normalBalance: 'CREDIT' },
  { code: '5000', name: 'Cost of Goods Sold', accountType: 'COGS', subType: 'COST_OF_SALES', normalBalance: 'DEBIT' },
  { code: '5100', name: 'Inventory Shrinkage / Loss', accountType: 'COGS', subType: 'INVENTORY_LOSS', normalBalance: 'DEBIT' },
  { code: '6000', name: 'Operating Expenses', accountType: 'EXPENSE', subType: 'OPERATING_EXPENSE', normalBalance: 'DEBIT' },
  { code: '6100', name: 'Salaries & Wages Expense', accountType: 'EXPENSE', subType: 'PAYROLL_EXPENSE', normalBalance: 'DEBIT' },
  { code: '6200', name: 'Depreciation Expense', accountType: 'EXPENSE', subType: 'DEPRECIATION', normalBalance: 'DEBIT' },
];

const DEFAULT_POSTING_RULES: Array<{
  eventKey: string;
  label: string;
  debitCode: string;
  creditCode: string;
  description: string;
}> = [
  { eventKey: 'OPENING_STOCK', label: 'Opening Stock Capitalization', debitCode: '1200', creditCode: '3100', description: 'Dr Inventory / Cr Opening Balance Equity' },
  { eventKey: 'GOODS_RECEIPT', label: 'Goods Receipt (GRN / Purchase)', debitCode: '1200', creditCode: '1210', description: 'Dr Inventory / Cr GRNI Clearing' },
  { eventKey: 'STOCK_GAIN', label: 'Inventory Count / Adjustment Gain', debitCode: '1200', creditCode: '4200', description: 'Dr Inventory / Cr Inventory Adjustment Gain' },
  { eventKey: 'STOCK_LOSS', label: 'Inventory Loss / Damaged / Expired', debitCode: '5100', creditCode: '1200', description: 'Dr Inventory Shrinkage / Cr Inventory' },
  { eventKey: 'CASH_SALE', label: 'Cash / POS Sale Revenue', debitCode: '1000', creditCode: '4000', description: 'Dr Cash / Cr Sales Revenue' },
  { eventKey: 'CREDIT_SALE', label: 'Credit Sale Revenue', debitCode: '1100', creditCode: '4000', description: 'Dr Accounts Receivable / Cr Sales Revenue' },
  { eventKey: 'COGS', label: 'Cost of Goods Sold Recognition', debitCode: '5000', creditCode: '1200', description: 'Dr Cost of Sales / Cr Inventory' },
  { eventKey: 'PURCHASE_CREDIT', label: 'Supplier Invoice (Credit Purchase)', debitCode: '1210', creditCode: '2000', description: 'Dr GRNI / Cr Accounts Payable' },
  { eventKey: 'SUPPLIER_PAYMENT', label: 'Supplier Payment', debitCode: '2000', creditCode: '1010', description: 'Dr Accounts Payable / Cr Bank' },
  { eventKey: 'CUSTOMER_PAYMENT', label: 'Customer Payment', debitCode: '1010', creditCode: '1100', description: 'Dr Bank / Cr Accounts Receivable' },
];

export async function ensureBusinessAccountingDefaults(tx: DbTx, businessId: string): Promise<void> {
  // 1. Seed Chart of Accounts idempotently
  for (const acc of DEFAULT_ACCOUNTS) {
    await tx
      .insert(chartOfAccounts)
      .values({
        businessId,
        code: acc.code,
        name: acc.name,
        accountType: acc.accountType,
        subType: acc.subType,
        normalBalance: acc.normalBalance,
        isControlAccount: Boolean(acc.isControlAccount),
        isSystemAccount: true,
        isActive: true,
      })
      .onConflictDoNothing();
  }

  const coaRows = await tx
    .select({ id: chartOfAccounts.id, code: chartOfAccounts.code })
    .from(chartOfAccounts)
    .where(eq(chartOfAccounts.businessId, businessId));
  const codeMap = new Map(coaRows.map((a) => [a.code, a.id]));

  // 2. Seed Posting Rules idempotently
  for (const rule of DEFAULT_POSTING_RULES) {
    const debitAccountId = codeMap.get(rule.debitCode);
    const creditAccountId = codeMap.get(rule.creditCode);
    if (!debitAccountId || !creditAccountId) continue;
    await tx
      .insert(accountPostingRules)
      .values({
        businessId,
        eventKey: rule.eventKey,
        label: rule.label,
        debitAccountId,
        creditAccountId,
        description: rule.description,
      })
      .onConflictDoNothing();
  }
}

export interface JournalLineInput {
  accountId: string;
  description: string;
  debit: string | number | Decimal;
  credit: string | number | Decimal;
  branchId?: string | null;
  contactId?: string | null;
}

export async function getPostingRule(tx: DbTx, businessId: string, eventKey: string) {
  const [rule] = await tx
    .select()
    .from(accountPostingRules)
    .where(and(eq(accountPostingRules.businessId, businessId), eq(accountPostingRules.eventKey, eventKey)))
    .limit(1);
  if (!rule) {
    throw new AccountingError(`Accounting posting rule "${eventKey}" is not configured for this business.`, 409);
  }
  return rule;
}

export async function postJournalEntry(
  tx: DbTx,
  params: {
    businessId: string;
    branchId?: string | null;
    entryDate: string; // YYYY-MM-DD
    sourceModule: string;
    sourceType?: string | null;
    sourceId?: string | null;
    reference?: string | null;
    description: string;
    lines: JournalLineInput[];
    reversalOfId?: string | null;
    idempotencyKey?: string | null;
    actorUserId: string;
    actorEmail: string;
  },
) {
  if (params.lines.length < 2) {
    throw new AccountingError('A journal entry requires at least two lines (debit and credit).');
  }

  // Idempotency guard
  if (params.idempotencyKey) {
    const [existing] = await tx
      .select()
      .from(journalEntries)
      .where(
        and(
          eq(journalEntries.businessId, params.businessId),
          eq(journalEntries.idempotencyKey, params.idempotencyKey),
        ),
      )
      .limit(1);
    if (existing) return existing;
  }

  // Verify accounting period is OPEN for entryDate
  const [period] = await tx
    .select()
    .from(accountingPeriods)
    .where(
      and(
        eq(accountingPeriods.businessId, params.businessId),
        lte(accountingPeriods.startDate, params.entryDate),
        gte(accountingPeriods.endDate, params.entryDate),
      ),
    )
    .limit(1);

  if (period && period.status !== 'OPEN') {
    throw new AccountingError(
      `Cannot post to accounting period "${period.name}" because it is ${period.status}.`,
      409,
    );
  }

  // Validate exact decimal balance & positive amounts
  let totalDebit = new Decimal(0);
  let totalCredit = new Decimal(0);
  const normalizedLines = params.lines.map((line, idx) => {
    const d = new Decimal(line.debit || 0).toDecimalPlaces(4);
    const c = new Decimal(line.credit || 0).toDecimalPlaces(4);
    if (d.isNegative() || c.isNegative()) {
      throw new AccountingError(`Line ${idx + 1}: debit and credit amounts cannot be negative.`);
    }
    if (d.gt(0) && c.gt(0)) {
      throw new AccountingError(`Line ${idx + 1}: a single journal line cannot contain both debit and credit.`);
    }
    if (d.eq(0) && c.eq(0)) {
      throw new AccountingError(`Line ${idx + 1}: amount must be greater than zero.`);
    }
    totalDebit = totalDebit.plus(d);
    totalCredit = totalCredit.plus(c);
    return {
      ...line,
      lineNumber: idx + 1,
      debit: d.toFixed(4),
      credit: c.toFixed(4),
    };
  });

  if (totalDebit.eq(0) || !totalDebit.equals(totalCredit)) {
    throw new AccountingError(
      `Unbalanced journal entry: Total Debit (${totalDebit.toFixed(2)}) must equal Total Credit (${totalCredit.toFixed(2)}).`,
    );
  }

  // Verify every account belongs to this business
  const accountIds = [...new Set(normalizedLines.map((l) => l.accountId))];
  const validAccounts = await tx
    .select({ id: chartOfAccounts.id, isActive: chartOfAccounts.isActive })
    .from(chartOfAccounts)
    .where(and(eq(chartOfAccounts.businessId, params.businessId), inArray(chartOfAccounts.id, accountIds)));

  if (validAccounts.length !== accountIds.length) {
    throw new AccountingError('One or more ledger accounts do not belong to this business.', 400);
  }
  if (validAccounts.some((a) => !a.isActive)) {
    throw new AccountingError('Cannot post to an inactive ledger account.', 409);
  }

  const entryNumber = await nextDocumentNumber(tx, params.businessId, 'JOURNAL_ENTRY', 'JE-', 'Journal Entry');

  const [entry] = await tx
    .insert(journalEntries)
    .values({
      businessId: params.businessId,
      branchId: params.branchId ?? null,
      fiscalYearId: period?.fiscalYearId ?? null,
      periodId: period?.id ?? null,
      entryNumber,
      entryDate: params.entryDate,
      sourceModule: params.sourceModule,
      sourceType: params.sourceType ?? null,
      sourceId: params.sourceId ?? null,
      reference: params.reference ?? null,
      description: params.description,
      status: 'POSTED',
      totalDebit: totalDebit.toFixed(4),
      totalCredit: totalCredit.toFixed(4),
      reversalOfId: params.reversalOfId ?? null,
      idempotencyKey: params.idempotencyKey ?? null,
      postedBy: params.actorUserId,
    })
    .returning();

  await tx.insert(journalEntryLines).values(
    normalizedLines.map((l) => ({
      journalEntryId: entry.id,
      businessId: params.businessId,
      accountId: l.accountId,
      branchId: l.branchId ?? params.branchId ?? null,
      contactId: l.contactId ?? null,
      lineNumber: l.lineNumber,
      description: l.description,
      debit: l.debit,
      credit: l.credit,
    })),
  );

  await writeAuditLog(
    {
      businessId: params.businessId,
      branchId: params.branchId ?? null,
      userId: params.actorUserId,
      userEmail: params.actorEmail,
      module: 'accounting',
      entityType: 'journal_entry',
      entityId: entry.id,
      action: params.reversalOfId ? 'REVERSE' : 'CREATE',
      summary: `Posted journal ${entry.entryNumber}: ${params.description} (${totalDebit.toFixed(2)})`,
      afterData: { entryNumber: entry.entryNumber, totalDebit: totalDebit.toFixed(4), sourceModule: params.sourceModule },
    },
    tx,
  );

  return entry;
}

export async function reverseJournalEntry(
  tx: DbTx,
  params: {
    businessId: string;
    journalEntryId: string;
    reason: string;
    actorUserId: string;
    actorEmail: string;
  },
) {
  const [original] = await tx
    .select()
    .from(journalEntries)
    .where(and(eq(journalEntries.id, params.journalEntryId), eq(journalEntries.businessId, params.businessId)))
    .limit(1);

  if (!original) {
    throw new AccountingError('Journal entry not found.', 404);
  }
  if (original.status === 'REVERSED') {
    throw new AccountingError('This journal entry has already been reversed.', 409);
  }

  const lines = await tx
    .select()
    .from(journalEntryLines)
    .where(eq(journalEntryLines.journalEntryId, original.id));

  const reversal = await postJournalEntry(tx, {
    businessId: params.businessId,
    branchId: original.branchId,
    entryDate: new Date().toISOString().slice(0, 10),
    sourceModule: 'ACCOUNTING',
    sourceType: 'JOURNAL_REVERSAL',
    sourceId: original.id,
    reference: original.entryNumber,
    description: `Reversal of ${original.entryNumber}: ${params.reason}`,
    reversalOfId: original.id,
    actorUserId: params.actorUserId,
    actorEmail: params.actorEmail,
    lines: lines.map((l) => ({
      accountId: l.accountId,
      branchId: l.branchId,
      contactId: l.contactId,
      description: `Reversal: ${l.description}`,
      debit: l.credit,
      credit: l.debit,
    })),
  });

  await tx
    .update(journalEntries)
    .set({ status: 'REVERSED' })
    .where(eq(journalEntries.id, original.id));

  return reversal;
}
