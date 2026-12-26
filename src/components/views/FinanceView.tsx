import { useCallback, useEffect, useState } from 'react';
import {
  ArrowLeftRight,
  Banknote,
  Check,
  Download,
  FileSpreadsheet,
  Landmark,
  Lock,
  Plus,
  Printer,
  RotateCcw,
  Scale,
  X,
} from 'lucide-react';
import { apiRequest, exportToCsv, formatMoney } from '../../lib/api.ts';
import {
  Button,
  ConfirmDialog,
  EmptyState,
  Field,
  Input,
  SectionHeader,
  Select,
  SkeletonRows,
  StatusText,
} from '../ui/Primitives.tsx';
import {
  CashBankTxModal,
  NewBankAccountModal,
  NewCategoryModal,
  NewExpenseModal,
  NewOtherIncomeModal,
  NewTaxFilingModal,
  OpeningBalanceModal,
  PayExpenseModal,
  SettleTaxFilingModal,
} from './finance/FinanceModals.tsx';
import type {
  BankAccountItem,
  BankReconciliationItem,
  CashBankTxItem,
  ExpenseItem,
  FinanceCategoryItem,
  FinanceSummary,
  FiscalYearSummaryItem,
  GlAccountOption,
  OpeningBalanceBatchItem,
  OtherIncomeItem,
  TaxCodeOption,
  TaxFilingItem,
} from './finance/FinanceTypes.ts';

type FinanceTab =
  | 'statements'
  | 'expenses'
  | 'income'
  | 'banking'
  | 'reconciliation'
  | 'tax'
  | 'opening_close';

type StatementSubTab = 'pnl' | 'balance_sheet' | 'cash_flow' | 'gl';

