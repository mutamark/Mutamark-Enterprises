import { useCallback, useEffect, useState } from 'react';
import {
  ArrowRightLeft,
  CheckCircle2,
  Download,
  FileText,
  Plus,
  Printer,
  RotateCcw,
  Wallet,
} from 'lucide-react';
import { apiRequest, exportToCsv, formatDateEAT, formatMoney } from '../../lib/api.ts';
import type { TaxCode, Warehouse } from '../../types/erp.ts';
import { Button, EmptyState, SectionHeader, SkeletonRows } from '../ui/Primitives.tsx';
import {
  CustomerStatementModal,
  InvoicePrintModal,
  NewCustomerPaymentModal,
  NewDeliveryNoteModal,
  NewQuotationModal,
  NewSalesInvoiceModal,
  NewSalesOrderModal,
  NewSalesReturnModal,
  type SalesAccount,
  type SalesContact,
  type SalesProduct,
} from './sales/SalesModals.tsx';

type SalesTab = 'invoices' | 'quotations' | 'orders' | 'deliveries' | 'returns' | 'payments' | 'aging';

interface SummaryStats {
  open_quotations: number;
  open_orders: number;
  open_pos_sessions: number;
  total_receivables: string;
  overdue_receivables: string;
  month_sales: string;
  today_pos_sales: string;
  month_gross_profit: string;
}

