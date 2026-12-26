import {
  boolean,
  date,
  index,
  numeric,
  pgTable,
  text,
  timestamp,
  uniqueIndex,
  uuid,
} from 'drizzle-orm/pg-core';
import { branches, businesses, taxCodes, users } from './schema.ts';
import { chartOfAccounts, contacts, journalEntries, journalEntryLines } from './schema-phase2.ts';

// =============================================================================
// MUTAMARK ERP — PHASE 5 SCHEMA:
// Extended Accounting, Finance, Tax Returns, Expense/Income, Cash & Bank
// Management, and Bank Reconciliation.
// All monetary values use NUMERIC(19, 4).
// =============================================================================

// -----------------------------------------------------------------------------
// 1. BANK, CASH & MOBILE MONEY ACCOUNTS
// -----------------------------------------------------------------------------
export const bankAccounts = pgTable(
  'bank_accounts',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    businessId: uuid('business_id')
      .notNull()
      .references(() => businesses.id, { onDelete: 'restrict' }),
    branchId: uuid('branch_id').references(() => branches.id, { onDelete: 'set null' }),
    glAccountId: uuid('gl_account_id')
      .notNull()
      .references(() => chartOfAccounts.id, { onDelete: 'restrict' }),
    accountType: text('account_type').notNull().default('BANK'), // BANK | CASH | MOBILE_MONEY
    code: text('code').notNull(),
    name: text('name').notNull(),
    institutionName: text('institution_name'), // e.g. CRDB, NMB, M-Pesa, Tigo Pesa, Airtel Money
    accountNumber: text('account_number'),
    branchName: text('branch_name'),
    swiftCode: text('swift_code'),
    currency: text('currency').notNull().default('TZS'),
    openingBalance: numeric('opening_balance', { precision: 19, scale: 4 }).notNull().default('0.0000'),
    isActive: boolean('is_active').notNull().default(true),
    notes: text('notes'),
    createdBy: uuid('created_by').references(() => users.id, { onDelete: 'set null' }),
    createdAt: timestamp('created_at', { withTimezone: true }).defaultNow().notNull(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).defaultNow().notNull(),
  },
  (t) => [
    uniqueIndex('uq_bank_acc_biz_code').on(t.businessId, t.code),
    index('idx_bank_acc_biz').on(t.businessId),
  ],
);

// -----------------------------------------------------------------------------
// 2. CASH & BANK TRANSACTIONS / TRANSFERS
// -----------------------------------------------------------------------------
export const cashBankTransactions = pgTable(
  'cash_bank_transactions',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    businessId: uuid('business_id')
      .notNull()
      .references(() => businesses.id, { onDelete: 'restrict' }),
    branchId: uuid('branch_id').references(() => branches.id, { onDelete: 'set null' }),
    txNumber: text('tx_number').notNull(),
    txType: text('tx_type').notNull(), // DEPOSIT | WITHDRAWAL | TRANSFER | BANK_CHARGE | INTEREST
    txDate: date('tx_date').notNull(),
    bankAccountId: uuid('bank_account_id')
      .notNull()
      .references(() => bankAccounts.id, { onDelete: 'restrict' }),
    counterpartyBankAccountId: uuid('counterparty_bank_account_id').references(() => bankAccounts.id, {
      onDelete: 'restrict',
    }),
    offsetGlAccountId: uuid('offset_gl_account_id').references(() => chartOfAccounts.id, {
      onDelete: 'restrict',
    }),
    amount: numeric('amount', { precision: 19, scale: 4 }).notNull(),
    reference: text('reference'),
    description: text('description').notNull(),
    notes: text('notes'),
    status: text('status').notNull().default('POSTED'), // POSTED | REVERSED
    reconciled: boolean('reconciled').notNull().default(false),
    journalEntryId: uuid('journal_entry_id').references(() => journalEntries.id, { onDelete: 'restrict' }),
    createdBy: uuid('created_by').references(() => users.id, { onDelete: 'set null' }),
    postedAt: timestamp('posted_at', { withTimezone: true }).defaultNow().notNull(),
  },
  (t) => [
    uniqueIndex('uq_cbtx_biz_num').on(t.businessId, t.txNumber),
    index('idx_cbtx_biz_date').on(t.businessId, t.txDate),
    index('idx_cbtx_bank').on(t.bankAccountId),
  ],
);

