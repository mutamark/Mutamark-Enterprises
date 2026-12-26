import { useCallback, useEffect, useState } from 'react';
import { CheckCircle2, Download, Eye, PackageCheck, Plus, XCircle } from 'lucide-react';
import { apiRequest, exportToCsv, formatMoney } from '../../lib/api.ts';
import type { TaxCode, Warehouse } from '../../types/erp.ts';
import {
  Button,
  EmptyState,
  Field,
  Input,
  SectionHeader,
  SkeletonRows,
} from '../ui/Primitives.tsx';
import {
  NewGrnModal,
  NewPaymentModal,
  NewPoModal,
  NewPrModal,
  NewReturnModal,
  NewRfqModal,
  NewSupplierInvoiceModal,
  RfqCompareModal,
  type SimpleContact,
  type SimplePaymentAccount,
  type SimpleProduct,
} from './procurement/ProcurementModals.tsx';

type ProcTab = 'prs' | 'rfqs' | 'pos' | 'grns' | 'invoices' | 'payments' | 'reports';

interface SummaryStats {
  pending_prs: number;
  open_rfqs: number;
  open_pos: number;
  total_payables: string;
  overdue_payables: string;
  month_purchases: string;
}

interface AgingRow {
  supplier_id: string;
  supplier_name: string;
  current_due: string;
  days_1_30: string;
  days_31_60: string;
  days_over_60: string;
  total_due: string;
}

interface RatingRow {
  supplier_id: string;
  supplier_name: string;
  rating_count: number;
  avg_on_time: string;
  avg_quality: string;
  avg_overall: string;
}

interface ProcPolicy {
  minQuotationsRequired: number;
  approvalThresholdLevel1: string;
  approvalThresholdLevel2: string;
  threeWayMatchTolerancePercent: string;
  requirePoForGrn: boolean;
  requireQuotationComparison: boolean;
}

