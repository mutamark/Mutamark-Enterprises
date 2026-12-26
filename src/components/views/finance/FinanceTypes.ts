export interface GlAccountOption {
  id: string;
  code: string;
  name: string;
  accountType: string;
  subType: string;
  normalBalance: string;
  isActive: boolean;
}

export interface TaxCodeOption {
  id: string;
  code: string;
  name: string;
  rate: string;
  isDefault: boolean;
  isActive: boolean;
}

export interface BankAccountItem {
  id: string;
  code: string;
  name: string;
  accountType: 'BANK' | 'CASH' | 'MOBILE_MONEY' | string;
  institutionName: string | null;
  accountNumber: string | null;
  branchName: string | null;
  swiftCode: string | null;
  currency: string;
  openingBalance: string;
  glAccountId: string;
  glCode: string;
  glName: string;
  bookBalance: string;
  isActive: boolean;
  notes: string | null;
}

export interface CashBankTxItem {
  id: string;
  txNumber: string;
  txType: string;
  txDate: string;
  amount: string;
  reference: string | null;
  description: string;
  notes: string | null;
  status: string;
  reconciled: boolean;
  bankAccountName: string;
  bankAccountCode: string;
  counterpartyName: string | null;
  offsetGlCode: string | null;
  offsetGlName: string | null;
  journalEntryNumber: string | null;
}

export interface FinanceCategoryItem {
  id: string;
  categoryType: 'EXPENSE' | 'INCOME' | string;
  code: string;
  name: string;
  glAccountId: string;
  defaultTaxCodeId: string | null;
  description: string | null;
  isActive: boolean;
  glCode: string;
  glName: string;
}

export interface ExpenseItem {
  id: string;
  expenseNumber: string;
  expenseDate: string;
  payeeName: string;
  subtotal: string;
  taxAmount: string;
  totalAmount: string;
  taxInclusive: boolean;
  paymentMethod: string;
  reference: string | null;
  description: string;
  notes: string | null;
  status: string;
  rejectedReason: string | null;
  requestedBy: string | null;
  requestedByName: string | null;
  approvedByName: string | null;
  categoryName: string;
  categoryCode: string;
  journalEntryNumber: string | null;
}

export interface OtherIncomeItem {
  id: string;
  incomeNumber: string;
  incomeDate: string;
  payerName: string;
  subtotal: string;
  taxAmount: string;
  totalAmount: string;
  paymentMethod: string;
  reference: string | null;
  description: string;
  notes: string | null;
  status: string;
  categoryName: string;
  depositAccountName: string;
  journalEntryNumber: string | null;
}

export interface BankReconciliationItem {
  id: string;
  reconNumber: string;
  statementDate: string;
  statementBalance: string;
  bookBalance: string;
  clearedBalance: string;
  difference: string;
  status: string;
  notes: string | null;
  reconciledAt: string | null;
  bankAccountName: string;
  bankAccountCode: string;
  reconciledByName: string | null;
}

export interface TaxFilingItem {
  id: string;
  filingNumber: string;
  taxType: string;
  periodStart: string;
  periodEnd: string;
  taxableSales: string;
  outputTax: string;
  taxablePurchases: string;
  inputTax: string;
  netTaxPayable: string;
  status: string;
  paymentReference: string | null;
  notes: string | null;
  filedAt: string | null;
}

export interface OpeningBalanceBatchItem {
  id: string;
  batchNumber: string;
  asOfDate: string;
  description: string;
  totalDebit: string;
  totalCredit: string;
  status: string;
  postedAt: string;
}

export interface FiscalYearSummaryItem {
  id: string;
  name: string;
  startDate: string;
  endDate: string;
  status: string;
  isCurrent: boolean;
}

export interface FinanceSummary {
  currency: string;
  cashPosition: string;
  netProfitYtd: string;
  revenueYtd: string;
  monthExpenses: string;
  pendingApprovals: number;
  awaitingPayment: number;
  netVatMonth: string;
  outputVatBalance: string;
  inputVatBalance: string;
}