// -----------------------------------------------------------------------------
// 3. BANK RECONCILIATIONS
// -----------------------------------------------------------------------------
export const bankReconciliations = pgTable(
  'bank_reconciliations',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    businessId: uuid('business_id')
      .notNull()
      .references(() => businesses.id, { onDelete: 'restrict' }),
    bankAccountId: uuid('bank_account_id')
      .notNull()
      .references(() => bankAccounts.id, { onDelete: 'restrict' }),
    reconNumber: text('recon_number').notNull(),
    statementDate: date('statement_date').notNull(),
    statementBalance: numeric('statement_balance', { precision: 19, scale: 4 }).notNull(),
    bookBalance: numeric('book_balance', { precision: 19, scale: 4 }).notNull(),
    clearedBalance: numeric('cleared_balance', { precision: 19, scale: 4 }).notNull().default('0.0000'),
    difference: numeric('difference', { precision: 19, scale: 4 }).notNull().default('0.0000'),
    status: text('status').notNull().default('DRAFT'), // DRAFT | RECONCILED
    notes: text('notes'),
    reconciledBy: uuid('reconciled_by').references(() => users.id, { onDelete: 'set null' }),
    reconciledAt: timestamp('reconciled_at', { withTimezone: true }),
    createdBy: uuid('created_by').references(() => users.id, { onDelete: 'set null' }),
    createdAt: timestamp('created_at', { withTimezone: true }).defaultNow().notNull(),
  },
  (t) => [
    uniqueIndex('uq_bank_rec_biz_num').on(t.businessId, t.reconNumber),
    index('idx_bank_rec_acc').on(t.bankAccountId),
  ],
);

export const bankReconciliationLines = pgTable(
  'bank_reconciliation_lines',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    reconciliationId: uuid('reconciliation_id')
      .notNull()
      .references(() => bankReconciliations.id, { onDelete: 'cascade' }),
    businessId: uuid('business_id')
      .notNull()
      .references(() => businesses.id, { onDelete: 'restrict' }),
    journalEntryLineId: uuid('journal_entry_line_id')
      .notNull()
      .references(() => journalEntryLines.id, { onDelete: 'restrict' }),
    amountSigned: numeric('amount_signed', { precision: 19, scale: 4 }).notNull(),
    isCleared: boolean('is_cleared').notNull().default(true),
    clearedAt: timestamp('cleared_at', { withTimezone: true }).defaultNow().notNull(),
  },
  (t) => [
    uniqueIndex('uq_bank_rec_line_je').on(t.reconciliationId, t.journalEntryLineId),
    index('idx_bank_rec_lines_rec').on(t.reconciliationId),
  ],
);

// -----------------------------------------------------------------------------
// 4. EXPENSE & OTHER INCOME CATEGORIES
// -----------------------------------------------------------------------------
export const financeCategories = pgTable(
  'finance_categories',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    businessId: uuid('business_id')
      .notNull()
      .references(() => businesses.id, { onDelete: 'restrict' }),
    categoryType: text('category_type').notNull().default('EXPENSE'), // EXPENSE | INCOME
    code: text('code').notNull(),
    name: text('name').notNull(),
    glAccountId: uuid('gl_account_id')
      .notNull()
      .references(() => chartOfAccounts.id, { onDelete: 'restrict' }),
    defaultTaxCodeId: uuid('default_tax_code_id').references(() => taxCodes.id, { onDelete: 'set null' }),
    description: text('description'),
    isActive: boolean('is_active').notNull().default(true),
    createdAt: timestamp('created_at', { withTimezone: true }).defaultNow().notNull(),
  },
  (t) => [uniqueIndex('uq_fin_cat_biz_code').on(t.businessId, t.code)],
);