export function ProcurementView({
  businessId,
  currency,
  canCreate,
  canApprove,
  canPay,
  onNotify,
  onOpenJournal,
}: {
  businessId: string;
  currency: string;
  canCreate: boolean;
  canApprove: boolean;
  canPay: boolean;
  onNotify: (type: 'success' | 'error', msg: string) => void;
  onOpenJournal: () => void;
}) {
  const [tab, setTab] = useState<ProcTab>('pos');
  const [loading, setLoading] = useState(true);
  const [summary, setSummary] = useState<SummaryStats | null>(null);
  const [aging, setAging] = useState<AgingRow[]>([]);
  const [ratings, setRatings] = useState<RatingRow[]>([]);

  const [prs, setPrs] = useState<Array<Record<string, unknown>>>([]);
  const [rfqs, setRfqs] = useState<Array<Record<string, unknown>>>([]);
  const [pos, setPos] = useState<Array<Record<string, unknown>>>([]);
  const [grns, setGrns] = useState<Array<Record<string, unknown>>>([]);
  const [invoices, setInvoices] = useState<Array<Record<string, unknown>>>([]);
  const [returns, setReturns] = useState<Array<Record<string, unknown>>>([]);
  const [payments, setPayments] = useState<Array<Record<string, unknown>>>([]);
  const [paymentAccounts, setPaymentAccounts] = useState<SimplePaymentAccount[]>([]);

  const [suppliers, setSuppliers] = useState<SimpleContact[]>([]);
  const [warehouses, setWarehouses] = useState<Warehouse[]>([]);
  const [products, setProducts] = useState<SimpleProduct[]>([]);
  const [taxCodes, setTaxCodes] = useState<TaxCode[]>([]);
  const [policy, setPolicy] = useState<ProcPolicy | null>(null);
  const [savingPolicy, setSavingPolicy] = useState(false);

  // Modals
  const [prModal, setPrModal] = useState(false);
  const [rfqModal, setRfqModal] = useState(false);
  const [compareRfqId, setCompareRfqId] = useState<string | null>(null);
  const [poModal, setPoModal] = useState(false);
  const [grnModal, setGrnModal] = useState(false);
  const [grnInitialPo, setGrnInitialPo] = useState<string | null>(null);
  const [invModal, setInvModal] = useState(false);
  const [retModal, setRetModal] = useState(false);
  const [payModal, setPayModal] = useState(false);

  const loadAll = useCallback(async () => {
    setLoading(true);
    try {
      const [sumRes, prRes, rfqRes, poRes, grnRes, invRes, retRes, payRes, supRes, whRes, prodRes, taxRes, polRes] =
        await Promise.all([
          apiRequest<{ summary: SummaryStats; aging: AgingRow[]; supplierRatings: RatingRow[] }>(`/api/v1/businesses/${businessId}/procurement/summary`),
          apiRequest<{ requisitions: Array<Record<string, unknown>> }>(`/api/v1/businesses/${businessId}/procurement/requisitions`),
          apiRequest<{ rfqs: Array<Record<string, unknown>> }>(`/api/v1/businesses/${businessId}/procurement/rfqs`),
          apiRequest<{ purchaseOrders: Array<Record<string, unknown>> }>(`/api/v1/businesses/${businessId}/procurement/purchase-orders`),
          apiRequest<{ grns: Array<Record<string, unknown>> }>(`/api/v1/businesses/${businessId}/procurement/grns`),
          apiRequest<{ invoices: Array<Record<string, unknown>> }>(`/api/v1/businesses/${businessId}/procurement/invoices`),
          apiRequest<{ returns: Array<Record<string, unknown>> }>(`/api/v1/businesses/${businessId}/procurement/returns`),
          apiRequest<{ payments: Array<Record<string, unknown>>; paymentAccounts: SimplePaymentAccount[] }>(`/api/v1/businesses/${businessId}/procurement/payments`),
          apiRequest<{ contacts: SimpleContact[] }>(`/api/v1/businesses/${businessId}/contacts`),
          apiRequest<{ warehouses: Warehouse[] }>(`/api/v1/businesses/${businessId}/warehouses`),
          apiRequest<{ products: SimpleProduct[] }>(`/api/v1/businesses/${businessId}/products`),
          apiRequest<{ taxCodes: TaxCode[] }>(`/api/v1/businesses/${businessId}/tax-codes`),
          apiRequest<{ policy: ProcPolicy }>(`/api/v1/businesses/${businessId}/procurement/policy`),
        ]);
      setSummary(sumRes.summary);
      setAging(sumRes.aging);
      setRatings(sumRes.supplierRatings);
      setPrs(prRes.requisitions);
      setRfqs(rfqRes.rfqs);
      setPos(poRes.purchaseOrders);
      setGrns(grnRes.grns);
      setInvoices(invRes.invoices);
      setReturns(retRes.returns);
      setPayments(payRes.payments);
      setPaymentAccounts(payRes.paymentAccounts);
      setSuppliers(supRes.contacts.filter((c) => c.contactType === 'SUPPLIER' || c.contactType === 'BOTH'));
      setWarehouses(whRes.warehouses);
      setProducts(prodRes.products);
      setTaxCodes(taxRes.taxCodes);
      setPolicy(polRes.policy);
    } catch (err) {
      onNotify('error', err instanceof Error ? err.message : 'Unable to load procurement data.');
    } finally {
      setLoading(false);
    }
  }, [businessId, onNotify]);

  useEffect(() => {
    void loadAll();
  }, [loadAll]);

  const actOnPr = async (id: string, action: 'APPROVE' | 'REJECT' | 'SUBMIT') => {
    try {
      await apiRequest(`/api/v1/businesses/${businessId}/procurement/requisitions/${id}/action`, {
        method: 'POST',
        body: JSON.stringify({ action }),
      });
      onNotify('success', `Requisition ${action.toLowerCase()}d.`);
      void loadAll();
    } catch (err) {
      onNotify('error', err instanceof Error ? err.message : 'Action failed.');
    }
  };

  const actOnPo = async (id: string, action: 'APPROVE' | 'CANCEL' | 'CLOSE') => {
    try {
      await apiRequest(`/api/v1/businesses/${businessId}/procurement/purchase-orders/${id}/action`, {
        method: 'POST',
        body: JSON.stringify({ action }),
      });
      onNotify('success', `Purchase order ${action.toLowerCase()}d.`);
      void loadAll();
    } catch (err) {
      onNotify('error', err instanceof Error ? err.message : 'Action failed.');
    }
  };

  const savePolicy = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!policy) return;
    setSavingPolicy(true);
    try {
      await apiRequest(`/api/v1/businesses/${businessId}/procurement/policy`, {
        method: 'PUT',
        body: JSON.stringify({
          minQuotationsRequired: Number(policy.minQuotationsRequired),
          approvalThresholdLevel1: policy.approvalThresholdLevel1,
          approvalThresholdLevel2: policy.approvalThresholdLevel2,
          threeWayMatchTolerancePercent: policy.threeWayMatchTolerancePercent,
          requirePoForGrn: policy.requirePoForGrn,
          requireQuotationComparison: policy.requireQuotationComparison,
        }),
      });
      onNotify('success', 'Procurement policy updated.');
    } catch (err) {
      onNotify('error', err instanceof Error ? err.message : 'Unable to save policy.');
    } finally {
      setSavingPolicy(false);
    }
  };

  const openPos = pos
    .filter((p) => ['APPROVED', 'PARTIALLY_RECEIVED'].includes(String(p['status'])))
    .map((p) => ({
      id: String(p['id']),
      po_number: String(p['po_number']),
      supplier_id: String(p['supplier_id']),
      supplier_name: String(p['supplier_name']),
      warehouse_id: String(p['warehouse_id']),
    }));

  const grnOptions = grns.map((g) => ({
    id: String(g['id']),
    grn_number: String(g['grn_number']),
    supplier_id: String(g['supplier_id']),
    supplier_name: String(g['supplier_name']),
    purchase_order_id: g['purchase_order_id'] ? String(g['purchase_order_id']) : null,
  }));

  const openInvoices = invoices
    .filter((i) => Number(i['balance_due']) > 0)
    .map((i) => ({
      id: String(i['id']),
      invoice_number: String(i['invoice_number']),
      supplier_invoice_ref: String(i['supplier_invoice_ref']),
      supplier_id: String(i['supplier_id']),
      due_date: String(i['due_date']),
      balance_due: String(i['balance_due']),
    }));

  const tabs: Array<{ id: ProcTab; label: string }> = [
    { id: 'prs', label: `Requisitions (${prs.length})` },
    { id: 'rfqs', label: `RFQs & Quotes (${rfqs.length})` },
    { id: 'pos', label: `Purchase Orders (${pos.length})` },
    { id: 'grns', label: `GRNs (${grns.length})` },
    { id: 'invoices', label: `Invoices (${invoices.length})` },
    { id: 'payments', label: `Payments & Returns` },
    { id: 'reports', label: 'Aging & Policy' },
  ];

  return (
    <div className="space-y-6">
      <SectionHeader
        title="Procurement & Purchasing"
        subtitle="End-to-end PR, RFQ comparison, PO approval, Goods Received Notes, 3-Way Matching, debit notes, and supplier payments."
        actions={
          <div className="flex flex-wrap gap-2">
            {canCreate && (
              <>
                <Button variant="secondary" size="sm" onClick={() => setPrModal(true)}><Plus className="h-3.5 w-3.5" /> New PR</Button>
                <Button variant="secondary" size="sm" onClick={() => setRfqModal(true)}><Plus className="h-3.5 w-3.5" /> New RFQ</Button>
                <Button size="sm" onClick={() => setPoModal(true)}><Plus className="h-3.5 w-3.5" /> New PO</Button>
              </>
            )}
          </div>
        }
      />

      {/* Executive KPI Strip */}
      <div className="grid grid-cols-2 lg:grid-cols-5 gap-3">
        {[
          { label: 'Pending PR Approvals', value: String(summary?.pending_prs ?? 0), sub: 'Awaiting sign-off' },
          { label: 'Open RFQs', value: String(summary?.open_rfqs ?? 0), sub: 'Collecting quotes' },
          { label: 'Open Purchase Orders', value: String(summary?.open_pos ?? 0), sub: 'Ready for GRN' },
          { label: 'Total Payables (AP)', value: formatMoney(summary?.total_payables ?? 0, currency), sub: 'Unpaid invoices' },
          { label: 'Overdue Payables', value: formatMoney(summary?.overdue_payables ?? 0, currency), sub: 'Past due date' },
        ].map((kpi) => (
          <div key={kpi.label} className="rounded-lg border border-slate-200 bg-white px-4 py-3">
            <p className="text-[11px] font-medium text-slate-500">{kpi.label}</p>
            <p className="text-base font-semibold text-slate-900 tabular-nums mt-0.5 truncate">{kpi.value}</p>
            <p className="text-[11px] text-slate-400 mt-0.5">{kpi.sub}</p>
          </div>
        ))}
      </div>

      {/* Tab Bar */}
      <div className="border-b border-slate-200 flex gap-5 overflow-x-auto">
        {tabs.map((t) => (
          <button
            key={t.id}
            type="button"
            onClick={() => setTab(t.id)}
            className={`pb-2.5 text-xs font-medium whitespace-nowrap border-b-2 transition-colors cursor-pointer ${
              tab === t.id ? 'border-[#1d63b8] text-[#1d63b8]' : 'border-transparent text-slate-500 hover:text-slate-900'
            }`}
          >
            {t.label}
          </button>
        ))}
      </div>

      {/* Content */}
      <div className="rounded-lg border border-slate-200 bg-white overflow-hidden">
        {loading ? (
          <div className="p-4"><SkeletonRows rows={5} cols={6} /></div>
        ) : tab === 'prs' ? (
          prs.length === 0 ? (
            <EmptyState title="No purchase requisitions" description="Create a requisition to initiate departmental purchasing requests." />
          ) : (
            <div className="overflow-x-auto">
              <table className="w-full text-xs">
                <thead className="bg-slate-50 border-b border-slate-200 text-slate-600">
                  <tr>
                    <th className="text-left px-4 py-2.5 font-medium">PR Number</th>
                    <th className="text-left px-4 py-2.5 font-medium">Date</th>
                    <th className="text-left px-4 py-2.5 font-medium">Warehouse</th>
                    <th className="text-left px-4 py-2.5 font-medium">Priority</th>
                    <th className="text-right px-4 py-2.5 font-medium">Estimated Total</th>
                    <th className="text-left px-4 py-2.5 font-medium">Status</th>
                    <th className="text-right px-4 py-2.5 font-medium">Actions</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100">
                  {prs.map((r) => (
                    <tr key={String(r['id'])} className="hover:bg-slate-50/70">
                      <td className="px-4 py-2.5 font-mono font-medium text-slate-900">{String(r['pr_number'])}</td>
                      <td className="px-4 py-2.5 tabular-nums text-slate-600">{String(r['requisition_date'])}</td>
                      <td className="px-4 py-2.5 text-slate-700">{String(r['warehouse_name'])}</td>
                      <td className="px-4 py-2.5 text-slate-600">{String(r['priority'])}</td>
                      <td className="px-4 py-2.5 text-right tabular-nums text-slate-900">{formatMoney(String(r['total_estimated']), currency)}</td>
                      <td className="px-4 py-2.5 text-slate-700">
                        {String(r['status']).replace('_', ' ')} · L{String(r['approval_level_required'])}
                      </td>
                      <td className="px-4 py-2.5 text-right space-x-1.5 whitespace-nowrap">
                        {r['status'] === 'DRAFT' && canCreate && (
                          <Button size="sm" variant="secondary" onClick={() => actOnPr(String(r['id']), 'SUBMIT')}>Submit</Button>
                        )}
                        {['SUBMITTED', 'APPROVED_L1'].includes(String(r['status'])) && canApprove && (
                          <>
                            <Button size="sm" variant="secondary" onClick={() => actOnPr(String(r['id']), 'APPROVE')}>
                              <CheckCircle2 className="h-3.5 w-3.5" /> Approve
                            </Button>
                            <Button size="sm" variant="secondary" onClick={() => actOnPr(String(r['id']), 'REJECT')}>
                              <XCircle className="h-3.5 w-3.5" /> Reject
                            </Button>
                          </>
                        )}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )
        ) : tab === 'rfqs' ? (
          rfqs.length === 0 ? (
            <EmptyState title="No RFQs issued" description="Issue a Request for Quotation to invite suppliers and compare bids side by side." />
          ) : (
            <div className="overflow-x-auto">
              <table className="w-full text-xs">
                <thead className="bg-slate-50 border-b border-slate-200 text-slate-600">
                  <tr>
                    <th className="text-left px-4 py-2.5 font-medium">RFQ Number</th>
                    <th className="text-left px-4 py-2.5 font-medium">Title</th>
                    <th className="text-left px-4 py-2.5 font-medium">Issue Date</th>
                    <th className="text-right px-4 py-2.5 font-medium">Suppliers</th>
                    <th className="text-right px-4 py-2.5 font-medium">Quotes</th>
                    <th className="text-left px-4 py-2.5 font-medium">Status</th>
                    <th className="text-right px-4 py-2.5 font-medium">Actions</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100">
                  {rfqs.map((r) => (
                    <tr key={String(r['id'])} className="hover:bg-slate-50/70">
                      <td className="px-4 py-2.5 font-mono font-medium text-slate-900">{String(r['rfq_number'])}</td>
                      <td className="px-4 py-2.5 text-slate-800">{String(r['title'])}</td>
                      <td className="px-4 py-2.5 tabular-nums text-slate-600">{String(r['issue_date'])}</td>
                      <td className="px-4 py-2.5 text-right tabular-nums text-slate-600">{String(r['supplier_count'])}</td>
                      <td className="px-4 py-2.5 text-right tabular-nums text-slate-600">{String(r['quote_count'])}</td>
                      <td className="px-4 py-2.5 text-slate-700">{String(r['status'])}</td>
                      <td className="px-4 py-2.5 text-right">
                        <Button size="sm" variant="secondary" onClick={() => setCompareRfqId(String(r['id']))}>
                          <Eye className="h-3.5 w-3.5" /> Compare & Award
                        </Button>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )
        ) : tab === 'pos' ? (
          pos.length === 0 ? (
            <EmptyState title="No purchase orders" description="Create a Purchase Order directly or award a supplier quotation from an RFQ." />
          ) : (
            <div className="overflow-x-auto">
              <table className="w-full text-xs">
                <thead className="bg-slate-50 border-b border-slate-200 text-slate-600">
                  <tr>
                    <th className="text-left px-4 py-2.5 font-medium">PO Number</th>
                    <th className="text-left px-4 py-2.5 font-medium">Supplier</th>
                    <th className="text-left px-4 py-2.5 font-medium">Warehouse</th>
                    <th className="text-left px-4 py-2.5 font-medium">Order Date</th>
                    <th className="text-right px-4 py-2.5 font-medium">Total</th>
                    <th className="text-left px-4 py-2.5 font-medium">Status</th>
                    <th className="text-right px-4 py-2.5 font-medium">Actions</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100">
                  {pos.map((p) => (
                    <tr key={String(p['id'])} className="hover:bg-slate-50/70">
                      <td className="px-4 py-2.5 font-mono font-medium text-slate-900">{String(p['po_number'])}</td>
                      <td className="px-4 py-2.5 text-slate-800">{String(p['supplier_name'])}</td>
                      <td className="px-4 py-2.5 text-slate-600">{String(p['warehouse_name'])}</td>
                      <td className="px-4 py-2.5 tabular-nums text-slate-600">{String(p['order_date'])}</td>
                      <td className="px-4 py-2.5 text-right tabular-nums text-slate-900">{formatMoney(String(p['total_amount']), currency)}</td>
                      <td className="px-4 py-2.5 text-slate-700">{String(p['status']).replace('_', ' ')}</td>
                      <td className="px-4 py-2.5 text-right space-x-1.5 whitespace-nowrap">
                        {p['status'] === 'DRAFT' && canApprove && (
                          <Button size="sm" variant="secondary" onClick={() => actOnPo(String(p['id']), 'APPROVE')}>Approve</Button>
                        )}
                        {['APPROVED', 'PARTIALLY_RECEIVED'].includes(String(p['status'])) && canCreate && (
                          <Button size="sm" variant="secondary" onClick={() => { setGrnInitialPo(String(p['id'])); setGrnModal(true); }}>
                            <PackageCheck className="h-3.5 w-3.5" /> Receive GRN
                          </Button>
                        )}
                        {['DRAFT', 'APPROVED'].includes(String(p['status'])) && canApprove && (
                          <Button size="sm" variant="secondary" onClick={() => actOnPo(String(p['id']), 'CANCEL')}>Cancel</Button>
                        )}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )
        ) : tab === 'grns' ? (
          <div>
            <div className="flex items-center justify-between px-4 py-3 border-b border-slate-200 bg-slate-50/50">
              <span className="text-xs text-slate-600">Posting a GRN adds FIFO stock layers and posts Dr Inventory / Cr GRNI Clearing automatically.</span>
              {canCreate && (
                <Button size="sm" onClick={() => { setGrnInitialPo(null); setGrnModal(true); }}>
                  <Plus className="h-3.5 w-3.5" /> Direct GRN
                </Button>
              )}
            </div>
            {grns.length === 0 ? (
              <EmptyState title="No goods received notes" description="Receive goods against an approved PO or post a direct GRN." />
            ) : (
              <div className="overflow-x-auto">
                <table className="w-full text-xs">
                  <thead className="bg-slate-50 border-b border-slate-200 text-slate-600">
                    <tr>
                      <th className="text-left px-4 py-2.5 font-medium">GRN Number</th>
                      <th className="text-left px-4 py-2.5 font-medium">Supplier</th>
                      <th className="text-left px-4 py-2.5 font-medium">PO Ref</th>
                      <th className="text-left px-4 py-2.5 font-medium">Received</th>
                      <th className="text-right px-4 py-2.5 font-medium">Value</th>
                      <th className="text-left px-4 py-2.5 font-medium">Status</th>
                      <th className="text-right px-4 py-2.5 font-medium">GL</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-100">
                    {grns.map((g) => (
                      <tr key={String(g['id'])}>
                        <td className="px-4 py-2.5 font-mono font-medium text-slate-900">{String(g['grn_number'])}</td>
                        <td className="px-4 py-2.5 text-slate-800">{String(g['supplier_name'])}</td>
                        <td className="px-4 py-2.5 font-mono text-slate-500">{g['po_number'] ? String(g['po_number']) : 'Direct'}</td>
                        <td className="px-4 py-2.5 tabular-nums text-slate-600">{String(g['received_date'])}</td>
                        <td className="px-4 py-2.5 text-right tabular-nums text-slate-900">{formatMoney(String(g['subtotal_value']), currency)}</td>
                        <td className="px-4 py-2.5 text-slate-700">{String(g['status'])}</td>
                        <td className="px-4 py-2.5 text-right">
                          <button type="button" onClick={onOpenJournal} className="text-[#1d63b8] hover:underline cursor-pointer">View GL</button>
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
          </div>
        ) : tab === 'invoices' ? (
          <div>
            <div className="flex items-center justify-between px-4 py-3 border-b border-slate-200 bg-slate-50/50 gap-2 flex-wrap">
              <span className="text-xs text-slate-600">Link to a GRN to enforce 3-Way Matching (PO vs GRN vs Invoice) and clear GRNI to Accounts Payable.</span>
              <div className="flex gap-2">
                <Button
                  size="sm"
                  variant="secondary"
                  onClick={() =>
                    exportToCsv(
                      'supplier-invoices.csv',
                      ['Invoice #', 'Supplier', 'Supplier Ref', 'Due Date', '3-Way Match', 'Total', 'Balance Due', 'Status'],
                      invoices.map((i) => [
                        String(i['invoice_number'] ?? ''),
                        String(i['supplier_name'] ?? ''),
                        String(i['supplier_invoice_ref'] ?? ''),
                        String(i['due_date'] ?? ''),
                        String(i['match_status'] ?? ''),
                        String(i['total_amount'] ?? ''),
                        String(i['balance_due'] ?? ''),
                        String(i['status'] ?? ''),
                      ]),
                    )
                  }
                >
                  <Download className="h-3.5 w-3.5" /> CSV
                </Button>
                {canCreate && (
                  <Button size="sm" onClick={() => setInvModal(true)}><Plus className="h-3.5 w-3.5" /> Post Supplier Invoice</Button>
                )}
              </div>
            </div>
            {invoices.length === 0 ? (
              <EmptyState title="No supplier invoices" description="Post a supplier invoice against a GRN or record a direct service bill." />
            ) : (
              <div className="overflow-x-auto">
                <table className="w-full text-xs">
                  <thead className="bg-slate-50 border-b border-slate-200 text-slate-600">
                    <tr>
                      <th className="text-left px-4 py-2.5 font-medium">Invoice #</th>
                      <th className="text-left px-4 py-2.5 font-medium">Supplier / Ref</th>
                      <th className="text-left px-4 py-2.5 font-medium">Due Date</th>
                      <th className="text-left px-4 py-2.5 font-medium">3-Way Match</th>
                      <th className="text-right px-4 py-2.5 font-medium">Total</th>
                      <th className="text-right px-4 py-2.5 font-medium">Balance Due</th>
                      <th className="text-left px-4 py-2.5 font-medium">Status</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-100">
                    {invoices.map((i) => (
                      <tr key={String(i['id'])}>
                        <td className="px-4 py-2.5 font-mono font-medium text-slate-900">{String(i['invoice_number'])}</td>
                        <td className="px-4 py-2.5 text-slate-800">
                          <div>{String(i['supplier_name'])}</div>
                          <div className="text-[11px] font-mono text-slate-400">{String(i['supplier_invoice_ref'])}</div>
                        </td>
                        <td className="px-4 py-2.5 tabular-nums text-slate-600">{String(i['due_date'])}</td>
                        <td className={`px-4 py-2.5 font-medium ${String(i['match_status']) === 'MATCHED' ? 'text-emerald-700' : String(i['match_status']) === 'DIRECT' ? 'text-slate-600' : 'text-amber-700'}`}>
                          {String(i['match_status'])}
                        </td>
                        <td className="px-4 py-2.5 text-right tabular-nums text-slate-900">{formatMoney(String(i['total_amount']), currency)}</td>
                        <td className="px-4 py-2.5 text-right tabular-nums font-medium text-slate-900">{formatMoney(String(i['balance_due']), currency)}</td>
                        <td className="px-4 py-2.5 text-slate-700">{String(i['status']).replace('_', ' ')}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
          </div>
        ) : tab === 'payments' ? (
          <div className="divide-y divide-slate-200">
            <div className="p-4 space-y-3">
              <div className="flex items-center justify-between">
                <h3 className="text-sm font-semibold text-slate-900">Supplier Payment Vouchers</h3>
                {canPay && (
                  <Button size="sm" onClick={() => setPayModal(true)}><Plus className="h-3.5 w-3.5" /> Record Payment</Button>
                )}
              </div>
              {payments.length === 0 ? (
                <p className="text-xs text-slate-400 py-4">No supplier payments recorded yet.</p>
              ) : (
                <div className="overflow-x-auto border border-slate-200 rounded-lg">
                  <table className="w-full text-xs">
                    <thead className="bg-slate-50 border-b border-slate-200 text-slate-600">
                      <tr>
                        <th className="text-left px-4 py-2 font-medium">Voucher #</th>
                        <th className="text-left px-4 py-2 font-medium">Supplier</th>
                        <th className="text-left px-4 py-2 font-medium">Date</th>
                        <th className="text-left px-4 py-2 font-medium">Method / Account</th>
                        <th className="text-right px-4 py-2 font-medium">Amount</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-slate-100">
                      {payments.map((p) => (
                        <tr key={String(p['id'])}>
                          <td className="px-4 py-2 font-mono font-medium text-slate-900">{String(p['payment_number'])}</td>
                          <td className="px-4 py-2 text-slate-800">{String(p['supplier_name'])}</td>
                          <td className="px-4 py-2 tabular-nums text-slate-600">{String(p['payment_date'])}</td>
                          <td className="px-4 py-2 text-slate-600">{String(p['payment_method']).replace('_', ' ')} · {String(p['account_name'])}</td>
                          <td className="px-4 py-2 text-right tabular-nums font-medium text-slate-900">{formatMoney(String(p['amount']), currency)}</td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              )}
            </div>

            <div className="p-4 space-y-3">
              <div className="flex items-center justify-between">
                <h3 className="text-sm font-semibold text-slate-900">Purchase Returns & Debit Notes</h3>
                {canCreate && (
                  <Button size="sm" variant="secondary" onClick={() => setRetModal(true)}><Plus className="h-3.5 w-3.5" /> New Debit Note</Button>
                )}
              </div>
              {returns.length === 0 ? (
                <p className="text-xs text-slate-400 py-4">No purchase returns recorded yet.</p>
              ) : (
                <div className="overflow-x-auto border border-slate-200 rounded-lg">
                  <table className="w-full text-xs">
                    <thead className="bg-slate-50 border-b border-slate-200 text-slate-600">
                      <tr>
                        <th className="text-left px-4 py-2 font-medium">Debit Note #</th>
                        <th className="text-left px-4 py-2 font-medium">Supplier</th>
                        <th className="text-left px-4 py-2 font-medium">Date</th>
                        <th className="text-left px-4 py-2 font-medium">Reason</th>
                        <th className="text-right px-4 py-2 font-medium">Amount</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-slate-100">
                      {returns.map((r) => (
                        <tr key={String(r['id'])}>
                          <td className="px-4 py-2 font-mono font-medium text-slate-900">{String(r['return_number'])}</td>
                          <td className="px-4 py-2 text-slate-800">{String(r['supplier_name'])}</td>
                          <td className="px-4 py-2 tabular-nums text-slate-600">{String(r['return_date'])}</td>
                          <td className="px-4 py-2 text-slate-600">{String(r['reason'])}</td>
                          <td className="px-4 py-2 text-right tabular-nums font-medium text-slate-900">{formatMoney(String(r['total_amount']), currency)}</td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              )}
            </div>
          </div>
        ) : (
          <div className="p-5 space-y-6">
            <div>
              <div className="flex items-center justify-between mb-3">
                <h3 className="text-sm font-semibold text-slate-900">Supplier Payables Aging Report</h3>
                <Button
                  size="sm"
                  variant="secondary"
                  onClick={() =>
                    exportToCsv(
                      'ap-aging.csv',
                      ['Supplier', 'Current', '1-30 Days', '31-60 Days', '60+ Days', 'Total Due'],
                      aging.map((a) => [a.supplier_name, a.current_due, a.days_1_30, a.days_31_60, a.days_over_60, a.total_due]),
                    )
                  }
                >
                  <Download className="h-3.5 w-3.5" /> Export Aging CSV
                </Button>
              </div>
              {aging.length === 0 ? (
                <p className="text-xs text-slate-400">No outstanding supplier balances.</p>
              ) : (
                <div className="overflow-x-auto border border-slate-200 rounded-lg">
                  <table className="w-full text-xs">
                    <thead className="bg-slate-50 border-b border-slate-200 text-slate-600">
                      <tr>
                        <th className="text-left px-4 py-2 font-medium">Supplier</th>
                        <th className="text-right px-4 py-2 font-medium">Current</th>
                        <th className="text-right px-4 py-2 font-medium">1–30 Days</th>
                        <th className="text-right px-4 py-2 font-medium">31–60 Days</th>
                        <th className="text-right px-4 py-2 font-medium">60+ Days</th>
                        <th className="text-right px-4 py-2 font-medium">Total Due</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-slate-100">
                      {aging.map((a) => (
                        <tr key={a.supplier_id}>
                          <td className="px-4 py-2 text-slate-900 font-medium">{a.supplier_name}</td>
                          <td className="px-4 py-2 text-right tabular-nums text-slate-700">{formatMoney(a.current_due, currency)}</td>
                          <td className="px-4 py-2 text-right tabular-nums text-slate-700">{formatMoney(a.days_1_30, currency)}</td>
                          <td className="px-4 py-2 text-right tabular-nums text-amber-700">{formatMoney(a.days_31_60, currency)}</td>
                          <td className="px-4 py-2 text-right tabular-nums text-red-700">{formatMoney(a.days_over_60, currency)}</td>
                          <td className="px-4 py-2 text-right tabular-nums font-semibold text-slate-900">{formatMoney(a.total_due, currency)}</td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              )}
            </div>

            {ratings.length > 0 && (
              <div>
                <h3 className="text-sm font-semibold text-slate-900 mb-3">Supplier Performance Evaluations</h3>
                <div className="overflow-x-auto border border-slate-200 rounded-lg">
                  <table className="w-full text-xs">
                    <thead className="bg-slate-50 border-b border-slate-200 text-slate-600">
                      <tr>
                        <th className="text-left px-4 py-2 font-medium">Supplier</th>
                        <th className="text-right px-4 py-2 font-medium">Deliveries Rated</th>
                        <th className="text-right px-4 py-2 font-medium">On-Time (5)</th>
                        <th className="text-right px-4 py-2 font-medium">Quality (5)</th>
                        <th className="text-right px-4 py-2 font-medium">Overall (5)</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-slate-100">
                      {ratings.map((r) => (
                        <tr key={r.supplier_id}>
                          <td className="px-4 py-2 text-slate-900 font-medium">{r.supplier_name}</td>
                          <td className="px-4 py-2 text-right tabular-nums text-slate-600">{r.rating_count}</td>
                          <td className="px-4 py-2 text-right tabular-nums text-slate-700">{r.avg_on_time}</td>
                          <td className="px-4 py-2 text-right tabular-nums text-slate-700">{r.avg_quality}</td>
                          <td className="px-4 py-2 text-right tabular-nums font-semibold text-slate-900">{r.avg_overall}</td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              </div>
            )}

            {policy && (
              <form onSubmit={savePolicy} className="border-t border-slate-200 pt-5 space-y-4 max-w-2xl">
                <h3 className="text-sm font-semibold text-slate-900">Procurement Controls & Approval Thresholds</h3>
                <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                  <Field label="Level 2 Approval Threshold">
                    <Input type="number" step="0.01" disabled={!canApprove} value={policy.approvalThresholdLevel1} onChange={(e) => setPolicy({ ...policy, approvalThresholdLevel1: e.target.value })} />
                  </Field>
                  <Field label="3-Way Match Price Tolerance (%)">
                    <Input type="number" step="0.01" disabled={!canApprove} value={policy.threeWayMatchTolerancePercent} onChange={(e) => setPolicy({ ...policy, threeWayMatchTolerancePercent: e.target.value })} />
                  </Field>
                  <Field label="Minimum Quotations Required">
                    <Input type="number" min="1" max="10" disabled={!canApprove} value={policy.minQuotationsRequired} onChange={(e) => setPolicy({ ...policy, minQuotationsRequired: Number(e.target.value) })} />
                  </Field>
                </div>
                <div className="space-y-2 text-xs text-slate-700">
                  <label className="flex items-center gap-2 cursor-pointer">
                    <input type="checkbox" disabled={!canApprove} checked={policy.requirePoForGrn} onChange={(e) => setPolicy({ ...policy, requirePoForGrn: e.target.checked })} />
                    Require an approved Purchase Order before posting GRNs
                  </label>
                  <label className="flex items-center gap-2 cursor-pointer">
                    <input type="checkbox" disabled={!canApprove} checked={policy.requireQuotationComparison} onChange={(e) => setPolicy({ ...policy, requireQuotationComparison: e.target.checked })} />
                    Require minimum supplier quotations before awarding an RFQ
                  </label>
                </div>
                {canApprove && (
                  <Button type="submit" size="sm" disabled={savingPolicy}>{savingPolicy ? 'Saving...' : 'Save Procurement Policy'}</Button>
                )}
              </form>
            )}
          </div>
        )}
      </div>

      {/* Transaction Modals */}
      <NewPrModal open={prModal} onClose={() => setPrModal(false)} businessId={businessId} warehouses={warehouses} products={products} onSaved={loadAll} onNotify={onNotify} />
      <NewRfqModal open={rfqModal} onClose={() => setRfqModal(false)} businessId={businessId} suppliers={suppliers} products={products} warehouses={warehouses} onSaved={loadAll} onNotify={onNotify} />
      <RfqCompareModal open={Boolean(compareRfqId)} onClose={() => setCompareRfqId(null)} businessId={businessId} rfqId={compareRfqId} currency={currency} warehouses={warehouses} taxCodes={taxCodes} canApprove={canApprove} onSaved={loadAll} onNotify={onNotify} />
      <NewPoModal open={poModal} onClose={() => setPoModal(false)} businessId={businessId} suppliers={suppliers} warehouses={warehouses} products={products} taxCodes={taxCodes} onSaved={loadAll} onNotify={onNotify} />
      <NewGrnModal open={grnModal} onClose={() => { setGrnModal(false); setGrnInitialPo(null); }} businessId={businessId} suppliers={suppliers} warehouses={warehouses} products={products} openPos={openPos} initialPoId={grnInitialPo} onSaved={loadAll} onNotify={onNotify} />
      <NewSupplierInvoiceModal open={invModal} onClose={() => setInvModal(false)} businessId={businessId} suppliers={suppliers} products={products} grns={grnOptions} taxCodes={taxCodes} canApprove={canApprove} onSaved={loadAll} onNotify={onNotify} />
      <NewReturnModal open={retModal} onClose={() => setRetModal(false)} businessId={businessId} suppliers={suppliers} warehouses={warehouses} products={products} taxCodes={taxCodes} onSaved={loadAll} onNotify={onNotify} />
      <NewPaymentModal open={payModal} onClose={() => setPayModal(false)} businessId={businessId} currency={currency} suppliers={suppliers} openInvoices={openInvoices} paymentAccounts={paymentAccounts} onSaved={loadAll} onNotify={onNotify} />
    </div>
  );
}