const todayStr = () => new Date().toISOString().slice(0, 10);
const yearStartStr = () => `${new Date().getFullYear()}-01-01`;
const monthStartStr = () => {
  const d = new Date();
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-01`;
};

interface PnlData {
  fromDate: string;
  toDate: string;
  revenue: Array<{ code: string; name: string; amount: string }>;
  cogs: Array<{ code: string; name: string; amount: string }>;
  expenses: Array<{ code: string; name: string; amount: string }>;
  totals: { totalRevenue: string; totalCogs: string; grossProfit: string; totalExpenses: string; netProfit: string };
}

interface BalanceSheetData {
  asOfDate: string;
  assets: Array<{ code: string; name: string; balance: string }>;
  liabilities: Array<{ code: string; name: string; balance: string }>;
  equity: Array<{ code: string; name: string; balance: string }>;
  unclosedEarnings: string;
  totals: {
    totalAssets: string;
    totalLiabilities: string;
    totalEquityWithEarnings: string;
    totalLiabilitiesAndEquity: string;
    variance: string;
    isBalanced: boolean;
  };
}

interface CashFlowData {
  fromDate: string;
  toDate: string;
  openingBalance: string;
  totalInflows: string;
  totalOutflows: string;
  netChange: string;
  closingBalance: string;
  byModule: Array<{ sourceModule: string; inflow: string; outflow: string; net: string }>;
  byAccount: Array<{ code: string; name: string; opening: string; periodNet: string; closing: string }>;
}

interface GlStatementData {
  account: { code: string; name: string; normalBalance: string };
  openingBalance: string;
  closingBalance: string;
  entries: Array<{
    id: string;
    entryNumber: string;
    entryDate: string;
    sourceModule: string;
    reference: string | null;
    description: string;
    debit: string;
    credit: string;
    runningBalance: string;
  }>;
}

interface CashBookData {
  openingBalance: string;
  closingBalance: string;
  entries: Array<{
    id: string;
    entryNumber: string;
    entryDate: string;
    sourceModule: string;
    reference: string | null;
    accountCode: string;
    accountName: string;
    description: string;
    moneyIn: string;
    moneyOut: string;
    runningBalance: string;
  }>;
}

interface VatReportData {
  fromDate: string;
  toDate: string;
  subledger: {
    salesTaxable: string;
    salesOutputVat: string;
    salesReturnsVat: string;
    otherIncomeVat: string;
    purchasesTaxable: string;
    purchasesInputVat: string;
    purchaseReturnsVat: string;
    expensesInputVat: string;
    outputTax: string;
    inputTax: string;
    netTaxPayable: string;
  };
  ledger: {
    outputVatPeriod: string;
    inputVatPeriod: string;
    netVatPeriod: string;
    outputVatBalance: string;
    inputVatBalance: string;
    netVatBalance: string;
    outputVariance: string;
    inputVariance: string;
  };
}

interface ReconCandidateLine {
  journalEntryLineId: string;
  entryNumber: string;
  entryDate: string;
  sourceModule: string;
  reference: string | null;
  description: string;
  debit: string;
  credit: string;
  amountSigned: string;
  alreadyCleared: boolean;
}

export function FinanceView({
  businessId,
  currency,
  canCreate,
  canApprove,
  canPay,
  canReverse,
  canManage,
  onNotify,
}: {
  businessId: string;
  currency: string;
  canCreate: boolean;
  canApprove: boolean;
  canPay: boolean;
  canReverse: boolean;
  canManage: boolean;
  onNotify: (t: 'success' | 'error', m: string) => void;
}) {
  const [tab, setTab] = useState<FinanceTab>('statements');
  const [stmtTab, setStmtTab] = useState<StatementSubTab>('pnl');
  const [loading, setLoading] = useState(true);

  const [summary, setSummary] = useState<FinanceSummary | null>(null);
  const [glAccounts, setGlAccounts] = useState<GlAccountOption[]>([]);
  const [taxCodes, setTaxCodes] = useState<TaxCodeOption[]>([]);
  const [bankAccounts, setBankAccounts] = useState<BankAccountItem[]>([]);
  const [categories, setCategories] = useState<FinanceCategoryItem[]>([]);
  const [expenses, setExpenses] = useState<ExpenseItem[]>([]);
  const [incomes, setIncomes] = useState<OtherIncomeItem[]>([]);
  const [cashBankTxs, setCashBankTxs] = useState<CashBankTxItem[]>([]);
  const [reconciliations, setReconciliations] = useState<BankReconciliationItem[]>([]);
  const [taxFilings, setTaxFilings] = useState<TaxFilingItem[]>([]);
  const [obBatches, setObBatches] = useState<OpeningBalanceBatchItem[]>([]);
  const [fiscalYears, setFiscalYears] = useState<FiscalYearSummaryItem[]>([]);

  // Report filters
  const [fromDate, setFromDate] = useState(yearStartStr());
  const [toDate, setToDate] = useState(todayStr());
  const [asOfDate, setAsOfDate] = useState(todayStr());
  const [glAccountId, setGlAccountId] = useState('');
  const [cashBookBankId, setCashBookBankId] = useState('');
  const [vatFrom, setVatFrom] = useState(monthStartStr());
  const [vatTo, setVatTo] = useState(todayStr());

  // Report payloads
  const [pnl, setPnl] = useState<PnlData | null>(null);
  const [bs, setBs] = useState<BalanceSheetData | null>(null);
  const [cf, setCf] = useState<CashFlowData | null>(null);
  const [glStmt, setGlStmt] = useState<GlStatementData | null>(null);
  const [cashBook, setCashBook] = useState<CashBookData | null>(null);
  const [vatReport, setVatReport] = useState<VatReportData | null>(null);

  // Reconciliation builder state
  const [reconBankId, setReconBankId] = useState('');
  const [reconDate, setReconDate] = useState(todayStr());
  const [reconStatementBal, setReconStatementBal] = useState('0');
  const [reconBookBal, setReconBookBal] = useState('0');
  const [reconLines, setReconLines] = useState<ReconCandidateLine[]>([]);
  const [selectedReconIds, setSelectedReconIds] = useState<Set<string>>(new Set());
  const [reconSubmitting, setReconSubmitting] = useState(false);

  // Modals
  const [openNewBank, setOpenNewBank] = useState(false);
  const [openCashTx, setOpenCashTx] = useState(false);
  const [openNewCategory, setOpenNewCategory] = useState<'EXPENSE' | 'INCOME' | null>(null);
  const [openNewExpense, setOpenNewExpense] = useState(false);
  const [payExpenseTarget, setPayExpenseTarget] = useState<ExpenseItem | null>(null);
  const [openNewIncome, setOpenNewIncome] = useState(false);
  const [openNewTaxFiling, setOpenNewTaxFiling] = useState(false);
  const [settleTaxTarget, setSettleTaxTarget] = useState<TaxFilingItem | null>(null);
  const [openOpeningBal, setOpenOpeningBal] = useState(false);
  const [closeFyTarget, setCloseFyTarget] = useState<FiscalYearSummaryItem | null>(null);
  const [closeFyLoading, setCloseFyLoading] = useState(false);

  const loadCore = useCallback(async () => {
    setLoading(true);
    try {
      const [sumRes, accRes, taxRes, bankRes, catRes] = await Promise.all([
        apiRequest<FinanceSummary>(`/api/v1/businesses/${businessId}/finance/summary`),
        apiRequest<{ accounts: GlAccountOption[] }>(`/api/v1/businesses/${businessId}/accounting/accounts`),
        apiRequest<{ taxCodes: TaxCodeOption[] }>(`/api/v1/businesses/${businessId}/tax-codes`),
        apiRequest<{ bankAccounts: BankAccountItem[] }>(`/api/v1/businesses/${businessId}/finance/bank-accounts`),
        apiRequest<{ categories: FinanceCategoryItem[] }>(`/api/v1/businesses/${businessId}/finance/categories`),
      ]);
      setSummary(sumRes);
      setGlAccounts(accRes.accounts);
      setTaxCodes(taxRes.taxCodes);
      setBankAccounts(bankRes.bankAccounts);
      setCategories(catRes.categories);
      if (!glAccountId && accRes.accounts.length > 0) setGlAccountId(accRes.accounts[0].id);
      if (!reconBankId && bankRes.bankAccounts.length > 0) setReconBankId(bankRes.bankAccounts[0].id);
    } catch (err) {
      onNotify('error', err instanceof Error ? err.message : 'Unable to load finance dashboard.');
    } finally {
      setLoading(false);
    }
  }, [businessId, onNotify, glAccountId, reconBankId]);

  const loadStatements = useCallback(async () => {
    try {
      if (stmtTab === 'pnl') {
        setPnl(await apiRequest<PnlData>(`/api/v1/businesses/${businessId}/finance/reports/pnl?from=${fromDate}&to=${toDate}`));
      } else if (stmtTab === 'balance_sheet') {
        setBs(await apiRequest<BalanceSheetData>(`/api/v1/businesses/${businessId}/finance/reports/balance-sheet?asOf=${asOfDate}`));
      } else if (stmtTab === 'cash_flow') {
        setCf(await apiRequest<CashFlowData>(`/api/v1/businesses/${businessId}/finance/reports/cash-flow?from=${fromDate}&to=${toDate}`));
      } else if (stmtTab === 'gl' && glAccountId) {
        setGlStmt(
          await apiRequest<GlStatementData>(
            `/api/v1/businesses/${businessId}/finance/reports/general-ledger?accountId=${glAccountId}&from=${fromDate}&to=${toDate}`,
          ),
        );
      }
    } catch (err) {
      onNotify('error', err instanceof Error ? err.message : 'Unable to load financial statement.');
    }
  }, [businessId, stmtTab, fromDate, toDate, asOfDate, glAccountId, onNotify]);

  const loadTabData = useCallback(async () => {
    try {
      if (tab === 'statements') {
        await loadStatements();
      } else if (tab === 'expenses') {
        const res = await apiRequest<{ expenses: ExpenseItem[] }>(`/api/v1/businesses/${businessId}/finance/expenses`);
        setExpenses(res.expenses);
      } else if (tab === 'income') {
        const res = await apiRequest<{ incomes: OtherIncomeItem[] }>(`/api/v1/businesses/${businessId}/finance/income`);
        setIncomes(res.incomes);
      } else if (tab === 'banking') {
        const [bankRes, txRes, cbRes] = await Promise.all([
          apiRequest<{ bankAccounts: BankAccountItem[] }>(`/api/v1/businesses/${businessId}/finance/bank-accounts`),
          apiRequest<{ transactions: CashBankTxItem[] }>(`/api/v1/businesses/${businessId}/finance/cash-bank-transactions`),
          apiRequest<CashBookData>(
            `/api/v1/businesses/${businessId}/finance/cash-book?from=${fromDate}&to=${toDate}${cashBookBankId ? `&bankAccountId=${cashBookBankId}` : ''}`,
          ),
        ]);
        setBankAccounts(bankRes.bankAccounts);
        setCashBankTxs(txRes.transactions);
        setCashBook(cbRes);
      } else if (tab === 'reconciliation') {
        const res = await apiRequest<{ reconciliations: BankReconciliationItem[] }>(
          `/api/v1/businesses/${businessId}/finance/reconciliations`,
        );
        setReconciliations(res.reconciliations);
      } else if (tab === 'tax') {
        const [rep, fil] = await Promise.all([
          apiRequest<VatReportData>(`/api/v1/businesses/${businessId}/finance/reports/vat?from=${vatFrom}&to=${vatTo}`),
          apiRequest<{ taxFilings: TaxFilingItem[] }>(`/api/v1/businesses/${businessId}/finance/tax-filings`),
        ]);
        setVatReport(rep);
        setTaxFilings(fil.taxFilings);
      } else if (tab === 'opening_close') {
        const res = await apiRequest<{ batches: OpeningBalanceBatchItem[]; fiscalYears: FiscalYearSummaryItem[] }>(
          `/api/v1/businesses/${businessId}/finance/opening-balances`,
        );
        setObBatches(res.batches);
        setFiscalYears(res.fiscalYears);
      }
    } catch (err) {
      onNotify('error', err instanceof Error ? err.message : 'Unable to load tab data.');
    }
  }, [tab, businessId, fromDate, toDate, cashBookBankId, vatFrom, vatTo, loadStatements, onNotify]);

  useEffect(() => {
    loadCore();
  }, [businessId]); // eslint-disable-line react-hooks/exhaustive-deps

  useEffect(() => {
    if (!loading) loadTabData();
  }, [tab, stmtTab, loading, glAccountId, cashBookBankId, loadTabData]);

  const loadReconCandidates = async () => {
    if (!reconBankId) return;
    try {
      const data = await apiRequest<{ bookBalance: string; lines: ReconCandidateLine[] }>(
        `/api/v1/businesses/${businessId}/finance/reconciliations/candidates/${reconBankId}?asOf=${reconDate}`,
      );
      setReconBookBal(data.bookBalance);
      setReconLines(data.lines);
      const clearedSet = new Set(data.lines.filter((l) => l.alreadyCleared).map((l) => l.journalEntryLineId));
      setSelectedReconIds(clearedSet);
    } catch (err) {
      onNotify('error', err instanceof Error ? err.message : 'Unable to load bank ledger lines.');
    }
  };

  const clearedSum = reconLines
    .filter((l) => selectedReconIds.has(l.journalEntryLineId))
    .reduce((sum, l) => sum + Number(l.amountSigned), 0);
  const reconDiff = Number(reconStatementBal || 0) - clearedSum;

  const submitReconciliation = async (finalize: boolean) => {
    if (!reconBankId) return;
    setReconSubmitting(true);
    try {
      await apiRequest(`/api/v1/businesses/${businessId}/finance/reconciliations`, {
        method: 'POST',
        body: JSON.stringify({
          bankAccountId: reconBankId,
          statementDate: reconDate,
          statementBalance: reconStatementBal,
          clearedJournalEntryLineIds: [...selectedReconIds],
          finalize,
        }),
      });
      onNotify('success', finalize ? 'Bank reconciliation finalized.' : 'Draft reconciliation saved.');
      await loadTabData();
    } catch (err) {
      onNotify('error', err instanceof Error ? err.message : 'Unable to save reconciliation.');
    } finally {
      setReconSubmitting(false);
    }
  };

  const handleExpenseDecision = async (exp: ExpenseItem, decision: 'approve' | 'reject') => {
    try {
      await apiRequest(`/api/v1/businesses/${businessId}/finance/expenses/${exp.id}/${decision}`, {
        method: 'POST',
        body: JSON.stringify(decision === 'reject' ? { reason: 'Returned by reviewer' } : {}),
      });
      onNotify('success', `Expense ${exp.expenseNumber} ${decision === 'approve' ? 'approved' : 'rejected'}.`);
      await Promise.all([loadCore(), loadTabData()]);
    } catch (err) {
      onNotify('error', err instanceof Error ? err.message : 'Action failed.');
    }
  };

  const handleExpenseRefund = async (exp: ExpenseItem) => {
    try {
      await apiRequest(`/api/v1/businesses/${businessId}/finance/expenses/${exp.id}/refund`, {
        method: 'POST',
        body: JSON.stringify({ refundDate: todayStr(), reason: 'Expense refunded / reversed' }),
      });
      onNotify('success', `Expense ${exp.expenseNumber} refunded via reversing journal entry.`);
      await Promise.all([loadCore(), loadTabData()]);
    } catch (err) {
      onNotify('error', err instanceof Error ? err.message : 'Unable to refund expense.');
    }
  };

  const handleMarkFiled = async (filing: TaxFilingItem) => {
    try {
      await apiRequest(`/api/v1/businesses/${businessId}/finance/tax-filings/${filing.id}/file`, {
        method: 'POST',
        body: JSON.stringify({}),
      });
      onNotify('success', `Tax return ${filing.filingNumber} marked as FILED.`);
      await loadTabData();
    } catch (err) {
      onNotify('error', err instanceof Error ? err.message : 'Unable to update filing.');
    }
  };

  const handleCloseFiscalYear = async () => {
    if (!closeFyTarget) return;
    setCloseFyLoading(true);
    try {
      await apiRequest(`/api/v1/businesses/${businessId}/finance/fiscal-years/${closeFyTarget.id}/close`, {
        method: 'POST',
      });
      onNotify('success', `Fiscal year ${closeFyTarget.name} closed and net earnings transferred to Retained Earnings.`);
      setCloseFyTarget(null);
      await loadTabData();
    } catch (err) {
      onNotify('error', err instanceof Error ? err.message : 'Unable to close fiscal year.');
    } finally {
      setCloseFyLoading(false);
    }
  };

  const refreshAll = async () => {
    await loadCore();
    await loadTabData();
  };

  const TABS: Array<{ id: FinanceTab; label: string }> = [
    { id: 'statements', label: 'Financial Statements' },
    { id: 'expenses', label: 'Expenses' },
    { id: 'income', label: 'Other Income' },
    { id: 'banking', label: 'Cash & Banking' },
    { id: 'reconciliation', label: 'Reconciliation' },
    { id: 'tax', label: 'Tax & VAT' },
    { id: 'opening_close', label: 'Opening & Year-End' },
  ];

  return (
    <div className="space-y-6">
      <SectionHeader
        title="Finance, Tax & Banking"
        subtitle="Double-entry financial statements, expense approvals, cash book, bank reconciliation, TRA VAT returns and fiscal closing."
        actions={
          <div className="flex items-center gap-2 no-print">
            <Button variant="secondary" size="sm" onClick={() => window.print()}>
              <Printer className="h-3.5 w-3.5" /> Print
            </Button>
            {canCreate && (
              <Button size="sm" onClick={() => setOpenNewExpense(true)}>
                <Plus className="h-3.5 w-3.5" /> New Expense
              </Button>
            )}
          </div>
        }
      />

      {/* KPI Strip */}
      <div className="grid grid-cols-2 lg:grid-cols-5 gap-4">
        {[
          { label: 'Cash & Bank Position', value: formatMoney(summary?.cashPosition, currency), sub: 'GL 1000–1020' },
          { label: 'Revenue (YTD)', value: formatMoney(summary?.revenueYtd, currency), sub: 'Net of returns' },
          { label: 'Net Profit (YTD)', value: formatMoney(summary?.netProfitYtd, currency), sub: 'P&L reconciled' },
          { label: 'Expenses (This Month)', value: formatMoney(summary?.monthExpenses, currency), sub: `${summary?.pendingApprovals ?? 0} pending approval` },
          { label: 'Net VAT (This Month)', value: formatMoney(summary?.netVatMonth, currency), sub: 'Output less Input' },
        ].map((k) => (
          <div key={k.label} className="rounded-lg border border-slate-200 bg-white px-4 py-3.5">
            <p className="text-[11px] font-medium text-slate-500">{k.label}</p>
            <p className="mt-1 text-base font-semibold font-mono tabular-nums text-slate-900 truncate">{k.value}</p>
            <p className="mt-0.5 text-[11px] text-slate-400">{k.sub}</p>
          </div>
        ))}
      </div>

      {/* Tab Navigation */}
      <div className="border-b border-slate-200 flex items-center gap-1 overflow-x-auto no-print">
        {TABS.map((t) => (
          <button
            key={t.id}
            type="button"
            onClick={() => setTab(t.id)}
            className={`px-3.5 py-2.5 text-sm font-medium border-b-2 whitespace-nowrap cursor-pointer transition-colors ${
              tab === t.id
                ? 'border-[#112240] text-[#112240]'
                : 'border-transparent text-slate-500 hover:text-slate-900'
            }`}
          >
            {t.label}
          </button>
        ))}
      </div>

      {loading ? (
        <SkeletonRows rows={6} cols={5} />
      ) : (
        <>
          {/* ===================== 1. FINANCIAL STATEMENTS ===================== */}
          {tab === 'statements' && (
            <div className="space-y-4">
              <div className="flex flex-wrap items-end justify-between gap-3 bg-white border border-slate-200 rounded-lg p-4 no-print">
                <div className="flex items-center gap-1.5 flex-wrap">
                  {(
                    [
                      ['pnl', 'Profit & Loss'],
                      ['balance_sheet', 'Balance Sheet'],
                      ['cash_flow', 'Cash Flow'],
                      ['gl', 'General Ledger'],
                    ] as Array<[StatementSubTab, string]>
                  ).map(([id, label]) => (
                    <button
                      key={id}
                      type="button"
                      onClick={() => setStmtTab(id)}
                      className={`px-3 py-1.5 text-xs font-semibold rounded-md border cursor-pointer ${
                        stmtTab === id
                          ? 'bg-[#112240] text-white border-[#112240]'
                          : 'bg-white text-slate-700 border-slate-200 hover:bg-slate-50'
                      }`}
                    >
                      {label}
                    </button>
                  ))}
                </div>
                <div className="flex flex-wrap items-end gap-2">
                  {stmtTab === 'balance_sheet' ? (
                    <Field label="As Of Date">
                      <Input type="date" value={asOfDate} onChange={(e) => setAsOfDate(e.target.value)} className="w-40" />
                    </Field>
                  ) : (
                    <>
                      <Field label="From">
                        <Input type="date" value={fromDate} onChange={(e) => setFromDate(e.target.value)} className="w-38" />
                      </Field>
                      <Field label="To">
                        <Input type="date" value={toDate} onChange={(e) => setToDate(e.target.value)} className="w-38" />
                      </Field>
                    </>
                  )}
                  {stmtTab === 'gl' && (
                    <Field label="Account">
                      <Select value={glAccountId} onChange={(e) => setGlAccountId(e.target.value)} className="w-56">
                        {glAccounts.map((a) => (
                          <option key={a.id} value={a.id}>{a.code} — {a.name}</option>
                        ))}
                      </Select>
                    </Field>
                  )}
                  <Button size="sm" variant="secondary" onClick={loadStatements}>Run Report</Button>
                </div>
              </div>

              {stmtTab === 'pnl' && pnl && (
                <div className="rounded-lg border border-slate-200 bg-white overflow-hidden">
                  <div className="px-5 py-4 border-b border-slate-200 flex items-center justify-between">
                    <div>
                      <h2 className="text-base font-semibold text-slate-900">Statement of Profit & Loss</h2>
                      <p className="text-xs text-slate-500">{pnl.fromDate} to {pnl.toDate} · Reconciled directly to General Ledger</p>
                    </div>
                    <Button
                      size="sm"
                      variant="secondary"
                      onClick={() =>
                        exportToCsv(
                          `pnl_${pnl.fromDate}_${pnl.toDate}.csv`,
                          ['Section', 'Code', 'Account', 'Amount'],
                          [
                            ...pnl.revenue.map((r) => ['Revenue', r.code, r.name, r.amount]),
                            ...pnl.cogs.map((r) => ['Cost of Sales', r.code, r.name, r.amount]),
                            ...pnl.expenses.map((r) => ['Expenses', r.code, r.name, r.amount]),
                            ['Summary', '', 'Gross Profit', pnl.totals.grossProfit],
                            ['Summary', '', 'Net Profit', pnl.totals.netProfit],
                          ],
                        )
                      }
                    >
                      <Download className="h-3.5 w-3.5" /> CSV
                    </Button>
                  </div>
                  <table className="w-full text-sm">
                    <tbody className="divide-y divide-slate-100">
                      <tr className="bg-slate-50"><td colSpan={3} className="px-5 py-2 text-xs font-semibold text-slate-700">Revenue</td></tr>
                      {pnl.revenue.length === 0 ? (
                        <tr><td colSpan={3} className="px-5 py-2.5 text-xs text-slate-400">No revenue postings in period.</td></tr>
                      ) : (
                        pnl.revenue.map((r) => (
                          <tr key={r.code}>
                            <td className="px-5 py-2.5 font-mono text-xs text-slate-500 w-24">{r.code}</td>
                            <td className="px-2 py-2.5 text-slate-800">{r.name}</td>
                            <td className="px-5 py-2.5 text-right font-mono tabular-nums">{formatMoney(r.amount, currency)}</td>
                          </tr>
                        ))
                      )}
                      <tr className="font-semibold bg-slate-50/60">
                        <td colSpan={2} className="px-5 py-2.5 text-slate-900">Total Revenue</td>
                        <td className="px-5 py-2.5 text-right font-mono tabular-nums">{formatMoney(pnl.totals.totalRevenue, currency)}</td>
                      </tr>
                      <tr className="bg-slate-50"><td colSpan={3} className="px-5 py-2 text-xs font-semibold text-slate-700">Cost of Goods Sold</td></tr>
                      {pnl.cogs.map((r) => (
                        <tr key={r.code}>
                          <td className="px-5 py-2.5 font-mono text-xs text-slate-500">{r.code}</td>
                          <td className="px-2 py-2.5 text-slate-800">{r.name}</td>
                          <td className="px-5 py-2.5 text-right font-mono tabular-nums">{formatMoney(r.amount, currency)}</td>
                        </tr>
                      ))}
                      <tr className="font-semibold bg-slate-100/70">
                        <td colSpan={2} className="px-5 py-2.5 text-slate-900">Gross Profit</td>
                        <td className="px-5 py-2.5 text-right font-mono tabular-nums">{formatMoney(pnl.totals.grossProfit, currency)}</td>
                      </tr>
                      <tr className="bg-slate-50"><td colSpan={3} className="px-5 py-2 text-xs font-semibold text-slate-700">Operating Expenses</td></tr>
                      {pnl.expenses.map((r) => (
                        <tr key={r.code}>
                          <td className="px-5 py-2.5 font-mono text-xs text-slate-500">{r.code}</td>
                          <td className="px-2 py-2.5 text-slate-800">{r.name}</td>
                          <td className="px-5 py-2.5 text-right font-mono tabular-nums">{formatMoney(r.amount, currency)}</td>
                        </tr>
                      ))}
                      <tr className="font-semibold bg-slate-50/60">
                        <td colSpan={2} className="px-5 py-2.5 text-slate-900">Total Operating Expenses</td>
                        <td className="px-5 py-2.5 text-right font-mono tabular-nums">{formatMoney(pnl.totals.totalExpenses, currency)}</td>
                      </tr>
                      <tr className="font-bold text-base bg-[#112240]/5 border-t-2 border-slate-300">
                        <td colSpan={2} className="px-5 py-3.5 text-slate-900">Net Profit / (Loss)</td>
                        <td className={`px-5 py-3.5 text-right font-mono tabular-nums ${Number(pnl.totals.netProfit) < 0 ? 'text-red-700' : 'text-emerald-800'}`}>
                          {formatMoney(pnl.totals.netProfit, currency)}
                        </td>
                      </tr>
                    </tbody>
                  </table>
                </div>
              )}

              {stmtTab === 'balance_sheet' && bs && (
                <div className="space-y-4">
                  <div className="flex items-center justify-between px-4 py-3 rounded-lg border border-slate-200 bg-white text-xs">
                    <span className="font-medium text-slate-700">Balance Sheet as of {bs.asOfDate}</span>
                    <span className={`font-semibold ${bs.totals.isBalanced ? 'text-emerald-700' : 'text-red-700'}`}>
                      {bs.totals.isBalanced ? 'Balanced (Variance: 0.00)' : `Variance: ${formatMoney(bs.totals.variance, currency)}`}
                    </span>
                  </div>
                  <div className="grid grid-cols-1 lg:grid-cols-2 gap-4">
                    <div className="rounded-lg border border-slate-200 bg-white overflow-hidden">
                      <div className="px-5 py-3 border-b border-slate-200 bg-slate-50 font-semibold text-sm text-slate-900">Assets</div>
                      <table className="w-full text-sm">
                        <tbody className="divide-y divide-slate-100">
                          {bs.assets.map((a) => (
                            <tr key={a.code}>
                              <td className="px-5 py-2.5 font-mono text-xs text-slate-500 w-20">{a.code}</td>
                              <td className="px-2 py-2.5 text-slate-800">{a.name}</td>
                              <td className="px-5 py-2.5 text-right font-mono tabular-nums">{formatMoney(a.balance, currency)}</td>
                            </tr>
                          ))}
                          <tr className="font-bold bg-slate-50 border-t-2 border-slate-300">
                            <td colSpan={2} className="px-5 py-3">Total Assets</td>
                            <td className="px-5 py-3 text-right font-mono tabular-nums">{formatMoney(bs.totals.totalAssets, currency)}</td>
                          </tr>
                        </tbody>
                      </table>
                    </div>
                    <div className="rounded-lg border border-slate-200 bg-white overflow-hidden">
                      <div className="px-5 py-3 border-b border-slate-200 bg-slate-50 font-semibold text-sm text-slate-900">Liabilities & Equity</div>
                      <table className="w-full text-sm">
                        <tbody className="divide-y divide-slate-100">
                          {bs.liabilities.map((l) => (
                            <tr key={l.code}>
                              <td className="px-5 py-2.5 font-mono text-xs text-slate-500 w-20">{l.code}</td>
                              <td className="px-2 py-2.5 text-slate-800">{l.name}</td>
                              <td className="px-5 py-2.5 text-right font-mono tabular-nums">{formatMoney(l.balance, currency)}</td>
                            </tr>
                          ))}
                          <tr className="font-semibold bg-slate-50/70">
                            <td colSpan={2} className="px-5 py-2">Total Liabilities</td>
                            <td className="px-5 py-2 text-right font-mono tabular-nums">{formatMoney(bs.totals.totalLiabilities, currency)}</td>
                          </tr>
                          {bs.equity.map((eq) => (
                            <tr key={eq.code}>
                              <td className="px-5 py-2.5 font-mono text-xs text-slate-500">{eq.code}</td>
                              <td className="px-2 py-2.5 text-slate-800">{eq.name}</td>
                              <td className="px-5 py-2.5 text-right font-mono tabular-nums">{formatMoney(eq.balance, currency)}</td>
                            </tr>
                          ))}
                          <tr>
                            <td className="px-5 py-2.5 font-mono text-xs text-slate-400">CYE</td>
                            <td className="px-2 py-2.5 text-slate-700">Current Period Earnings (Unclosed)</td>
                            <td className="px-5 py-2.5 text-right font-mono tabular-nums">{formatMoney(bs.unclosedEarnings, currency)}</td>
                          </tr>
                          <tr className="font-bold bg-slate-50 border-t-2 border-slate-300">
                            <td colSpan={2} className="px-5 py-3">Total Liabilities & Equity</td>
                            <td className="px-5 py-3 text-right font-mono tabular-nums">{formatMoney(bs.totals.totalLiabilitiesAndEquity, currency)}</td>
                          </tr>
                        </tbody>
                      </table>
                    </div>
                  </div>
                </div>
              )}

              {stmtTab === 'cash_flow' && cf && (
                <div className="space-y-4">
                  <div className="grid grid-cols-2 lg:grid-cols-4 gap-4">
                    {[
                      { label: 'Opening Cash', val: cf.openingBalance },
                      { label: 'Total Inflows', val: cf.totalInflows },
                      { label: 'Total Outflows', val: cf.totalOutflows },
                      { label: 'Closing Cash', val: cf.closingBalance },
                    ].map((c) => (
                      <div key={c.label} className="rounded-lg border border-slate-200 bg-white px-4 py-3">
                        <p className="text-[11px] text-slate-500">{c.label}</p>
                        <p className="mt-1 font-mono font-semibold tabular-nums text-slate-900">{formatMoney(c.val, currency)}</p>
                      </div>
                    ))}
                  </div>
                  <div className="rounded-lg border border-slate-200 bg-white overflow-x-auto">
                    <table className="w-full text-sm">
                      <thead className="bg-slate-50 border-b border-slate-200 text-xs text-slate-600">
                        <tr>
                          <th className="px-4 py-2.5 text-left">Source Module</th>
                          <th className="px-4 py-2.5 text-right">Cash Inflow</th>
                          <th className="px-4 py-2.5 text-right">Cash Outflow</th>
                          <th className="px-4 py-2.5 text-right">Net Movement</th>
                        </tr>
                      </thead>
                      <tbody className="divide-y divide-slate-100">
                        {cf.byModule.length === 0 ? (
                          <tr><td colSpan={4} className="px-4 py-6 text-center text-xs text-slate-400">No cash movements in selected period.</td></tr>
                        ) : (
                          cf.byModule.map((m) => (
                            <tr key={m.sourceModule}>
                              <td className="px-4 py-2.5 font-medium text-slate-800">{m.sourceModule.replace(/_/g, ' ')}</td>
                              <td className="px-4 py-2.5 text-right font-mono tabular-nums text-emerald-700">{formatMoney(m.inflow, currency)}</td>
                              <td className="px-4 py-2.5 text-right font-mono tabular-nums text-red-700">{formatMoney(m.outflow, currency)}</td>
                              <td className="px-4 py-2.5 text-right font-mono tabular-nums font-semibold">{formatMoney(m.net, currency)}</td>
                            </tr>
                          ))
                        )}
                      </tbody>
                    </table>
                  </div>
                </div>
              )}

              {stmtTab === 'gl' && glStmt && (
                <div className="rounded-lg border border-slate-200 bg-white overflow-x-auto">
                  <div className="px-5 py-3.5 border-b border-slate-200 flex flex-wrap items-center justify-between gap-2">
                    <div>
                      <h3 className="text-sm font-semibold text-slate-900">{glStmt.account.code} — {glStmt.account.name}</h3>
                      <p className="text-xs text-slate-500">Opening: {formatMoney(glStmt.openingBalance, currency)} · Closing: {formatMoney(glStmt.closingBalance, currency)}</p>
                    </div>
                    <Button
                      size="sm"
                      variant="secondary"
                      onClick={() =>
                        exportToCsv(
                          `gl_${glStmt.account.code}.csv`,
                          ['Date', 'Entry #', 'Module', 'Description', 'Debit', 'Credit', 'Balance'],
                          glStmt.entries.map((e) => [e.entryDate, e.entryNumber, e.sourceModule, e.description, e.debit, e.credit, e.runningBalance]),
                        )
                      }
                    >
                      <Download className="h-3.5 w-3.5" /> CSV
                    </Button>
                  </div>
                  <table className="w-full text-sm">
                    <thead className="bg-slate-50 border-b border-slate-200 text-xs text-slate-600">
                      <tr>
                        <th className="px-4 py-2.5 text-left">Date</th>
                        <th className="px-4 py-2.5 text-left">Entry #</th>
                        <th className="px-4 py-2.5 text-left">Description</th>
                        <th className="px-4 py-2.5 text-right">Debit</th>
                        <th className="px-4 py-2.5 text-right">Credit</th>
                        <th className="px-4 py-2.5 text-right">Running Bal</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-slate-100">
                      {glStmt.entries.length === 0 ? (
                        <tr><td colSpan={6} className="px-4 py-6 text-center text-xs text-slate-400">No ledger postings for this account in the selected range.</td></tr>
                      ) : (
                        glStmt.entries.map((e) => (
                          <tr key={e.id}>
                            <td className="px-4 py-2.5 font-mono text-xs text-slate-600 whitespace-nowrap">{e.entryDate}</td>
                            <td className="px-4 py-2.5 font-mono text-xs text-slate-900 whitespace-nowrap">{e.entryNumber}</td>
                            <td className="px-4 py-2.5 text-slate-700">{e.description}</td>
                            <td className="px-4 py-2.5 text-right font-mono tabular-nums">{Number(e.debit) > 0 ? formatMoney(e.debit, currency) : '—'}</td>
                            <td className="px-4 py-2.5 text-right font-mono tabular-nums">{Number(e.credit) > 0 ? formatMoney(e.credit, currency) : '—'}</td>
                            <td className="px-4 py-2.5 text-right font-mono tabular-nums font-semibold">{formatMoney(e.runningBalance, currency)}</td>
                          </tr>
                        ))
                      )}
                    </tbody>
                  </table>
                </div>
              )}
            </div>
          )}

          {/* ===================== 2. EXPENSES ===================== */}
          {tab === 'expenses' && (
            <div className="space-y-4">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <p className="text-xs text-slate-500">Maker-checker workflow: Submit → Approve/Reject → Pay (Dr Expense + Input VAT / Cr Cash or Bank) → Refund.</p>
                <div className="flex items-center gap-2">
                  {canManage && (
                    <Button size="sm" variant="secondary" onClick={() => setOpenNewCategory('EXPENSE')}>
                      <Plus className="h-3.5 w-3.5" /> Expense Category
                    </Button>
                  )}
                  {canCreate && (
                    <Button size="sm" onClick={() => setOpenNewExpense(true)}>
                      <Plus className="h-3.5 w-3.5" /> New Expense
                    </Button>
                  )}
                </div>
              </div>
              {expenses.length === 0 ? (
                <EmptyState
                  title="No expenses recorded yet"
                  description="Create your first expense voucher request to track approvals, Input VAT and operating costs."
                  action={canCreate ? <Button onClick={() => setOpenNewExpense(true)}><Plus className="h-4 w-4" /> New Expense</Button> : undefined}
                />
              ) : (
                <div className="rounded-lg border border-slate-200 bg-white overflow-x-auto">
                  <table className="w-full text-sm">
                    <thead className="bg-slate-50 border-b border-slate-200 text-xs text-slate-600">
                      <tr>
                        <th className="px-4 py-2.5 text-left">Voucher #</th>
                        <th className="px-4 py-2.5 text-left">Date</th>
                        <th className="px-4 py-2.5 text-left">Payee / Category</th>
                        <th className="px-4 py-2.5 text-right">VAT</th>
                        <th className="px-4 py-2.5 text-right">Total</th>
                        <th className="px-4 py-2.5 text-left">Status</th>
                        <th className="px-4 py-2.5 text-right">Actions</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-slate-100">
                      {expenses.map((exp) => (
                        <tr key={exp.id} className="hover:bg-slate-50/70">
                          <td className="px-4 py-3 font-mono text-xs text-slate-900 whitespace-nowrap">
                            {exp.expenseNumber}
                            {exp.journalEntryNumber && <span className="block text-[10px] text-slate-400">{exp.journalEntryNumber}</span>}
                          </td>
                          <td className="px-4 py-3 font-mono text-xs text-slate-600 whitespace-nowrap">{exp.expenseDate}</td>
                          <td className="px-4 py-3">
                            <p className="font-medium text-slate-900">{exp.payeeName}</p>
                            <p className="text-xs text-slate-500">{exp.categoryName} · {exp.description}</p>
                          </td>
                          <td className="px-4 py-3 text-right font-mono text-xs tabular-nums text-slate-600">{formatMoney(exp.taxAmount, currency)}</td>
                          <td className="px-4 py-3 text-right font-mono font-semibold tabular-nums text-slate-900">{formatMoney(exp.totalAmount, currency)}</td>
                          <td className="px-4 py-3"><StatusText status={exp.status} /></td>
                          <td className="px-4 py-3 text-right whitespace-nowrap space-x-1">
                            {canApprove && ['DRAFT', 'SUBMITTED'].includes(exp.status) && (
                              <>
                                <Button size="sm" variant="secondary" onClick={() => handleExpenseDecision(exp, 'approve')}>
                                  <Check className="h-3.5 w-3.5" /> Approve
                                </Button>
                                <Button size="sm" variant="ghost" onClick={() => handleExpenseDecision(exp, 'reject')}>
                                  <X className="h-3.5 w-3.5" /> Reject
                                </Button>
                              </>
                            )}
                            {canPay && exp.status === 'APPROVED' && (
                              <Button size="sm" onClick={() => setPayExpenseTarget(exp)}>
                                <Banknote className="h-3.5 w-3.5" /> Pay
                              </Button>
                            )}
                            {canReverse && exp.status === 'PAID' && (
                              <Button size="sm" variant="ghost" onClick={() => handleExpenseRefund(exp)}>
                                <RotateCcw className="h-3.5 w-3.5" /> Refund
                              </Button>
                            )}
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              )}
            </div>
          )}

          {/* ===================== 3. OTHER INCOME ===================== */}
          {tab === 'income' && (
            <div className="space-y-4">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <p className="text-xs text-slate-500">Record non-inventory income such as bank interest, rebates and commissions.</p>
                <div className="flex items-center gap-2">
                  {canManage && (
                    <Button size="sm" variant="secondary" onClick={() => setOpenNewCategory('INCOME')}>
                      <Plus className="h-3.5 w-3.5" /> Income Category
                    </Button>
                  )}
                  {canCreate && (
                    <Button size="sm" onClick={() => setOpenNewIncome(true)}>
                      <Plus className="h-3.5 w-3.5" /> Record Income
                    </Button>
                  )}
                </div>
              </div>
              {incomes.length === 0 ? (
                <EmptyState title="No other income receipts yet" description="Record bank interest, commissions or miscellaneous income to post straight to the ledger." />
              ) : (
                <div className="rounded-lg border border-slate-200 bg-white overflow-x-auto">
                  <table className="w-full text-sm">
                    <thead className="bg-slate-50 border-b border-slate-200 text-xs text-slate-600">
                      <tr>
                        <th className="px-4 py-2.5 text-left">Receipt #</th>
                        <th className="px-4 py-2.5 text-left">Date</th>
                        <th className="px-4 py-2.5 text-left">Payer / Category</th>
                        <th className="px-4 py-2.5 text-left">Deposit Account</th>
                        <th className="px-4 py-2.5 text-right">Output VAT</th>
                        <th className="px-4 py-2.5 text-right">Total</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-slate-100">
                      {incomes.map((i) => (
                        <tr key={i.id}>
                          <td className="px-4 py-3 font-mono text-xs text-slate-900">
                            {i.incomeNumber}
                            {i.journalEntryNumber && <span className="block text-[10px] text-slate-400">{i.journalEntryNumber}</span>}
                          </td>
                          <td className="px-4 py-3 font-mono text-xs text-slate-600">{i.incomeDate}</td>
                          <td className="px-4 py-3">
                            <p className="font-medium text-slate-900">{i.payerName}</p>
                            <p className="text-xs text-slate-500">{i.categoryName} · {i.description}</p>
                          </td>
                          <td className="px-4 py-3 text-xs text-slate-700">{i.depositAccountName}</td>
                          <td className="px-4 py-3 text-right font-mono text-xs tabular-nums">{formatMoney(i.taxAmount, currency)}</td>
                          <td className="px-4 py-3 text-right font-mono font-semibold tabular-nums">{formatMoney(i.totalAmount, currency)}</td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              )}
            </div>
          )}

          {/* ===================== 4. CASH & BANKING ===================== */}
          {tab === 'banking' && (
            <div className="space-y-6">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <h2 className="text-sm font-semibold text-slate-900 flex items-center gap-2"><Landmark className="h-4 w-4 text-slate-500" /> Bank, Cash & Mobile Money Accounts</h2>
                <div className="flex items-center gap-2">
                  {canManage && (
                    <Button size="sm" variant="secondary" onClick={() => setOpenNewBank(true)}>
                      <Plus className="h-3.5 w-3.5" /> Add Account
                    </Button>
                  )}
                  {canCreate && (
                    <Button size="sm" onClick={() => setOpenCashTx(true)}>
                      <ArrowLeftRight className="h-3.5 w-3.5" /> Deposit / Transfer
                    </Button>
                  )}
                </div>
              </div>

              <div className="grid grid-cols-1 md:grid-cols-3 gap-4">
                {bankAccounts.map((ba) => (
                  <div key={ba.id} className="rounded-lg border border-slate-200 bg-white p-4 space-y-2">
                    <div className="flex items-start justify-between gap-2">
                      <div>
                        <p className="text-xs font-mono text-slate-500">{ba.code} · {ba.accountType.replace(/_/g, ' ')}</p>
                        <h3 className="text-sm font-semibold text-slate-900">{ba.name}</h3>
                      </div>
                      <span className="text-[11px] font-mono text-slate-400">GL {ba.glCode}</span>
                    </div>
                    <p className="text-lg font-bold font-mono tabular-nums text-slate-900">{formatMoney(ba.bookBalance, ba.currency)}</p>
                    <p className="text-xs text-slate-500">{ba.institutionName || 'Internal'}{ba.accountNumber ? ` · ${ba.accountNumber}` : ''}</p>
                  </div>
                ))}
              </div>

              {/* Cash Book Register */}
              <div className="rounded-lg border border-slate-200 bg-white overflow-hidden">
                <div className="px-5 py-3.5 border-b border-slate-200 flex flex-wrap items-end justify-between gap-3">
                  <div>
                    <h3 className="text-sm font-semibold text-slate-900">Cash Book Register</h3>
                    <p className="text-xs text-slate-500">Opening: {formatMoney(cashBook?.openingBalance, currency)} · Closing: {formatMoney(cashBook?.closingBalance, currency)}</p>
                  </div>
                  <div className="flex flex-wrap items-end gap-2">
                    <Select value={cashBookBankId} onChange={(e) => setCashBookBankId(e.target.value)} className="w-48">
                      <option value="">All Cash & Bank Accounts</option>
                      {bankAccounts.map((b) => (
                        <option key={b.id} value={b.id}>{b.name}</option>
                      ))}
                    </Select>
                    <Button
                      size="sm"
                      variant="secondary"
                      onClick={() =>
                        exportToCsv(
                          'cash_book.csv',
                          ['Date', 'Entry #', 'Account', 'Description', 'Money In', 'Money Out', 'Balance'],
                          (cashBook?.entries ?? []).map((e) => [e.entryDate, e.entryNumber, `${e.accountCode} ${e.accountName}`, e.description, e.moneyIn, e.moneyOut, e.runningBalance]),
                        )
                      }
                    >
                      <FileSpreadsheet className="h-3.5 w-3.5" /> CSV
                    </Button>
                  </div>
                </div>
                <div className="overflow-x-auto">
                  <table className="w-full text-sm">
                    <thead className="bg-slate-50 border-b border-slate-200 text-xs text-slate-600">
                      <tr>
                        <th className="px-4 py-2.5 text-left">Date</th>
                        <th className="px-4 py-2.5 text-left">Entry #</th>
                        <th className="px-4 py-2.5 text-left">Account</th>
                        <th className="px-4 py-2.5 text-left">Description</th>
                        <th className="px-4 py-2.5 text-right">Money In</th>
                        <th className="px-4 py-2.5 text-right">Money Out</th>
                        <th className="px-4 py-2.5 text-right">Balance</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-slate-100">
                      {!cashBook || cashBook.entries.length === 0 ? (
                        <tr><td colSpan={7} className="px-4 py-6 text-center text-xs text-slate-400">No cash or bank ledger activity in selected range.</td></tr>
                      ) : (
                        cashBook.entries.map((e) => (
                          <tr key={e.id}>
                            <td className="px-4 py-2.5 font-mono text-xs text-slate-600 whitespace-nowrap">{e.entryDate}</td>
                            <td className="px-4 py-2.5 font-mono text-xs text-slate-900 whitespace-nowrap">{e.entryNumber}</td>
                            <td className="px-4 py-2.5 text-xs text-slate-600 whitespace-nowrap">{e.accountCode}</td>
                            <td className="px-4 py-2.5 text-slate-700">{e.description}</td>
                            <td className="px-4 py-2.5 text-right font-mono tabular-nums text-emerald-700">{Number(e.moneyIn) > 0 ? formatMoney(e.moneyIn, currency) : '—'}</td>
                            <td className="px-4 py-2.5 text-right font-mono tabular-nums text-red-700">{Number(e.moneyOut) > 0 ? formatMoney(e.moneyOut, currency) : '—'}</td>
                            <td className="px-4 py-2.5 text-right font-mono tabular-nums font-semibold">{formatMoney(e.runningBalance, currency)}</td>
                          </tr>
                        ))
                      )}
                    </tbody>
                  </table>
                </div>
              </div>

              {/* Recent Manual Cash/Bank Transfers */}
              {cashBankTxs.length > 0 && (
                <div className="rounded-lg border border-slate-200 bg-white overflow-x-auto">
                  <div className="px-5 py-3 border-b border-slate-200 text-xs font-semibold text-slate-700">Recent Deposits, Withdrawals & Transfers</div>
                  <table className="w-full text-sm">
                    <tbody className="divide-y divide-slate-100">
                      {cashBankTxs.slice(0, 15).map((t) => (
                        <tr key={t.id}>
                          <td className="px-4 py-2.5 font-mono text-xs text-slate-900">{t.txNumber}</td>
                          <td className="px-4 py-2.5 font-mono text-xs text-slate-600">{t.txDate}</td>
                          <td className="px-4 py-2.5 text-xs font-semibold text-slate-700">{t.txType.replace(/_/g, ' ')}</td>
                          <td className="px-4 py-2.5 text-xs text-slate-700">
                            {t.bankAccountName}{t.counterpartyName ? ` → ${t.counterpartyName}` : ''} · {t.description}
                          </td>
                          <td className="px-4 py-2.5 text-right font-mono font-semibold tabular-nums">{formatMoney(t.amount, currency)}</td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              )}
            </div>
          )}

          {/* ===================== 5. BANK RECONCILIATION ===================== */}
          {tab === 'reconciliation' && (
            <div className="space-y-6">
              <div className="rounded-lg border border-slate-200 bg-white p-5 space-y-4">
                <div className="flex flex-wrap items-end gap-3">
                  <Field label="Bank / Cash Account">
                    <Select value={reconBankId} onChange={(e) => setReconBankId(e.target.value)} className="w-60">
                      {bankAccounts.map((b) => (
                        <option key={b.id} value={b.id}>{b.name} ({b.glCode})</option>
                      ))}
                    </Select>
                  </Field>
                  <Field label="Statement Date">
                    <Input type="date" value={reconDate} onChange={(e) => setReconDate(e.target.value)} className="w-40" />
                  </Field>
                  <Field label="Statement Ending Balance">
                    <Input type="number" step="0.01" value={reconStatementBal} onChange={(e) => setReconStatementBal(e.target.value)} className="w-44 font-mono" />
                  </Field>
                  <Button variant="secondary" onClick={loadReconCandidates}>
                    <Scale className="h-4 w-4" /> Load Ledger Lines
                  </Button>
                </div>

                {reconLines.length > 0 && (
                  <>
                    <div className="grid grid-cols-2 sm:grid-cols-4 gap-3 text-xs bg-slate-50 border border-slate-200 rounded-lg p-3">
                      <div><span className="text-slate-500 block">GL Book Balance</span><span className="font-mono font-semibold">{formatMoney(reconBookBal, currency)}</span></div>
                      <div><span className="text-slate-500 block">Statement Balance</span><span className="font-mono font-semibold">{formatMoney(reconStatementBal, currency)}</span></div>
                      <div><span className="text-slate-500 block">Cleared Selection</span><span className="font-mono font-semibold">{formatMoney(clearedSum, currency)}</span></div>
                      <div><span className="text-slate-500 block">Difference</span><span className={`font-mono font-semibold ${Math.abs(reconDiff) < 0.005 ? 'text-emerald-700' : 'text-red-700'}`}>{formatMoney(reconDiff, currency)}</span></div>
                    </div>
                    <div className="max-h-80 overflow-y-auto border border-slate-200 rounded-lg">
                      <table className="w-full text-sm">
                        <thead className="bg-slate-50 border-b border-slate-200 text-xs text-slate-600 sticky top-0">
                          <tr>
                            <th className="px-3 py-2 text-left w-10">Clear</th>
                            <th className="px-3 py-2 text-left">Date</th>
                            <th className="px-3 py-2 text-left">Entry #</th>
                            <th className="px-3 py-2 text-left">Description</th>
                            <th className="px-3 py-2 text-right">Signed Amt</th>
                          </tr>
                        </thead>
                        <tbody className="divide-y divide-slate-100">
                          {reconLines.map((l) => {
                            const checked = selectedReconIds.has(l.journalEntryLineId);
                            return (
                              <tr key={l.journalEntryLineId} className={checked ? 'bg-emerald-50/40' : ''}>
                                <td className="px-3 py-2">
                                  <input
                                    type="checkbox"
                                    checked={checked}
                                    onChange={(e) => {
                                      const next = new Set(selectedReconIds);
                                      if (e.target.checked) next.add(l.journalEntryLineId);
                                      else next.delete(l.journalEntryLineId);
                                      setSelectedReconIds(next);
                                    }}
                                  />
                                </td>
                                <td className="px-3 py-2 font-mono text-xs">{l.entryDate}</td>
                                <td className="px-3 py-2 font-mono text-xs">{l.entryNumber}</td>
                                <td className="px-3 py-2 text-xs text-slate-700">{l.description}</td>
                                <td className="px-3 py-2 text-right font-mono text-xs tabular-nums">{formatMoney(l.amountSigned, currency)}</td>
                              </tr>
                            );
                          })}
                        </tbody>
                      </table>
                    </div>
                    {canApprove && (
                      <div className="flex justify-end gap-2">
                        <Button variant="secondary" disabled={reconSubmitting} onClick={() => submitReconciliation(false)}>Save Draft</Button>
                        <Button disabled={reconSubmitting || Math.abs(reconDiff) >= 0.005} onClick={() => submitReconciliation(true)}>Finalize Reconciliation</Button>
                      </div>
                    )}
                  </>
                )}
              </div>

              <div className="rounded-lg border border-slate-200 bg-white overflow-x-auto">
                <div className="px-5 py-3 border-b border-slate-200 text-xs font-semibold text-slate-700">Reconciliation History</div>
                <table className="w-full text-sm">
                  <thead className="bg-slate-50 border-b border-slate-200 text-xs text-slate-600">
                    <tr>
                      <th className="px-4 py-2.5 text-left">Recon #</th>
                      <th className="px-4 py-2.5 text-left">Account</th>
                      <th className="px-4 py-2.5 text-left">Statement Date</th>
                      <th className="px-4 py-2.5 text-right">Statement Bal</th>
                      <th className="px-4 py-2.5 text-right">Cleared Bal</th>
                      <th className="px-4 py-2.5 text-right">Diff</th>
                      <th className="px-4 py-2.5 text-left">Status</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-100">
                    {reconciliations.length === 0 ? (
                      <tr><td colSpan={7} className="px-4 py-6 text-center text-xs text-slate-400">No bank reconciliations saved yet.</td></tr>
                    ) : (
                      reconciliations.map((r) => (
                        <tr key={r.id}>
                          <td className="px-4 py-2.5 font-mono text-xs">{r.reconNumber}</td>
                          <td className="px-4 py-2.5 text-xs">{r.bankAccountName}</td>
                          <td className="px-4 py-2.5 font-mono text-xs">{r.statementDate}</td>
                          <td className="px-4 py-2.5 text-right font-mono tabular-nums">{formatMoney(r.statementBalance, currency)}</td>
                          <td className="px-4 py-2.5 text-right font-mono tabular-nums">{formatMoney(r.clearedBalance, currency)}</td>
                          <td className="px-4 py-2.5 text-right font-mono tabular-nums">{formatMoney(r.difference, currency)}</td>
                          <td className="px-4 py-2.5"><StatusText status={r.status} /></td>
                        </tr>
                      ))
                    )}
                  </tbody>
                </table>
              </div>
            </div>
          )}

          {/* ===================== 6. TAX & VAT ===================== */}
          {tab === 'tax' && (
            <div className="space-y-6">
              <div className="flex flex-wrap items-end justify-between gap-3 bg-white border border-slate-200 rounded-lg p-4">
                <div className="flex flex-wrap items-end gap-2">
                  <Field label="VAT Period Start"><Input type="date" value={vatFrom} onChange={(e) => setVatFrom(e.target.value)} className="w-40" /></Field>
                  <Field label="VAT Period End"><Input type="date" value={vatTo} onChange={(e) => setVatTo(e.target.value)} className="w-40" /></Field>
                  <Button size="sm" variant="secondary" onClick={loadTabData}>Refresh VAT</Button>
                </div>
                {canCreate && (
                  <Button size="sm" onClick={() => setOpenNewTaxFiling(true)}>
                    <Plus className="h-3.5 w-3.5" /> Prepare Tax Return
                  </Button>
                )}
              </div>

              {vatReport && (
                <div className="grid grid-cols-1 lg:grid-cols-2 gap-4">
                  <div className="rounded-lg border border-slate-200 bg-white overflow-hidden">
                    <div className="px-5 py-3 bg-slate-50 border-b border-slate-200 text-xs font-semibold text-slate-700">Subledger VAT Breakdown (Tanzania 18%)</div>
                    <table className="w-full text-sm">
                      <tbody className="divide-y divide-slate-100">
                        <tr><td className="px-5 py-2.5">Sales Invoices Output VAT</td><td className="px-5 py-2.5 text-right font-mono tabular-nums">{formatMoney(vatReport.subledger.salesOutputVat, currency)}</td></tr>
                        <tr><td className="px-5 py-2.5">Less: Sales Returns VAT</td><td className="px-5 py-2.5 text-right font-mono tabular-nums text-red-700">-{formatMoney(vatReport.subledger.salesReturnsVat, currency)}</td></tr>
                        <tr><td className="px-5 py-2.5">Plus: Other Income Output VAT</td><td className="px-5 py-2.5 text-right font-mono tabular-nums">{formatMoney(vatReport.subledger.otherIncomeVat, currency)}</td></tr>
                        <tr className="bg-slate-50 font-semibold"><td className="px-5 py-2.5">Net Output VAT</td><td className="px-5 py-2.5 text-right font-mono tabular-nums">{formatMoney(vatReport.subledger.outputTax, currency)}</td></tr>
                        <tr><td className="px-5 py-2.5">Supplier Invoices Input VAT</td><td className="px-5 py-2.5 text-right font-mono tabular-nums">{formatMoney(vatReport.subledger.purchasesInputVat, currency)}</td></tr>
                        <tr><td className="px-5 py-2.5">Less: Purchase Returns VAT</td><td className="px-5 py-2.5 text-right font-mono tabular-nums text-red-700">-{formatMoney(vatReport.subledger.purchaseReturnsVat, currency)}</td></tr>
                        <tr><td className="px-5 py-2.5">Plus: Paid Expenses Input VAT</td><td className="px-5 py-2.5 text-right font-mono tabular-nums">{formatMoney(vatReport.subledger.expensesInputVat, currency)}</td></tr>
                        <tr className="bg-slate-50 font-semibold"><td className="px-5 py-2.5">Net Input VAT</td><td className="px-5 py-2.5 text-right font-mono tabular-nums">{formatMoney(vatReport.subledger.inputTax, currency)}</td></tr>
                        <tr className="bg-[#112240]/5 font-bold"><td className="px-5 py-3">Net VAT Payable / (Credit)</td><td className="px-5 py-3 text-right font-mono tabular-nums">{formatMoney(vatReport.subledger.netTaxPayable, currency)}</td></tr>
                      </tbody>
                    </table>
                  </div>
                  <div className="rounded-lg border border-slate-200 bg-white overflow-hidden">
                    <div className="px-5 py-3 bg-slate-50 border-b border-slate-200 text-xs font-semibold text-slate-700">GL Control Account Reconciliation (1300 / 2100)</div>
                    <table className="w-full text-sm">
                      <tbody className="divide-y divide-slate-100">
                        <tr><td className="px-5 py-2.5">GL 2100 Output VAT (Period Movement)</td><td className="px-5 py-2.5 text-right font-mono tabular-nums">{formatMoney(vatReport.ledger.outputVatPeriod, currency)}</td></tr>
                        <tr><td className="px-5 py-2.5">Output VAT Variance (Subledger vs GL)</td><td className={`px-5 py-2.5 text-right font-mono tabular-nums ${Number(vatReport.ledger.outputVariance) === 0 ? 'text-emerald-700' : 'text-amber-700'}`}>{formatMoney(vatReport.ledger.outputVariance, currency)}</td></tr>
                        <tr><td className="px-5 py-2.5">GL 1300 Input VAT (Period Movement)</td><td className="px-5 py-2.5 text-right font-mono tabular-nums">{formatMoney(vatReport.ledger.inputVatPeriod, currency)}</td></tr>
                        <tr><td className="px-5 py-2.5">Input VAT Variance (Subledger vs GL)</td><td className={`px-5 py-2.5 text-right font-mono tabular-nums ${Number(vatReport.ledger.inputVariance) === 0 ? 'text-emerald-700' : 'text-amber-700'}`}>{formatMoney(vatReport.ledger.inputVariance, currency)}</td></tr>
                        <tr className="bg-slate-50"><td className="px-5 py-2.5">Cumulative GL 2100 Balance</td><td className="px-5 py-2.5 text-right font-mono tabular-nums">{formatMoney(vatReport.ledger.outputVatBalance, currency)}</td></tr>
                        <tr className="bg-slate-50"><td className="px-5 py-2.5">Cumulative GL 1300 Balance</td><td className="px-5 py-2.5 text-right font-mono tabular-nums">{formatMoney(vatReport.ledger.inputVatBalance, currency)}</td></tr>
                        <tr className="font-bold"><td className="px-5 py-3">Cumulative Net GL VAT Balance</td><td className="px-5 py-3 text-right font-mono tabular-nums">{formatMoney(vatReport.ledger.netVatBalance, currency)}</td></tr>
                      </tbody>
                    </table>
                  </div>
                </div>
              )}

              <div className="rounded-lg border border-slate-200 bg-white overflow-x-auto">
                <div className="px-5 py-3 border-b border-slate-200 text-xs font-semibold text-slate-700">Statutory Tax Filings</div>
                <table className="w-full text-sm">
                  <thead className="bg-slate-50 border-b border-slate-200 text-xs text-slate-600">
                    <tr>
                      <th className="px-4 py-2.5 text-left">Filing #</th>
                      <th className="px-4 py-2.5 text-left">Type</th>
                      <th className="px-4 py-2.5 text-left">Period</th>
                      <th className="px-4 py-2.5 text-right">Output Tax</th>
                      <th className="px-4 py-2.5 text-right">Input Tax</th>
                      <th className="px-4 py-2.5 text-right">Net Payable</th>
                      <th className="px-4 py-2.5 text-left">Status</th>
                      <th className="px-4 py-2.5 text-right">Actions</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-100">
                    {taxFilings.length === 0 ? (
                      <tr><td colSpan={8} className="px-4 py-6 text-center text-xs text-slate-400">No statutory returns prepared yet.</td></tr>
                    ) : (
                      taxFilings.map((f) => (
                        <tr key={f.id}>
                          <td className="px-4 py-2.5 font-mono text-xs">{f.filingNumber}</td>
                          <td className="px-4 py-2.5 text-xs font-semibold">{f.taxType}</td>
                          <td className="px-4 py-2.5 font-mono text-xs">{f.periodStart} → {f.periodEnd}</td>
                          <td className="px-4 py-2.5 text-right font-mono tabular-nums">{formatMoney(f.outputTax, currency)}</td>
                          <td className="px-4 py-2.5 text-right font-mono tabular-nums">{formatMoney(f.inputTax, currency)}</td>
                          <td className="px-4 py-2.5 text-right font-mono font-semibold tabular-nums">{formatMoney(f.netTaxPayable, currency)}</td>
                          <td className="px-4 py-2.5"><StatusText status={f.status} /></td>
                          <td className="px-4 py-2.5 text-right whitespace-nowrap space-x-1">
                            {canApprove && f.status === 'DRAFT' && (
                              <Button size="sm" variant="secondary" onClick={() => handleMarkFiled(f)}>Mark Filed</Button>
                            )}
                            {canPay && f.status !== 'PAID' && (
                              <Button size="sm" onClick={() => setSettleTaxTarget(f)}>Settle</Button>
                            )}
                          </td>
                        </tr>
                      ))
                    )}
                  </tbody>
                </table>
              </div>
            </div>
          )}

          {/* ===================== 7. OPENING BALANCES & YEAR-END ===================== */}
          {tab === 'opening_close' && (
            <div className="space-y-6">
              <div className="rounded-lg border border-slate-200 bg-white overflow-hidden">
                <div className="px-5 py-3.5 border-b border-slate-200 flex items-center justify-between">
                  <div>
                    <h3 className="text-sm font-semibold text-slate-900">Opening Balance Batches</h3>
                    <p className="text-xs text-slate-500">Controlled cut-over balances posted as audited GL journal entries.</p>
                  </div>
                  {canManage && (
                    <Button size="sm" onClick={() => setOpenOpeningBal(true)}>
                      <Plus className="h-3.5 w-3.5" /> Post Opening Balances
                    </Button>
                  )}
                </div>
                <table className="w-full text-sm">
                  <thead className="bg-slate-50 border-b border-slate-200 text-xs text-slate-600">
                    <tr>
                      <th className="px-4 py-2.5 text-left">Batch #</th>
                      <th className="px-4 py-2.5 text-left">As Of Date</th>
                      <th className="px-4 py-2.5 text-left">Description</th>
                      <th className="px-4 py-2.5 text-right">Total Debit</th>
                      <th className="px-4 py-2.5 text-right">Total Credit</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-100">
                    {obBatches.length === 0 ? (
                      <tr><td colSpan={5} className="px-4 py-6 text-center text-xs text-slate-400">No opening balance batches posted yet.</td></tr>
                    ) : (
                      obBatches.map((b) => (
                        <tr key={b.id}>
                          <td className="px-4 py-2.5 font-mono text-xs">{b.batchNumber}</td>
                          <td className="px-4 py-2.5 font-mono text-xs">{b.asOfDate}</td>
                          <td className="px-4 py-2.5 text-slate-700">{b.description}</td>
                          <td className="px-4 py-2.5 text-right font-mono tabular-nums">{formatMoney(b.totalDebit, currency)}</td>
                          <td className="px-4 py-2.5 text-right font-mono tabular-nums">{formatMoney(b.totalCredit, currency)}</td>
                        </tr>
                      ))
                    )}
                  </tbody>
                </table>
              </div>

              <div className="rounded-lg border border-slate-200 bg-white overflow-hidden">
                <div className="px-5 py-3.5 border-b border-slate-200">
                  <h3 className="text-sm font-semibold text-slate-900">Fiscal Year-End Closing</h3>
                  <p className="text-xs text-slate-500">Closes Revenue, COGS and Expense balances into Retained Earnings (3200) and locks all periods in the fiscal year.</p>
                </div>
                <table className="w-full text-sm">
                  <thead className="bg-slate-50 border-b border-slate-200 text-xs text-slate-600">
                    <tr>
                      <th className="px-4 py-2.5 text-left">Fiscal Year</th>
                      <th className="px-4 py-2.5 text-left">Date Range</th>
                      <th className="px-4 py-2.5 text-left">Status</th>
                      <th className="px-4 py-2.5 text-right">Action</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-100">
                    {fiscalYears.length === 0 ? (
                      <tr><td colSpan={4} className="px-4 py-6 text-center text-xs text-slate-400">Configure fiscal years under Configuration → Fiscal Periods.</td></tr>
                    ) : (
                      fiscalYears.map((fy) => (
                        <tr key={fy.id}>
                          <td className="px-4 py-3 font-medium text-slate-900">{fy.name}</td>
                          <td className="px-4 py-3 font-mono text-xs text-slate-600">{fy.startDate} → {fy.endDate}</td>
                          <td className="px-4 py-3"><StatusText status={fy.status} /></td>
                          <td className="px-4 py-3 text-right">
                            {canManage && fy.status === 'OPEN' && (
                              <Button size="sm" variant="secondary" onClick={() => setCloseFyTarget(fy)}>
                                <Lock className="h-3.5 w-3.5" /> Close Year
                              </Button>
                            )}
                          </td>
                        </tr>
                      ))
                    )}
                  </tbody>
                </table>
              </div>
            </div>
          )}
        </>
      )}

      {/* Modals */}
      <NewBankAccountModal open={openNewBank} businessId={businessId} glAccounts={glAccounts} onClose={() => setOpenNewBank(false)} onSaved={refreshAll} onNotify={onNotify} />
      <CashBankTxModal open={openCashTx} businessId={businessId} bankAccounts={bankAccounts} glAccounts={glAccounts} onClose={() => setOpenCashTx(false)} onSaved={refreshAll} onNotify={onNotify} />
      <NewCategoryModal open={Boolean(openNewCategory)} businessId={businessId} glAccounts={glAccounts} taxCodes={taxCodes} defaultType={openNewCategory ?? 'EXPENSE'} onClose={() => setOpenNewCategory(null)} onSaved={refreshAll} onNotify={onNotify} />
      <NewExpenseModal open={openNewExpense} businessId={businessId} categories={categories} taxCodes={taxCodes} onClose={() => setOpenNewExpense(false)} onSaved={refreshAll} onNotify={onNotify} />
      <PayExpenseModal expense={payExpenseTarget} businessId={businessId} currency={currency} bankAccounts={bankAccounts} onClose={() => setPayExpenseTarget(null)} onSaved={refreshAll} onNotify={onNotify} />
      <NewOtherIncomeModal open={openNewIncome} businessId={businessId} categories={categories} bankAccounts={bankAccounts} taxCodes={taxCodes} onClose={() => setOpenNewIncome(false)} onSaved={refreshAll} onNotify={onNotify} />
      <NewTaxFilingModal open={openNewTaxFiling} businessId={businessId} defaultStart={vatFrom} defaultEnd={vatTo} onClose={() => setOpenNewTaxFiling(false)} onSaved={loadTabData} onNotify={onNotify} />
      <SettleTaxFilingModal filing={settleTaxTarget} businessId={businessId} currency={currency} bankAccounts={bankAccounts} onClose={() => setSettleTaxTarget(null)} onSaved={refreshAll} onNotify={onNotify} />
      <OpeningBalanceModal open={openOpeningBal} businessId={businessId} glAccounts={glAccounts} onClose={() => setOpenOpeningBal(false)} onSaved={refreshAll} onNotify={onNotify} />
      <ConfirmDialog
        open={Boolean(closeFyTarget)}
        title={`Close Fiscal Year ${closeFyTarget?.name ?? ''}`}
        message="This will post a year-end closing journal transferring net Revenue, COGS and Expenses to 3200 Retained Earnings and lock all accounting periods in this fiscal year. This cannot be silently undone."
        confirmLabel="Close & Lock Fiscal Year"
        danger
        loading={closeFyLoading}
        onConfirm={handleCloseFiscalYear}
        onCancel={() => setCloseFyTarget(null)}
      />
    </div>
  );
}