// -----------------------------------------------------------------------------
// 5. EXPENSES (REQUESTS, APPROVALS, PAYMENTS & REFUNDS)
// -----------------------------------------------------------------------------
export const expenses = pgTable(
  'expenses',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    businessId: uuid('business_id')
      .notNull()
      .references(() => businesses.id, { onDelete: 'restrict' }),
    branchId: uuid('branch_id').references(() => branches.id, { onDelete: 'set null' }),
    categoryId: uuid('category_id')
      .notNull()
      .references(() => financeCategories.id, { onDelete: 'restrict' }),
    supplierId: uuid('supplier_id').references(() => contacts.id, { onDelete: 'set null' }),
    payeeName: text('payee_name').notNull(),
    expenseNumber: text('expense_number').notNull(),
    expenseDate: date('expense_date').notNull(),
    taxCodeId: uuid('tax_code_id').references(() => taxCodes.id, { onDelete: 'set null' }),
    taxInclusive: boolean('tax_inclusive').notNull().default(false),
    subtotal: numeric('subtotal', { precision: 19, scale: 4 }).notNull(),
    taxAmount: numeric('tax_amount', { precision: 19, scale: 4 }).notNull().default('0.0000'),
    totalAmount: numeric('total_amount', { precision: 19, scale: 4 }).notNull(),
    paymentMethod: text('payment_method').notNull().default('CASH'), // CASH | BANK_TRANSFER | MOBILE_MONEY | CHEQUE | CARD
    paidFromAccountId: uuid('paid_from_account_id').references(() => chartOfAccounts.id, { onDelete: 'restrict' }),
    reference: text('reference'),
    description: text('description').notNull(),
    notes: text('notes'),
    status: text('status').notNull().default('SUBMITTED'), // DRAFT | SUBMITTED | APPROVED | REJECTED | PAID | REFUNDED
    rejectedReason: text('rejected_reason'),
    journalEntryId: uuid('journal_entry_id').references(() => journalEntries.id, { onDelete: 'restrict' }),
    refundJournalEntryId: uuid('refund_journal_entry_id').references(() => journalEntries.id, { onDelete: 'restrict' }),
    requestedBy: uuid('requested_by').references(() => users.id, { onDelete: 'set null' }),
    approvedBy: uuid('approved_by').references(() => users.id, { onDelete: 'set null' }),
    approvedAt: timestamp('approved_at', { withTimezone: true }),
    paidAt: timestamp('paid_at', { withTimezone: true }),
    createdAt: timestamp('created_at', { withTimezone: true }).defaultNow().notNull(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).defaultNow().notNull(),
  },
  (t) => [
    uniqueIndex('uq_exp_biz_num').on(t.businessId, t.expenseNumber),
    index('idx_exp_biz_status').on(t.businessId, t.status),
    index('idx_exp_biz_date').on(t.businessId, t.expenseDate),
  ],
);

// -----------------------------------------------------------------------------
// 6. OTHER INCOME REGISTRATION
// -----------------------------------------------------------------------------
export const otherIncomes = pgTable(
  'other_incomes',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    businessId: uuid('business_id')
      .notNull()
      .references(() => businesses.id, { onDelete: 'restrict' }),
    branchId: uuid('branch_id').references(() => branches.id, { onDelete: 'set null' }),
    categoryId: uuid('category_id')
      .notNull()
      .references(() => financeCategories.id, { onDelete: 'restrict' }),
    customerId: uuid('customer_id').references(() => contacts.id, { onDelete: 'set null' }),
    payerName: text('payer_name').notNull(),
    incomeNumber: text('income_number').notNull(),
    incomeDate: date('income_date').notNull(),
    taxCodeId: uuid('tax_code_id').references(() => taxCodes.id, { onDelete: 'set null' }),
    taxInclusive: boolean('tax_inclusive').notNull().default(false),
    subtotal: numeric('subtotal', { precision: 19, scale: 4 }).notNull(),
    taxAmount: numeric('tax_amount', { precision: 19, scale: 4 }).notNull().default('0.0000'),
    totalAmount: numeric('total_amount', { precision: 19, scale: 4 }).notNull(),
    paymentMethod: text('payment_method').notNull().default('BANK_TRANSFER'),
    depositAccountId: uuid('deposit_account_id')
      .notNull()
      .references(() => chartOfAccounts.id, { onDelete: 'restrict' }),
    reference: text('reference'),
    description: text('description').notNull(),
    notes: text('notes'),
    status: text('status').notNull().default('POSTED'),
    journalEntryId: uuid('journal_entry_id').references(() => journalEntries.id, { onDelete: 'restrict' }),
    createdBy: uuid('created_by').references(() => users.id, { onDelete: 'set null' }),
    postedAt: timestamp('posted_at', { withTimezone: true }).defaultNow().notNull(),
  },
  (t) => [
    uniqueIndex('uq_inc_biz_num').on(t.businessId, t.incomeNumber),
    index('idx_inc_biz_date').on(t.businessId, t.incomeDate),
  ],
);