export function SalesView({
  businessId,
  currency,
  canCreate,
  canApprove,
  canPay,
  canReverse,
  onNotify,
  onOpenPos,
  onOpenJournal,
}: {
  businessId: string;
  currency: string;
  canCreate: boolean;
  canApprove: boolean;
  canPay: boolean;
  canReverse: boolean;
  onNotify: (t: 'success' | 'error', m: string) => void;
  onOpenPos: () => void;
  onOpenJournal: () => void;
}) {
  const [tab, setTab] = useState<SalesTab>('invoices');
  const [loading, setLoading] = useState(true);
  const [summary, setSummary] = useState<SummaryStats | null>(null);

  const [quotations, setQuotations] = useState<Array<Record<string, unknown>>>([]);
  const [orders, setOrders] = useState<Array<Record<string, unknown>>>([]);
  const [deliveries, setDeliveries] = useState<Array<Record<string, unknown>>>([]);
  const [invoices, setInvoices] = useState<Array<Record<string, unknown>>>([]);
  const [returns, setReturns] = useState<Array<Record<string, unknown>>>([]);
  const [payments, setPayments] = useState<Array<Record<string, unknown>>>([]);
  const [aging, setAging] = useState<Array<Record<string, unknown>>>([]);

  const [customers, setCustomers] = useState<SalesContact[]>([]);
  const [warehouses, setWarehouses] = useState<Warehouse[]>([]);
  const [products, setProducts] = useState<SalesProduct[]>([]);
  const [taxCodes, setTaxCodes] = useState<TaxCode[]>([]);
  const [paymentAccounts, setPaymentAccounts] = useState<SalesAccount[]>([]);

  // Modals
  const [quoteModal, setQuoteModal] = useState(false);
  const [soModal, setSoModal] = useState(false);
  const [dnModal, setDnModal] = useState(false);
  const [invModal, setInvModal] = useState(false);
  const [retModal, setRetModal] = useState(false);
  const [payModal, setPayModal] = useState(false);
  const [printInvoiceId, setPrintInvoiceId] = useState<string | null>(null);
  const [statementCustomerId, setStatementCustomerId] = useState<string | null>(null);

  const loadAll = useCallback(async () => {
    setLoading(true);
    try {
      const [sumRes, qRes, oRes, dRes, iRes, rRes, pRes, aRes, cRes, wRes, prRes, tRes, accRes] = await Promise.all([
        apiRequest<{ summary: SummaryStats }>(`/api/v1/businesses/${businessId}/sales/summary`),
        apiRequest<{ quotations: Array<Record<string, unknown>> }>(`/api/v1/businesses/${businessId}/sales/quotations`),
        apiRequest<{ orders: Array<Record<string, unknown>> }>(`/api/v1/businesses/${businessId}/sales/orders`),
        apiRequest<{ deliveries: Array<Record<string, unknown>> }>(`/api/v1/businesses/${businessId}/sales/deliveries`),
        apiRequest<{ invoices: Array<Record<string, unknown>> }>(`/api/v1/businesses/${businessId}/sales/invoices`),
        apiRequest<{ returns: Array<Record<string, unknown>> }>(`/api/v1/businesses/${businessId}/sales/returns`),
        apiRequest<{ payments: Array<Record<string, unknown>> }>(`/api/v1/businesses/${businessId}/sales/payments`),
        apiRequest<{ aging: Array<Record<string, unknown>> }>(`/api/v1/businesses/${businessId}/sales/ar-aging`),
        apiRequest<{ contacts: SalesContact[] }>(`/api/v1/businesses/${businessId}/contacts`),
        apiRequest<{ warehouses: Warehouse[] }>(`/api/v1/businesses/${businessId}/warehouses`),
        apiRequest<{ products: SalesProduct[] }>(`/api/v1/businesses/${businessId}/products`),
        apiRequest<{ taxCodes: TaxCode[] }>(`/api/v1/businesses/${businessId}/tax-codes`),
        apiRequest<{ accounts: SalesAccount[] }>(`/api/v1/businesses/${businessId}/accounting/accounts`),
      ]);
      setSummary(sumRes.summary);
      setQuotations(qRes.quotations);
      setOrders(oRes.orders);
      setDeliveries(dRes.deliveries);
      setInvoices(iRes.invoices);
      setReturns(rRes.returns);
      setPayments(pRes.payments);
      setAging(aRes.aging);
      setCustomers(cRes.contacts.filter((c) => c.contactType === 'CUSTOMER' || c.contactType === 'BOTH'));
      setWarehouses(wRes.warehouses);
      setProducts(prRes.products);
      setTaxCodes(tRes.taxCodes);
      setPaymentAccounts(accRes.accounts.filter((a) => ['CASH', 'BANK'].includes(a.subType)));
    } catch (err) {
      onNotify('error', err instanceof Error ? err.message : 'Unable to load sales data.');
    } finally {
      setLoading(false);
    }
  }, [businessId, onNotify]);

  useEffect(() => {
    void loadAll();
  }, [loadAll]);

  const handleQuoteStatus = async (id: string, status: 'APPROVED' | 'REJECTED') => {
    try {
      await apiRequest(`/api/v1/businesses/${businessId}/sales/quotations/${id}/status`, {
        method: 'POST',
        body: JSON.stringify({ status }),
      });
      onNotify('success', `Quotation marked ${status}.`);
      void loadAll();
    } catch (err) {
      onNotify('error', err instanceof Error ? err.message : 'Failed to update quotation.');
    }
  };

  const handleConvertQuote = async (id: string) => {
    const whId = warehouses[0]?.id;
    if (!whId) {
      onNotify('error', 'Create at least one warehouse before converting.');
      return;
    }
    try {
      await apiRequest(`/api/v1/businesses/${businessId}/sales/quotations/${id}/convert-to-order`, {
        method: 'POST',
        body: JSON.stringify({ warehouseId: whId }),
      });
      onNotify('success', 'Quotation converted to Sales Order.');
      setTab('orders');
      void loadAll();
    } catch (err) {
      onNotify('error', err instanceof Error ? err.message : 'Failed to convert quotation.');
    }
  };

  const handleConfirmOrder = async (id: string) => {
    try {
      await apiRequest(`/api/v1/businesses/${businessId}/sales/orders/${id}/status`, {
        method: 'POST',
        body: JSON.stringify({ status: 'CONFIRMED' }),
      });
      onNotify('success', 'Sales Order confirmed.');
      void loadAll();
    } catch (err) {
      onNotify('error', err instanceof Error ? err.message : 'Failed to confirm order.');
    }
  };

  const exportCurrentTab = () => {
    if (tab === 'invoices') {
      exportToCsv(
        'sales-invoices.csv',
        ['Invoice #', 'Channel', 'Date', 'Due Date', 'Customer', 'Total', 'Paid', 'Balance Due', 'Status'],
        invoices.map((i) => [
          String(i['invoice_number']),
          String(i['sale_channel']),
          String(i['invoice_date']),
          String(i['due_date']),
          String(i['customer_name_snapshot']),
          String(i['total_amount']),
          String(i['amount_paid']),
          String(i['balance_due']),
          String(i['status']),
        ]),
      );
    } else if (tab === 'aging') {
      exportToCsv(
        'ar-aging.csv',
        ['Customer', 'Current', '1-30 Days', '31-60 Days', '60+ Days', 'Total Due'],
        aging.map((a) => [
          String(a['customer_name']),
          String(a['current_due']),
          String(a['days_1_30']),
          String(a['days_31_60']),
          String(a['days_over_60']),
          String(a['total_due']),
        ]),
      );
    }
  };

  const tabs: Array<{ id: SalesTab; label: string; count?: number }> = [
    { id: 'invoices', label: 'Invoices & Receipts', count: invoices.length },
    { id: 'quotations', label: 'Quotations / Proformas', count: quotations.length },
    { id: 'orders', label: 'Sales Orders', count: orders.length },
    { id: 'deliveries', label: 'Delivery Notes', count: deliveries.length },
    { id: 'returns', label: 'Credit Notes', count: returns.length },
    { id: 'payments', label: 'Receipts', count: payments.length },
    { id: 'aging', label: 'AR Aging', count: aging.length },
  ];

  return (
    <div className="space-y-6">
      <SectionHeader
        title="Sales & Invoicing"
        subtitle="Quotations, proformas, sales orders, deliveries, tax invoices, credit notes, customer receipts, and receivables aging."
        actions={
          <>
            <Button variant="secondary" size="sm" onClick={onOpenPos}>
              Open POS Terminal
            </Button>
            <Button variant="secondary" size="sm" onClick={onOpenJournal}>
              View GL Journals
            </Button>
            {canCreate && (
              <Button size="sm" onClick={() => setInvModal(true)}>
                <Plus className="h-4 w-4" /> New Invoice
              </Button>
            )}
          </>
        }
      />

      {/* KPI Strip */}
      <div className="grid grid-cols-2 lg:grid-cols-4 gap-4">
        <div className="rounded-lg border border-slate-200 bg-white px-4 py-3.5">
          <p className="text-xs text-slate-500">Month Sales</p>
          <p className="mt-1 text-xl font-semibold text-slate-900 tabular-nums">
            {formatMoney(summary?.month_sales ?? '0', currency)}
          </p>
        </div>
        <div className="rounded-lg border border-slate-200 bg-white px-4 py-3.5">
          <p className="text-xs text-slate-500">Month Gross Profit</p>
          <p className="mt-1 text-xl font-semibold text-emerald-700 tabular-nums">
            {formatMoney(summary?.month_gross_profit ?? '0', currency)}
          </p>
        </div>
        <div className="rounded-lg border border-slate-200 bg-white px-4 py-3.5">
          <p className="text-xs text-slate-500">Open Receivables (AR)</p>
          <p className="mt-1 text-xl font-semibold text-slate-900 tabular-nums">
            {formatMoney(summary?.total_receivables ?? '0', currency)}
          </p>
        </div>
        <div className="rounded-lg border border-slate-200 bg-white px-4 py-3.5">
          <p className="text-xs text-slate-500">Overdue AR</p>
          <p className="mt-1 text-xl font-semibold text-amber-700 tabular-nums">
            {formatMoney(summary?.overdue_receivables ?? '0', currency)}
          </p>
        </div>
      </div>

      {/* Quick Actions & Tabs */}
      <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-3 border-b border-slate-200">
        <div className="flex overflow-x-auto gap-1 -mb-px">
          {tabs.map((t) => (
            <button
              key={t.id}
              type="button"
              onClick={() => setTab(t.id)}
              className={`px-3 py-2.5 text-xs font-medium whitespace-nowrap border-b-2 transition-colors cursor-pointer ${
                tab === t.id
                  ? 'border-[#1d63b8] text-[#112240]'
                  : 'border-transparent text-slate-500 hover:text-slate-900'
              }`}
            >
              {t.label}
              {typeof t.count === 'number' && <span className="ml-1.5 text-slate-400 tabular-nums">{t.count}</span>}
            </button>
          ))}
        </div>
        <div className="flex items-center gap-2 pb-2 sm:pb-0">
          {tab === 'quotations' && canCreate && (
            <Button size="sm" variant="secondary" onClick={() => setQuoteModal(true)}>
              <Plus className="h-3.5 w-3.5" /> New Quote
            </Button>
          )}
          {tab === 'orders' && canCreate && (
            <Button size="sm" variant="secondary" onClick={() => setSoModal(true)}>
              <Plus className="h-3.5 w-3.5" /> New Order
            </Button>
          )}
          {tab === 'deliveries' && canCreate && (
            <Button size="sm" variant="secondary" onClick={() => setDnModal(true)}>
              <Plus className="h-3.5 w-3.5" /> Post Delivery
            </Button>
          )}
          {tab === 'returns' && canReverse && (
            <Button size="sm" variant="secondary" onClick={() => setRetModal(true)}>
              <RotateCcw className="h-3.5 w-3.5" /> Credit Note
            </Button>
          )}
          {tab === 'payments' && canPay && (
            <Button size="sm" variant="secondary" onClick={() => setPayModal(true)}>
              <Wallet className="h-3.5 w-3.5" /> Receive Payment
            </Button>
          )}
          {(tab === 'invoices' || tab === 'aging') && (
            <Button size="sm" variant="ghost" onClick={exportCurrentTab}>
              <Download className="h-3.5 w-3.5" /> CSV
            </Button>
          )}
        </div>
      </div>

      {/* Tab Content */}
      {loading ? (
        <SkeletonRows rows={6} cols={6} />
      ) : tab === 'invoices' ? (
        invoices.length === 0 ? (
          <EmptyState
            title="No sales invoices yet"
            description="Create a tax invoice or ring up a sale on the POS terminal. Every posted sale updates stock and the General Ledger automatically."
            action={canCreate ? <Button onClick={() => setInvModal(true)}>Create First Invoice</Button> : undefined}
          />
        ) : (
          <div className="overflow-x-auto rounded-lg border border-slate-200 bg-white">
            <table className="w-full text-xs">
              <thead className="bg-slate-50 border-b border-slate-200 text-slate-600">
                <tr>
                  <th className="px-4 py-2.5 text-left font-semibold">Number</th>
                  <th className="px-3 py-2.5 text-left font-semibold">Channel</th>
                  <th className="px-3 py-2.5 text-left font-semibold">Date</th>
                  <th className="px-3 py-2.5 text-left font-semibold">Customer</th>
                  <th className="px-3 py-2.5 text-right font-semibold">Total</th>
                  <th className="px-3 py-2.5 text-right font-semibold">Balance Due</th>
                  <th className="px-3 py-2.5 text-left font-semibold">Status</th>
                  <th className="px-4 py-2.5 text-right font-semibold">Actions</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100">
                {invoices.map((inv) => (
                  <tr key={String(inv['id'])} className="hover:bg-slate-50/70">
                    <td className="px-4 py-2.5 font-mono font-medium text-slate-900">{String(inv['invoice_number'])}</td>
                    <td className="px-3 py-2.5 text-slate-600">{String(inv['sale_channel'])}</td>
                    <td className="px-3 py-2.5 text-slate-600">{formatDateEAT(String(inv['invoice_date']))}</td>
                    <td className="px-3 py-2.5 text-slate-900">{String(inv['customer_name_snapshot'])}</td>
                    <td className="px-3 py-2.5 text-right tabular-nums font-medium">
                      {formatMoney(String(inv['total_amount']), currency)}
                    </td>
                    <td className="px-3 py-2.5 text-right tabular-nums text-amber-800">
                      {Number(inv['balance_due']) > 0 ? formatMoney(String(inv['balance_due']), currency) : '—'}
                    </td>
                    <td className="px-3 py-2.5 font-medium text-slate-700">{String(inv['status']).replace(/_/g, ' ')}</td>
                    <td className="px-4 py-2.5 text-right">
                      <button
                        type="button"
                        onClick={() => setPrintInvoiceId(String(inv['id']))}
                        className="inline-flex items-center gap-1 text-[#1d63b8] hover:underline cursor-pointer"
                      >
                        <Printer className="h-3.5 w-3.5" /> View / Print
                      </button>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )
      ) : tab === 'quotations' ? (
        quotations.length === 0 ? (
          <EmptyState
            title="No quotations or proformas"
            description="Issue customer quotations or proforma invoices and convert approved offers directly into Sales Orders."
            action={canCreate ? <Button onClick={() => setQuoteModal(true)}>New Quotation</Button> : undefined}
          />
        ) : (
          <div className="overflow-x-auto rounded-lg border border-slate-200 bg-white">
            <table className="w-full text-xs">
              <thead className="bg-slate-50 border-b border-slate-200 text-slate-600">
                <tr>
                  <th className="px-4 py-2.5 text-left font-semibold">Number</th>
                  <th className="px-3 py-2.5 text-left font-semibold">Type</th>
                  <th className="px-3 py-2.5 text-left font-semibold">Date</th>
                  <th className="px-3 py-2.5 text-left font-semibold">Customer</th>
                  <th className="px-3 py-2.5 text-right font-semibold">Total</th>
                  <th className="px-3 py-2.5 text-left font-semibold">Status</th>
                  <th className="px-4 py-2.5 text-right font-semibold">Actions</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100">
                {quotations.map((q) => {
                  const id = String(q['id']);
                  const st = String(q['status']);
                  return (
                    <tr key={id} className="hover:bg-slate-50/70">
                      <td className="px-4 py-2.5 font-mono font-medium">{String(q['quote_number'])}</td>
                      <td className="px-3 py-2.5 text-slate-600">{String(q['doc_type'])}</td>
                      <td className="px-3 py-2.5 text-slate-600">{formatDateEAT(String(q['quote_date']))}</td>
                      <td className="px-3 py-2.5 text-slate-900">{String(q['customer_name'])}</td>
                      <td className="px-3 py-2.5 text-right tabular-nums font-medium">
                        {formatMoney(String(q['total_amount']), currency)}
                      </td>
                      <td className="px-3 py-2.5 font-medium text-slate-700">{st}</td>
                      <td className="px-4 py-2.5 text-right space-x-2">
                        {canApprove && st === 'DRAFT' && (
                          <button
                            type="button"
                            onClick={() => handleQuoteStatus(id, 'APPROVED')}
                            className="inline-flex items-center gap-1 text-emerald-700 hover:underline cursor-pointer"
                          >
                            <CheckCircle2 className="h-3.5 w-3.5" /> Approve
                          </button>
                        )}
                        {canCreate && ['DRAFT', 'SENT', 'APPROVED'].includes(st) && (
                          <button
                            type="button"
                            onClick={() => handleConvertQuote(id)}
                            className="inline-flex items-center gap-1 text-[#1d63b8] hover:underline cursor-pointer"
                          >
                            <ArrowRightLeft className="h-3.5 w-3.5" /> Convert to SO
                          </button>
                        )}
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        )
      ) : tab === 'orders' ? (
        orders.length === 0 ? (
          <EmptyState
            title="No sales orders yet"
            description="Create a sales order or convert an approved quotation."
            action={canCreate ? <Button onClick={() => setSoModal(true)}>New Sales Order</Button> : undefined}
          />
        ) : (
          <div className="overflow-x-auto rounded-lg border border-slate-200 bg-white">
            <table className="w-full text-xs">
              <thead className="bg-slate-50 border-b border-slate-200 text-slate-600">
                <tr>
                  <th className="px-4 py-2.5 text-left font-semibold">Order #</th>
                  <th className="px-3 py-2.5 text-left font-semibold">Date</th>
                  <th className="px-3 py-2.5 text-left font-semibold">Customer</th>
                  <th className="px-3 py-2.5 text-left font-semibold">Warehouse</th>
                  <th className="px-3 py-2.5 text-right font-semibold">Total</th>
                  <th className="px-3 py-2.5 text-left font-semibold">Status</th>
                  <th className="px-4 py-2.5 text-right font-semibold">Action</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100">
                {orders.map((o) => {
                  const id = String(o['id']);
                  const st = String(o['status']);
                  return (
                    <tr key={id} className="hover:bg-slate-50/70">
                      <td className="px-4 py-2.5 font-mono font-medium">{String(o['order_number'])}</td>
                      <td className="px-3 py-2.5 text-slate-600">{formatDateEAT(String(o['order_date']))}</td>
                      <td className="px-3 py-2.5 text-slate-900">{String(o['customer_name'])}</td>
                      <td className="px-3 py-2.5 text-slate-600">{String(o['warehouse_name'])}</td>
                      <td className="px-3 py-2.5 text-right tabular-nums font-medium">
                        {formatMoney(String(o['total_amount']), currency)}
                      </td>
                      <td className="px-3 py-2.5 font-medium text-slate-700">{st.replace(/_/g, ' ')}</td>
                      <td className="px-4 py-2.5 text-right">
                        {canApprove && st === 'DRAFT' && (
                          <button
                            type="button"
                            onClick={() => handleConfirmOrder(id)}
                            className="text-emerald-700 hover:underline cursor-pointer"
                          >
                            Confirm
                          </button>
                        )}
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        )
      ) : tab === 'deliveries' ? (
        deliveries.length === 0 ? (
          <EmptyState
            title="No delivery notes posted"
            description="Post a Delivery Note to issue stock from your warehouse and recognize COGS in the General Ledger."
            action={canCreate ? <Button onClick={() => setDnModal(true)}>Post Delivery Note</Button> : undefined}
          />
        ) : (
          <div className="overflow-x-auto rounded-lg border border-slate-200 bg-white">
            <table className="w-full text-xs">
              <thead className="bg-slate-50 border-b border-slate-200 text-slate-600">
                <tr>
                  <th className="px-4 py-2.5 text-left font-semibold">DN #</th>
                  <th className="px-3 py-2.5 text-left font-semibold">Date</th>
                  <th className="px-3 py-2.5 text-left font-semibold">Customer</th>
                  <th className="px-3 py-2.5 text-left font-semibold">Warehouse</th>
                  <th className="px-3 py-2.5 text-left font-semibold">Driver / Vehicle</th>
                  <th className="px-4 py-2.5 text-right font-semibold">COGS Value</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100">
                {deliveries.map((d) => (
                  <tr key={String(d['id'])} className="hover:bg-slate-50/70">
                    <td className="px-4 py-2.5 font-mono font-medium">{String(d['delivery_number'])}</td>
                    <td className="px-3 py-2.5 text-slate-600">{formatDateEAT(String(d['delivery_date']))}</td>
                    <td className="px-3 py-2.5 text-slate-900">{String(d['customer_name'])}</td>
                    <td className="px-3 py-2.5 text-slate-600">{String(d['warehouse_name'])}</td>
                    <td className="px-3 py-2.5 text-slate-600">
                      {[d['driver_name'], d['vehicle_number']].filter(Boolean).join(' · ') || '—'}
                    </td>
                    <td className="px-4 py-2.5 text-right tabular-nums font-medium">
                      {formatMoney(String(d['total_cogs_value']), currency)}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )
      ) : tab === 'returns' ? (
        returns.length === 0 ? (
          <EmptyState
            title="No sales returns or credit notes"
            description="Record customer returns to restock inventory and reverse revenue and Output VAT automatically."
          />
        ) : (
          <div className="overflow-x-auto rounded-lg border border-slate-200 bg-white">
            <table className="w-full text-xs">
              <thead className="bg-slate-50 border-b border-slate-200 text-slate-600">
                <tr>
                  <th className="px-4 py-2.5 text-left font-semibold">Credit Note #</th>
                  <th className="px-3 py-2.5 text-left font-semibold">Invoice #</th>
                  <th className="px-3 py-2.5 text-left font-semibold">Date</th>
                  <th className="px-3 py-2.5 text-left font-semibold">Customer</th>
                  <th className="px-3 py-2.5 text-left font-semibold">Refund Method</th>
                  <th className="px-4 py-2.5 text-right font-semibold">Total</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100">
                {returns.map((r) => (
                  <tr key={String(r['id'])} className="hover:bg-slate-50/70">
                    <td className="px-4 py-2.5 font-mono font-medium">{String(r['return_number'])}</td>
                    <td className="px-3 py-2.5 font-mono text-slate-600">{String(r['invoice_number'])}</td>
                    <td className="px-3 py-2.5 text-slate-600">{formatDateEAT(String(r['return_date']))}</td>
                    <td className="px-3 py-2.5 text-slate-900">{String(r['customer_name'])}</td>
                    <td className="px-3 py-2.5 text-slate-600">{String(r['refund_method']).replace(/_/g, ' ')}</td>
                    <td className="px-4 py-2.5 text-right tabular-nums font-medium">
                      {formatMoney(String(r['total_amount']), currency)}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )
      ) : tab === 'payments' ? (
        payments.length === 0 ? (
          <EmptyState
            title="No customer receipts recorded"
            description="Record customer payments to settle open credit invoices and debit Cash, Bank, or Mobile Money."
            action={canPay ? <Button onClick={() => setPayModal(true)}>Receive Payment</Button> : undefined}
          />
        ) : (
          <div className="overflow-x-auto rounded-lg border border-slate-200 bg-white">
            <table className="w-full text-xs">
              <thead className="bg-slate-50 border-b border-slate-200 text-slate-600">
                <tr>
                  <th className="px-4 py-2.5 text-left font-semibold">Receipt #</th>
                  <th className="px-3 py-2.5 text-left font-semibold">Date</th>
                  <th className="px-3 py-2.5 text-left font-semibold">Customer</th>
                  <th className="px-3 py-2.5 text-left font-semibold">Method</th>
                  <th className="px-3 py-2.5 text-left font-semibold">Account</th>
                  <th className="px-4 py-2.5 text-right font-semibold">Amount</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100">
                {payments.map((p) => (
                  <tr key={String(p['id'])} className="hover:bg-slate-50/70">
                    <td className="px-4 py-2.5 font-mono font-medium">{String(p['receipt_number'])}</td>
                    <td className="px-3 py-2.5 text-slate-600">{formatDateEAT(String(p['payment_date']))}</td>
                    <td className="px-3 py-2.5 text-slate-900">{String(p['customer_name'])}</td>
                    <td className="px-3 py-2.5 text-slate-600">{String(p['payment_method']).replace(/_/g, ' ')}</td>
                    <td className="px-3 py-2.5 text-slate-600">
                      {String(p['account_code'])} — {String(p['account_name'])}
                    </td>
                    <td className="px-4 py-2.5 text-right tabular-nums font-medium text-emerald-700">
                      {formatMoney(String(p['amount']), currency)}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )
      ) : aging.length === 0 ? (
        <EmptyState
          title="No outstanding receivables"
          description="All customer invoices are settled in full."
        />
      ) : (
        <div className="overflow-x-auto rounded-lg border border-slate-200 bg-white">
          <table className="w-full text-xs">
            <thead className="bg-slate-50 border-b border-slate-200 text-slate-600">
              <tr>
                <th className="px-4 py-2.5 text-left font-semibold">Customer</th>
                <th className="px-3 py-2.5 text-right font-semibold">Current</th>
                <th className="px-3 py-2.5 text-right font-semibold">1–30 Days</th>
                <th className="px-3 py-2.5 text-right font-semibold">31–60 Days</th>
                <th className="px-3 py-2.5 text-right font-semibold">60+ Days</th>
                <th className="px-3 py-2.5 text-right font-semibold">Total Due</th>
                <th className="px-4 py-2.5 text-right font-semibold">Statement</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100">
              {aging.map((a, idx) => (
                <tr key={idx} className="hover:bg-slate-50/70">
                  <td className="px-4 py-2.5 font-medium text-slate-900">{String(a['customer_name'])}</td>
                  <td className="px-3 py-2.5 text-right tabular-nums">{formatMoney(String(a['current_due']), currency)}</td>
                  <td className="px-3 py-2.5 text-right tabular-nums">{formatMoney(String(a['days_1_30']), currency)}</td>
                  <td className="px-3 py-2.5 text-right tabular-nums">{formatMoney(String(a['days_31_60']), currency)}</td>
                  <td className="px-3 py-2.5 text-right tabular-nums text-red-700">{formatMoney(String(a['days_over_60']), currency)}</td>
                  <td className="px-3 py-2.5 text-right tabular-nums font-semibold">{formatMoney(String(a['total_due']), currency)}</td>
                  <td className="px-4 py-2.5 text-right">
                    {Boolean(a['customer_id']) && (
                      <button
                        type="button"
                        onClick={() => setStatementCustomerId(String(a['customer_id']))}
                        className="inline-flex items-center gap-1 text-[#1d63b8] hover:underline cursor-pointer"
                      >
                        <FileText className="h-3.5 w-3.5" /> Statement
                      </button>
                    )}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}

      {/* Modals */}
      <NewQuotationModal
        open={quoteModal}
        businessId={businessId}
        currency={currency}
        customers={customers}
        warehouses={warehouses}
        products={products}
        taxCodes={taxCodes}
        onClose={() => setQuoteModal(false)}
        onSaved={loadAll}
        onNotify={onNotify}
      />
      <NewSalesOrderModal
        open={soModal}
        businessId={businessId}
        currency={currency}
        customers={customers}
        warehouses={warehouses}
        products={products}
        taxCodes={taxCodes}
        onClose={() => setSoModal(false)}
        onSaved={loadAll}
        onNotify={onNotify}
      />
      <NewDeliveryNoteModal
        open={dnModal}
        businessId={businessId}
        customers={customers}
        warehouses={warehouses}
        products={products}
        onClose={() => setDnModal(false)}
        onSaved={loadAll}
        onNotify={onNotify}
      />
      <NewSalesInvoiceModal
        open={invModal}
        businessId={businessId}
        currency={currency}
        customers={customers}
        warehouses={warehouses}
        products={products}
        taxCodes={taxCodes}
        paymentAccounts={paymentAccounts}
        onClose={() => setInvModal(false)}
        onSaved={(newId) => {
          void loadAll();
          if (newId) setPrintInvoiceId(newId);
        }}
        onNotify={onNotify}
      />
      <NewSalesReturnModal
        open={retModal}
        businessId={businessId}
        invoices={invoices}
        warehouses={warehouses}
        products={products}
        taxCodes={taxCodes}
        onClose={() => setRetModal(false)}
        onSaved={loadAll}
        onNotify={onNotify}
      />
      <NewCustomerPaymentModal
        open={payModal}
        businessId={businessId}
        currency={currency}
        customers={customers}
        invoices={invoices}
        paymentAccounts={paymentAccounts}
        onClose={() => setPayModal(false)}
        onSaved={loadAll}
        onNotify={onNotify}
      />
      <InvoicePrintModal
        open={Boolean(printInvoiceId)}
        businessId={businessId}
        invoiceId={printInvoiceId}
        onClose={() => setPrintInvoiceId(null)}
      />
      <CustomerStatementModal
        open={Boolean(statementCustomerId)}
        businessId={businessId}
        currency={currency}
        customerId={statementCustomerId}
        onClose={() => setStatementCustomerId(null)}
      />
    </div>
  );
}