// -----------------------------------------------------------------------------
// 7. TAX / VAT FILINGS & STATUTORY RECONCILIATION SNAPSHOTS
// -----------------------------------------------------------------------------
export const taxFilings = pgTable(
  'tax_filings',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    businessId: uuid('business_id')
      .notNull()
      .references(() => businesses.id, { onDelete: 'restrict' }),
    filingNumber: text('filing_number').notNull(),
    taxType: text('tax_type').notNull().default('VAT'), // VAT | WITHHOLDING | SDL
    periodStart: date('period_start').notNull(),
    periodEnd: date('period_end').notNull(),
    taxableSales: numeric('taxable_sales', { precision: 19, scale: 4 }).notNull().default('0.0000'),
    outputTax: numeric('output_tax', { precision: 19, scale: 4 }).notNull().default('0.0000'),
    taxablePurchases: numeric('taxable_purchases', { precision: 19, scale: 4 }).notNull().default('0.0000'),
    inputTax: numeric('input_tax', { precision: 19, scale: 4 }).notNull().default('0.0000'),
    netTaxPayable: numeric('net_tax_payable', { precision: 19, scale: 4 }).notNull().default('0.0000'),
    status: text('status').notNull().default('DRAFT'), // DRAFT | FILED | PAID
    paymentReference: text('payment_reference'),
    notes: text('notes'),
    journalEntryId: uuid('journal_entry_id').references(() => journalEntries.id, { onDelete: 'restrict' }),
    filedBy: uuid('filed_by').references(() => users.id, { onDelete: 'set null' }),
    filedAt: timestamp('filed_at', { withTimezone: true }),
    createdAt: timestamp('created_at', { withTimezone: true }).defaultNow().notNull(),
  },
  (t) => [
    uniqueIndex('uq_tax_fil_biz_num').on(t.businessId, t.filingNumber),
    index('idx_tax_fil_biz_period').on(t.businessId, t.periodStart, t.periodEnd),
  ],
);

// -----------------------------------------------------------------------------
// 8. CONTROLLED OPENING BALANCE BATCHES
// -----------------------------------------------------------------------------
export const openingBalanceBatches = pgTable(
  'opening_balance_batches',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    businessId: uuid('business_id')
      .notNull()
      .references(() => businesses.id, { onDelete: 'restrict' }),
    batchNumber: text('batch_number').notNull(),
    asOfDate: date('as_of_date').notNull(),
    description: text('description').notNull(),
    totalDebit: numeric('total_debit', { precision: 19, scale: 4 }).notNull(),
    totalCredit: numeric('total_credit', { precision: 19, scale: 4 }).notNull(),
    status: text('status').notNull().default('POSTED'),
    journalEntryId: uuid('journal_entry_id').references(() => journalEntries.id, { onDelete: 'restrict' }),
    postedBy: uuid('posted_by').references(() => users.id, { onDelete: 'set null' }),
    postedAt: timestamp('posted_at', { withTimezone: true }).defaultNow().notNull(),
  },
  (t) => [uniqueIndex('uq_ob_biz_num').on(t.businessId, t.batchNumber)],
);
