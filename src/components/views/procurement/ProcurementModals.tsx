import React, { useEffect, useState } from 'react';
import { Plus, Trash2 } from 'lucide-react';
import { apiRequest, formatMoney, formatQty } from '../../../lib/api.ts';
import type { TaxCode, Warehouse } from '../../../types/erp.ts';
import { Button, Field, Input, Modal, Select } from '../../ui/Primitives.tsx';
import { RichTextEditor } from '../../ui/RichTextEditor.tsx';

export interface SimpleContact {
  id: string;
  code: string;
  name: string;
  contactType: string;
}

export interface SimpleProduct {
  id: string;
  sku: string;
  name: string;
  costPrice: string;
  taxCodeId: string | null;
}

export interface SimplePaymentAccount {
  id: string;
  code: string;
  name: string;
}

export interface SimpleOpenPo {
  id: string;
  po_number: string;
  supplier_id: string;
  supplier_name: string;
  warehouse_id: string;
}

export interface SimpleGrn {
  id: string;
  grn_number: string;
  supplier_id: string;
  supplier_name: string;
  purchase_order_id: string | null;
}

export interface SimpleOpenInvoice {
  id: string;
  invoice_number: string;
  supplier_invoice_ref: string;
  supplier_id: string;
  due_date: string;
  balance_due: string;
}

const todayIso = () => new Date().toISOString().slice(0, 10);

export function NewPrModal({
  open,
  onClose,
  businessId,
  warehouses,
  products,
  onSaved,
  onNotify,
}: {
  open: boolean;
  onClose: () => void;
  businessId: string;
  warehouses: Warehouse[];
  products: SimpleProduct[];
  onSaved: () => void;
  onNotify: (type: 'success' | 'error', msg: string) => void;
}) {
  const [warehouseId, setWarehouseId] = useState(warehouses[0]?.id ?? '');
  const [requisitionDate, setRequisitionDate] = useState(todayIso());
  const [requiredByDate, setRequiredByDate] = useState('');
  const [priority, setPriority] = useState<'LOW' | 'NORMAL' | 'HIGH' | 'URGENT'>('NORMAL');
  const [purpose, setPurpose] = useState('');
  const [submitImmediately, setSubmitImmediately] = useState(true);
  const [lines, setLines] = useState([{ productId: '', description: '', quantity: '1', estimatedUnitCost: '0' }]);
  const [saving, setSaving] = useState(false);

  useEffect(() => {
    if (open && !warehouseId && warehouses[0]) setWarehouseId(warehouses[0].id);
  }, [open, warehouseId, warehouses]);

  const setProduct = (idx: number, productId: string) => {
    const p = products.find((x) => x.id === productId);
    setLines((prev) =>
      prev.map((l, i) =>
        i === idx ? { ...l, productId, description: p?.name ?? '', estimatedUnitCost: p?.costPrice ?? '0' } : l,
      ),
    );
  };

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setSaving(true);
    try {
      await apiRequest(`/api/v1/businesses/${businessId}/procurement/requisitions`, {
        method: 'POST',
        body: JSON.stringify({
          warehouseId,
          requisitionDate,
          requiredByDate: requiredByDate || null,
          priority,
          purpose,
          submitImmediately,
          lines: lines.filter((l) => l.productId),
        }),
      });
      onNotify('success', 'Purchase requisition saved.');
      setLines([{ productId: '', description: '', quantity: '1', estimatedUnitCost: '0' }]);
      setPurpose('');
      onSaved();
      onClose();
    } catch (err) {
      onNotify('error', err instanceof Error ? err.message : 'Unable to save requisition.');
    } finally {
      setSaving(false);
    }
  };

  return (
    <Modal open={open} onClose={onClose} title="New Purchase Requisition" maxWidth="max-w-3xl">
      <form onSubmit={handleSubmit} className="space-y-4">
        <div className="grid grid-cols-1 sm:grid-cols-4 gap-3">
          <Field label="Warehouse" required>
            <Select required value={warehouseId} onChange={(e) => setWarehouseId(e.target.value)}>
              <option value="">Select warehouse</option>
              {warehouses.map((w) => (
                <option key={w.id} value={w.id}>{w.name}</option>
              ))}
            </Select>
          </Field>
          <Field label="Date" required>
            <Input type="date" required value={requisitionDate} onChange={(e) => setRequisitionDate(e.target.value)} />
          </Field>
          <Field label="Required By">
            <Input type="date" value={requiredByDate} onChange={(e) => setRequiredByDate(e.target.value)} />
          </Field>
          <Field label="Priority">
            <Select value={priority} onChange={(e) => setPriority(e.target.value as 'LOW' | 'NORMAL' | 'HIGH' | 'URGENT')}>
              <option value="LOW">Low</option>
              <option value="NORMAL">Normal</option>
              <option value="HIGH">High</option>
              <option value="URGENT">Urgent</option>
            </Select>
          </Field>
        </div>

        <div className="space-y-2">
          <div className="flex items-center justify-between">
            <span className="text-xs font-medium text-slate-700">Requested Items</span>
            <Button type="button" variant="secondary" size="sm" onClick={() => setLines((p) => [...p, { productId: '', description: '', quantity: '1', estimatedUnitCost: '0' }])}>
              <Plus className="h-3.5 w-3.5" /> Add Line
            </Button>
          </div>
          {lines.map((line, idx) => (
            <div key={idx} className="grid grid-cols-12 gap-2 items-center">
              <div className="col-span-5">
                <Select required value={line.productId} onChange={(e) => setProduct(idx, e.target.value)}>
                  <option value="">Select product...</option>
                  {products.map((p) => (
                    <option key={p.id} value={p.id}>{p.sku} — {p.name}</option>
                  ))}
                </Select>
              </div>
              <div className="col-span-3">
                <Input type="number" step="0.0001" min="0.0001" required placeholder="Qty" value={line.quantity} onChange={(e) => setLines((p) => p.map((x, i) => (i === idx ? { ...x, quantity: e.target.value } : x)))} />
              </div>
              <div className="col-span-3">
                <Input type="number" step="0.01" min="0" required placeholder="Est. cost" value={line.estimatedUnitCost} onChange={(e) => setLines((p) => p.map((x, i) => (i === idx ? { ...x, estimatedUnitCost: e.target.value } : x)))} />
              </div>
              <div className="col-span-1 text-right">
                {lines.length > 1 && (
                  <button type="button" onClick={() => setLines((p) => p.filter((_, i) => i !== idx))} className="text-slate-400 hover:text-red-600 p-1 cursor-pointer">
                    <Trash2 className="h-4 w-4" />
                  </button>
                )}
              </div>
            </div>
          ))}
        </div>

        <Field label="Purpose / Justification">
          <RichTextEditor
            compact
            value={purpose}
            onChange={setPurpose}
            placeholder="State business need, justification, or approval context for this requisition..."
          />
        </Field>
        <label className="flex items-center gap-2 text-xs text-slate-700 cursor-pointer">
          <input type="checkbox" checked={submitImmediately} onChange={(e) => setSubmitImmediately(e.target.checked)} className="rounded border-slate-300" />
          Submit immediately for approval
        </label>

        <div className="flex justify-end gap-2 pt-2 border-t border-slate-200">
          <Button type="button" variant="secondary" onClick={onClose}>Cancel</Button>
          <Button type="submit" disabled={saving}>{saving ? 'Saving...' : 'Save Requisition'}</Button>
        </div>
      </form>
    </Modal>
  );
}

export function NewRfqModal({
  open,
  onClose,
  businessId,
  suppliers,
  products,
  warehouses,
  onSaved,
  onNotify,
}: {
  open: boolean;
  onClose: () => void;
  businessId: string;
  suppliers: SimpleContact[];
  products: SimpleProduct[];
  warehouses: Warehouse[];
  onSaved: () => void;
  onNotify: (type: 'success' | 'error', msg: string) => void;
}) {
  const [title, setTitle] = useState('');
  const [issueDate, setIssueDate] = useState(todayIso());
  const [dueDate, setDueDate] = useState('');
  const [warehouseId, setWarehouseId] = useState(warehouses[0]?.id ?? '');
  const [supplierIds, setSupplierIds] = useState<string[]>([]);
  const [lines, setLines] = useState([{ productId: '', description: '', quantity: '1' }]);
  const [saving, setSaving] = useState(false);

  const toggleSup = (id: string) =>
    setSupplierIds((prev) => (prev.includes(id) ? prev.filter((x) => x !== id) : [...prev, id]));

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (supplierIds.length === 0) {
      onNotify('error', 'Select at least one supplier to invite.');
      return;
    }
    setSaving(true);
    try {
      await apiRequest(`/api/v1/businesses/${businessId}/procurement/rfqs`, {
        method: 'POST',
        body: JSON.stringify({
          title,
          issueDate,
          dueDate: dueDate || null,
          warehouseId: warehouseId || null,
          supplierIds,
          lines: lines.filter((l) => l.productId),
        }),
      });
      onNotify('success', 'Request for Quotation issued.');
      setTitle('');
      setSupplierIds([]);
      setLines([{ productId: '', description: '', quantity: '1' }]);
      onSaved();
      onClose();
    } catch (err) {
      onNotify('error', err instanceof Error ? err.message : 'Unable to issue RFQ.');
    } finally {
      setSaving(false);
    }
  };

  return (
    <Modal open={open} onClose={onClose} title="Issue Request for Quotation (RFQ)" maxWidth="max-w-3xl">
      <form onSubmit={handleSubmit} className="space-y-4">
        <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
          <Field label="RFQ Title" required>
            <Input required value={title} onChange={(e) => setTitle(e.target.value)} placeholder="Q1 Office Supplies" />
          </Field>
          <Field label="Issue Date" required>
            <Input type="date" required value={issueDate} onChange={(e) => setIssueDate(e.target.value)} />
          </Field>
          <Field label="Submission Due">
            <Input type="date" value={dueDate} onChange={(e) => setDueDate(e.target.value)} />
          </Field>
        </div>

        <Field label="Invite Suppliers" required>
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-1.5 max-h-32 overflow-y-auto border border-slate-200 rounded-lg p-2.5">
            {suppliers.map((s) => (
              <label key={s.id} className="flex items-center gap-2 text-xs text-slate-700 cursor-pointer">
                <input type="checkbox" checked={supplierIds.includes(s.id)} onChange={() => toggleSup(s.id)} />
                <span className="truncate">{s.name}</span>
              </label>
            ))}
            {suppliers.length === 0 && <p className="text-xs text-slate-400">No suppliers registered yet.</p>}
          </div>
        </Field>

        <div className="space-y-2">
          <div className="flex items-center justify-between">
            <span className="text-xs font-medium text-slate-700">RFQ Items</span>
            <Button type="button" variant="secondary" size="sm" onClick={() => setLines((p) => [...p, { productId: '', description: '', quantity: '1' }])}>
              <Plus className="h-3.5 w-3.5" /> Add Line
            </Button>
          </div>
          {lines.map((line, idx) => (
            <div key={idx} className="grid grid-cols-12 gap-2 items-center">
              <div className="col-span-8">
                <Select
                  required
                  value={line.productId}
                  onChange={(e) => {
                    const p = products.find((x) => x.id === e.target.value);
                    setLines((prev) => prev.map((x, i) => (i === idx ? { ...x, productId: e.target.value, description: p?.name ?? '' } : x)));
                  }}
                >
                  <option value="">Select product...</option>
                  {products.map((p) => (
                    <option key={p.id} value={p.id}>{p.sku} — {p.name}</option>
                  ))}
                </Select>
              </div>
              <div className="col-span-3">
                <Input type="number" step="0.0001" min="0.0001" required value={line.quantity} onChange={(e) => setLines((p) => p.map((x, i) => (i === idx ? { ...x, quantity: e.target.value } : x)))} />
              </div>
              <div className="col-span-1 text-right">
                {lines.length > 1 && (
                  <button type="button" onClick={() => setLines((p) => p.filter((_, i) => i !== idx))} className="text-slate-400 hover:text-red-600 p-1 cursor-pointer">
                    <Trash2 className="h-4 w-4" />
                  </button>
                )}
              </div>
            </div>
          ))}
        </div>

        <div className="flex justify-end gap-2 pt-2 border-t border-slate-200">
          <Button type="button" variant="secondary" onClick={onClose}>Cancel</Button>
          <Button type="submit" disabled={saving}>{saving ? 'Issuing...' : 'Issue RFQ'}</Button>
        </div>
      </form>
    </Modal>
  );
}

export function RfqCompareModal({
  open,
  onClose,
  businessId,
  rfqId,
  currency,
  warehouses,
  taxCodes,
  canApprove,
  onSaved,
  onNotify,
}: {
  open: boolean;
  onClose: () => void;
  businessId: string;
  rfqId: string | null;
  currency: string;
  warehouses: Warehouse[];
  taxCodes: TaxCode[];
  canApprove: boolean;
  onSaved: () => void;
  onNotify: (type: 'success' | 'error', msg: string) => void;
}) {
  const [data, setData] = useState<{
    rfq: { id: string; rfq_number: string; title: string; status: string; warehouse_id: string | null };
    lines: Array<{ id: string; product_id: string; sku: string; product_name: string; quantity: string }>;
    invitedSuppliers: Array<{ supplier_id: string; supplier_name: string; status: string }>;
    quotes: Array<{ id: string; quote_number: string; supplier_id: string; supplier_name: string; total_amount: string; lead_time_days: number; payment_terms_days: number; status: string }>;
    quoteLines: Array<{ quotation_id: string; product_id: string; unit_price: string; line_total: string }>;
  } | null>(null);
  const [showQuoteForm, setShowQuoteForm] = useState(false);
  const [supplierId, setSupplierId] = useState('');
  const [leadTimeDays, setLeadTimeDays] = useState('7');
  const [quotePrices, setQuotePrices] = useState<Record<string, string>>({});
  const [awardWh, setAwardWh] = useState(warehouses[0]?.id ?? '');
  const [saving, setSaving] = useState(false);

  const load = async () => {
    if (!rfqId) return;
    try {
      const res = await apiRequest<typeof data>(`/api/v1/businesses/${businessId}/procurement/rfqs/${rfqId}/compare`);
      setData(res);
      if (res?.invitedSuppliers[0] && !supplierId) setSupplierId(res.invitedSuppliers[0].supplier_id);
      if (res?.rfq?.warehouse_id) setAwardWh(res.rfq.warehouse_id);
    } catch (err) {
      onNotify('error', err instanceof Error ? err.message : 'Unable to load comparative statement.');
    }
  };

  useEffect(() => {
    if (open && rfqId) {
      void load();
      setShowQuoteForm(false);
    }
  }, [open, rfqId]);

  const submitQuote = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!data) return;
    setSaving(true);
    try {
      const defaultTax = taxCodes.find((t) => t.isDefault)?.id ?? null;
      await apiRequest(`/api/v1/businesses/${businessId}/procurement/rfqs/${data.rfq.id}/quotations`, {
        method: 'POST',
        body: JSON.stringify({
          supplierId,
          quoteDate: todayIso(),
          leadTimeDays: Number(leadTimeDays) || 7,
          lines: data.lines.map((l) => ({
            rfqLineId: l.id,
            productId: l.product_id,
            description: l.product_name,
            quantity: l.quantity,
            unitPrice: quotePrices[l.id] || '0',
            taxCodeId: defaultTax,
          })),
        }),
      });
      onNotify('success', 'Supplier quotation recorded.');
      setShowQuoteForm(false);
      await load();
      onSaved();
    } catch (err) {
      onNotify('error', err instanceof Error ? err.message : 'Unable to record quotation.');
    } finally {
      setSaving(false);
    }
  };

  const awardQuote = async (quotationId: string) => {
    setSaving(true);
    try {
      await apiRequest(`/api/v1/businesses/${businessId}/procurement/quotations/${quotationId}/award`, {
        method: 'POST',
        body: JSON.stringify({ warehouseId: awardWh || warehouses[0]?.id }),
      });
      onNotify('success', 'Quotation awarded and draft Purchase Order created.');
      onSaved();
      onClose();
    } catch (err) {
      onNotify('error', err instanceof Error ? err.message : 'Unable to award quotation.');
    } finally {
      setSaving(false);
    }
  };

  const lowestTotal = data?.quotes.length ? Math.min(...data.quotes.map((q) => Number(q.total_amount))) : null;

  return (
    <Modal open={open} onClose={onClose} title={data ? `Comparative Statement — ${data.rfq.rfq_number}` : 'RFQ Comparison'} maxWidth="max-w-5xl">
      {!data ? (
        <p className="text-sm text-slate-500 py-8 text-center">Loading comparative statement...</p>
      ) : (
        <div className="space-y-5">
          <div className="flex flex-wrap items-center justify-between gap-2 pb-3 border-b border-slate-200">
            <div>
              <p className="text-sm font-semibold text-slate-900">{data.rfq.title}</p>
              <p className="text-xs text-slate-500">
                Status: {data.rfq.status} · {data.invitedSuppliers.length} invited · {data.quotes.length} quotations received
              </p>
            </div>
            {data.rfq.status !== 'AWARDED' && (
              <Button size="sm" variant="secondary" onClick={() => setShowQuoteForm((s) => !s)}>
                <Plus className="h-3.5 w-3.5" /> Record Supplier Quote
              </Button>
            )}
          </div>

          {showQuoteForm && (
            <form onSubmit={submitQuote} className="rounded-lg border border-slate-200 bg-slate-50 p-4 space-y-3">
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                <Field label="Supplier" required>
                  <Select required value={supplierId} onChange={(e) => setSupplierId(e.target.value)}>
                    {data.invitedSuppliers.map((s) => (
                      <option key={s.supplier_id} value={s.supplier_id}>{s.supplier_name}</option>
                    ))}
                  </Select>
                </Field>
                <Field label="Lead Time (Days)">
                  <Input type="number" min="0" value={leadTimeDays} onChange={(e) => setLeadTimeDays(e.target.value)} />
                </Field>
              </div>
              <div className="space-y-2">
                {data.lines.map((l) => (
                  <div key={l.id} className="grid grid-cols-12 gap-2 items-center text-xs">
                    <span className="col-span-6 text-slate-800 truncate">{l.sku} — {l.product_name}</span>
                    <span className="col-span-2 text-right font-mono text-slate-500">Qty {formatQty(l.quantity)}</span>
                    <div className="col-span-4">
                      <Input
                        type="number"
                        step="0.01"
                        min="0"
                        required
                        placeholder="Quoted unit price"
                        value={quotePrices[l.id] ?? ''}
                        onChange={(e) => setQuotePrices((p) => ({ ...p, [l.id]: e.target.value }))}
                      />
                    </div>
                  </div>
                ))}
              </div>
              <div className="flex justify-end gap-2">
                <Button type="button" variant="secondary" size="sm" onClick={() => setShowQuoteForm(false)}>Cancel</Button>
                <Button type="submit" size="sm" disabled={saving}>Save Quotation</Button>
              </div>
            </form>
          )}

          {data.quotes.length === 0 ? (
            <p className="text-sm text-slate-500 py-6 text-center">No supplier quotations submitted yet.</p>
          ) : (
            <div className="overflow-x-auto border border-slate-200 rounded-lg">
              <table className="w-full text-xs">
                <thead className="bg-slate-50 text-slate-600 border-b border-slate-200">
                  <tr>
                    <th className="text-left px-3 py-2.5 font-medium">Item</th>
                    <th className="text-right px-3 py-2.5 font-medium">Qty</th>
                    {data.quotes.map((q) => (
                      <th key={q.id} className="text-right px-3 py-2.5 font-medium min-w-[150px]">
                        <div className="text-slate-900 font-semibold">{q.supplier_name}</div>
                        <div className="font-mono text-[11px] text-slate-500">{q.quote_number} · {q.lead_time_days}d</div>
                      </th>
                    ))}
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100">
                  {data.lines.map((l) => (
                    <tr key={l.id}>
                      <td className="px-3 py-2.5 text-slate-800">{l.product_name}</td>
                      <td className="px-3 py-2.5 text-right tabular-nums text-slate-600">{formatQty(l.quantity)}</td>
                      {data.quotes.map((q) => {
                        const ql = data.quoteLines.find((x) => x.quotation_id === q.id && x.product_id === l.product_id);
                        return (
                          <td key={q.id} className="px-3 py-2.5 text-right tabular-nums text-slate-800">
                            {ql ? formatMoney(ql.unit_price, currency) : '—'}
                          </td>
                        );
                      })}
                    </tr>
                  ))}
                  <tr className="bg-slate-50 font-semibold">
                    <td colSpan={2} className="px-3 py-2.5 text-slate-900">Total (Incl. Tax)</td>
                    {data.quotes.map((q) => {
                      const isLowest = lowestTotal !== null && Number(q.total_amount) === lowestTotal;
                      return (
                        <td key={q.id} className={`px-3 py-2.5 text-right tabular-nums ${isLowest ? 'text-emerald-700' : 'text-slate-900'}`}>
                          {formatMoney(q.total_amount, currency)}
                          {isLowest && <span className="block text-[10px] font-medium text-emerald-700">Lowest offer</span>}
                        </td>
                      );
                    })}
                  </tr>
                  {canApprove && data.rfq.status !== 'AWARDED' && (
                    <tr>
                      <td colSpan={2} className="px-3 py-2.5 text-slate-500">
                        <Select value={awardWh} onChange={(e) => setAwardWh(e.target.value)}>
                          {warehouses.map((w) => (
                            <option key={w.id} value={w.id}>{w.name}</option>
                          ))}
                        </Select>
                      </td>
                      {data.quotes.map((q) => (
                        <td key={q.id} className="px-3 py-2.5 text-right">
                          <Button size="sm" disabled={saving} onClick={() => awardQuote(q.id)}>Award & Create PO</Button>
                        </td>
                      ))}
                    </tr>
                  )}
                </tbody>
              </table>
            </div>
          )}
        </div>
      )}
    </Modal>
  );
}

export function NewPoModal({
  open,
  onClose,
  businessId,
  suppliers,
  warehouses,
  products,
  taxCodes,
  onSaved,
  onNotify,
}: {
  open: boolean;
  onClose: () => void;
  businessId: string;
  suppliers: SimpleContact[];
  warehouses: Warehouse[];
  products: SimpleProduct[];
  taxCodes: TaxCode[];
  onSaved: () => void;
  onNotify: (type: 'success' | 'error', msg: string) => void;
}) {
  const defaultTax = taxCodes.find((t) => t.isDefault)?.id ?? '';
  const [supplierId, setSupplierId] = useState('');
  const [warehouseId, setWarehouseId] = useState(warehouses[0]?.id ?? '');
  const [orderDate, setOrderDate] = useState(todayIso());
  const [expectedDeliveryDate, setExpectedDeliveryDate] = useState('');
  const [notes, setNotes] = useState('');
  const [lines, setLines] = useState([{ productId: '', description: '', quantity: '1', bonusQuantity: '0', unitPrice: '0', discountPercent: '0', taxCodeId: defaultTax }]);
  const [saving, setSaving] = useState(false);

  useEffect(() => {
    if (open && !warehouseId && warehouses[0]) setWarehouseId(warehouses[0].id);
  }, [open, warehouseId, warehouses]);

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setSaving(true);
    try {
      await apiRequest(`/api/v1/businesses/${businessId}/procurement/purchase-orders`, {
        method: 'POST',
        body: JSON.stringify({
          supplierId,
          warehouseId,
          orderDate,
          expectedDeliveryDate: expectedDeliveryDate || null,
          notes,
          lines: lines.filter((l) => l.productId).map((l) => ({ ...l, taxCodeId: l.taxCodeId || null })),
        }),
      });
      onNotify('success', 'Purchase order created in Draft status.');
      setLines([{ productId: '', description: '', quantity: '1', bonusQuantity: '0', unitPrice: '0', discountPercent: '0', taxCodeId: defaultTax }]);
      onSaved();
      onClose();
    } catch (err) {
      onNotify('error', err instanceof Error ? err.message : 'Unable to create purchase order.');
    } finally {
      setSaving(false);
    }
  };

  return (
    <Modal open={open} onClose={onClose} title="New Purchase Order" maxWidth="max-w-5xl">
      <form onSubmit={handleSubmit} className="space-y-4">
        <div className="grid grid-cols-1 sm:grid-cols-4 gap-3">
          <Field label="Supplier" required>
            <Select required value={supplierId} onChange={(e) => setSupplierId(e.target.value)}>
              <option value="">Select supplier</option>
              {suppliers.map((s) => (
                <option key={s.id} value={s.id}>{s.name}</option>
              ))}
            </Select>
          </Field>
          <Field label="Deliver To Warehouse" required>
            <Select required value={warehouseId} onChange={(e) => setWarehouseId(e.target.value)}>
              <option value="">Select warehouse</option>
              {warehouses.map((w) => (
                <option key={w.id} value={w.id}>{w.name}</option>
              ))}
            </Select>
          </Field>
          <Field label="Order Date" required>
            <Input type="date" required value={orderDate} onChange={(e) => setOrderDate(e.target.value)} />
          </Field>
          <Field label="Expected Delivery">
            <Input type="date" value={expectedDeliveryDate} onChange={(e) => setExpectedDeliveryDate(e.target.value)} />
          </Field>
        </div>

        <div className="space-y-2">
          <div className="flex items-center justify-between">
            <span className="text-xs font-medium text-slate-700">Order Lines</span>
            <Button type="button" variant="secondary" size="sm" onClick={() => setLines((p) => [...p, { productId: '', description: '', quantity: '1', bonusQuantity: '0', unitPrice: '0', discountPercent: '0', taxCodeId: defaultTax }])}>
              <Plus className="h-3.5 w-3.5" /> Add Line
            </Button>
          </div>
          {lines.map((line, idx) => (
            <div key={idx} className="grid grid-cols-12 gap-2 items-center">
              <div className="col-span-4">
                <Select
                  required
                  value={line.productId}
                  onChange={(e) => {
                    const p = products.find((x) => x.id === e.target.value);
                    setLines((prev) =>
                      prev.map((x, i) =>
                        i === idx ? { ...x, productId: e.target.value, description: p?.name ?? '', unitPrice: p?.costPrice ?? '0', taxCodeId: p?.taxCodeId ?? defaultTax } : x,
                      ),
                    );
                  }}
                >
                  <option value="">Product...</option>
                  {products.map((p) => (
                    <option key={p.id} value={p.id}>{p.sku} — {p.name}</option>
                  ))}
                </Select>
              </div>
              <div className="col-span-2"><Input type="number" step="0.01" min="0.01" placeholder="Qty" required value={line.quantity} onChange={(e) => setLines((p) => p.map((x, i) => (i === idx ? { ...x, quantity: e.target.value } : x)))} /></div>
              <div className="col-span-1"><Input type="number" step="0.01" min="0" placeholder="Free" value={line.bonusQuantity} onChange={(e) => setLines((p) => p.map((x, i) => (i === idx ? { ...x, bonusQuantity: e.target.value } : x)))} /></div>
              <div className="col-span-2"><Input type="number" step="0.01" min="0" placeholder="Price" required value={line.unitPrice} onChange={(e) => setLines((p) => p.map((x, i) => (i === idx ? { ...x, unitPrice: e.target.value } : x)))} /></div>
              <div className="col-span-2">
                <Select value={line.taxCodeId} onChange={(e) => setLines((p) => p.map((x, i) => (i === idx ? { ...x, taxCodeId: e.target.value } : x)))}>
                  <option value="">No Tax</option>
                  {taxCodes.map((t) => (
                    <option key={t.id} value={t.id}>{t.code} ({Number(t.rate)}%)</option>
                  ))}
                </Select>
              </div>
              <div className="col-span-1 text-right">
                {lines.length > 1 && (
                  <button type="button" onClick={() => setLines((p) => p.filter((_, i) => i !== idx))} className="text-slate-400 hover:text-red-600 p-1 cursor-pointer">
                    <Trash2 className="h-4 w-4" />
                  </button>
                )}
              </div>
            </div>
          ))}
        </div>

        <Field label="Notes">
          <RichTextEditor
            compact
            value={notes}
            onChange={setNotes}
            placeholder="Delivery schedule, supplier instructions, incoterms, or payment conditions..."
          />
        </Field>
        <div className="flex justify-end gap-2 pt-2 border-t border-slate-200">
          <Button type="button" variant="secondary" onClick={onClose}>Cancel</Button>
          <Button type="submit" disabled={saving}>{saving ? 'Saving...' : 'Create Purchase Order'}</Button>
        </div>
      </form>
    </Modal>
  );
}

export function NewGrnModal({
  open,
  onClose,
  businessId,
  suppliers,
  warehouses,
  products,
  openPos,
  initialPoId,
  onSaved,
  onNotify,
}: {
  open: boolean;
  onClose: () => void;
  businessId: string;
  suppliers: SimpleContact[];
  warehouses: Warehouse[];
  products: SimpleProduct[];
  openPos: SimpleOpenPo[];
  initialPoId?: string | null;
  onSaved: () => void;
  onNotify: (type: 'success' | 'error', msg: string) => void;
}) {
  const [purchaseOrderId, setPurchaseOrderId] = useState(initialPoId ?? '');
  const [supplierId, setSupplierId] = useState('');
  const [warehouseId, setWarehouseId] = useState(warehouses[0]?.id ?? '');
  const [receivedDate, setReceivedDate] = useState(todayIso());
  const [deliveryNoteRef, setDeliveryNoteRef] = useState('');
  const [onTimeRating, setOnTimeRating] = useState('5');
  const [qualityRating, setQualityRating] = useState('5');
  const [lines, setLines] = useState<Array<{ purchaseOrderLineId?: string; productId: string; receivedQty: string; bonusQty: string; unitCost: string; batchNumber: string; expiryDate: string }>>([
    { productId: '', receivedQty: '1', bonusQty: '0', unitCost: '0', batchNumber: '', expiryDate: '' },
  ]);
  const [saving, setSaving] = useState(false);

  const loadPoLines = async (poId: string) => {
    setPurchaseOrderId(poId);
    if (!poId) return;
    try {
      const res = await apiRequest<{
        purchaseOrder: { supplierId: string; warehouseId: string };
        lines: Array<{ id: string; product_id: string; quantity: string; qty_received: string; bonus_quantity: string; unit_price: string }>;
      }>(`/api/v1/businesses/${businessId}/procurement/purchase-orders/${poId}`);
      setSupplierId(res.purchaseOrder.supplierId);
      setWarehouseId(res.purchaseOrder.warehouseId);
      setLines(
        res.lines
          .filter((l) => Number(l.quantity) > Number(l.qty_received))
          .map((l) => ({
            purchaseOrderLineId: l.id,
            productId: l.product_id,
            receivedQty: String(Number(l.quantity) - Number(l.qty_received)),
            bonusQty: String(Number(l.bonus_quantity || 0)),
            unitCost: l.unit_price,
            batchNumber: '',
            expiryDate: '',
          })),
      );
    } catch (err) {
      onNotify('error', err instanceof Error ? err.message : 'Unable to load PO lines.');
    }
  };

  useEffect(() => {
    if (open && initialPoId) {
      void loadPoLines(initialPoId);
    } else if (open && !warehouseId && warehouses[0]) {
      setWarehouseId(warehouses[0].id);
    }
  }, [open, initialPoId]);

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setSaving(true);
    try {
      await apiRequest(`/api/v1/businesses/${businessId}/procurement/grns`, {
        method: 'POST',
        body: JSON.stringify({
          warehouseId,
          supplierId,
          purchaseOrderId: purchaseOrderId || null,
          receivedDate,
          deliveryNoteRef,
          onTimeRating: Number(onTimeRating),
          qualityRating: Number(qualityRating),
          lines: lines
            .filter((l) => l.productId)
            .map((l) => ({
              purchaseOrderLineId: l.purchaseOrderLineId || null,
              productId: l.productId,
              receivedQty: l.receivedQty,
              bonusQty: l.bonusQty || '0',
              unitCost: l.unitCost,
              batchNumber: l.batchNumber || null,
              expiryDate: l.expiryDate || null,
            })),
        }),
      });
      onNotify('success', 'GRN posted. Stock FIFO layers and GL (Dr Inventory / Cr GRNI) updated.');
      onSaved();
      onClose();
    } catch (err) {
      onNotify('error', err instanceof Error ? err.message : 'Unable to post GRN.');
    } finally {
      setSaving(false);
    }
  };

  return (
    <Modal open={open} onClose={onClose} title="Receive Goods (GRN)" maxWidth="max-w-5xl">
      <form onSubmit={handleSubmit} className="space-y-4">
        <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
          <Field label="Against Approved PO (Optional)">
            <Select value={purchaseOrderId} onChange={(e) => loadPoLines(e.target.value)}>
              <option value="">Direct Receipt (No PO)</option>
              {openPos.map((p) => (
                <option key={p.id} value={p.id}>{p.po_number} — {p.supplier_name}</option>
              ))}
            </Select>
          </Field>
          <Field label="Supplier" required>
            <Select required value={supplierId} onChange={(e) => setSupplierId(e.target.value)}>
              <option value="">Select supplier</option>
              {suppliers.map((s) => (
                <option key={s.id} value={s.id}>{s.name}</option>
              ))}
            </Select>
          </Field>
          <Field label="Receiving Warehouse" required>
            <Select required value={warehouseId} onChange={(e) => setWarehouseId(e.target.value)}>
              <option value="">Select warehouse</option>
              {warehouses.map((w) => (
                <option key={w.id} value={w.id}>{w.name}</option>
              ))}
            </Select>
          </Field>
        </div>
        <div className="grid grid-cols-2 sm:grid-cols-4 gap-3">
          <Field label="Received Date" required>
            <Input type="date" required value={receivedDate} onChange={(e) => setReceivedDate(e.target.value)} />
          </Field>
          <Field label="Delivery Note Ref">
            <Input value={deliveryNoteRef} onChange={(e) => setDeliveryNoteRef(e.target.value)} placeholder="DN-001" />
          </Field>
          <Field label="On-Time Rating (1–5)">
            <Select value={onTimeRating} onChange={(e) => setOnTimeRating(e.target.value)}>
              {[5, 4, 3, 2, 1].map((n) => <option key={n} value={n}>{n} / 5</option>)}
            </Select>
          </Field>
          <Field label="Quality Rating (1–5)">
            <Select value={qualityRating} onChange={(e) => setQualityRating(e.target.value)}>
              {[5, 4, 3, 2, 1].map((n) => <option key={n} value={n}>{n} / 5</option>)}
            </Select>
          </Field>
        </div>

        <div className="space-y-2">
          <div className="flex items-center justify-between">
            <span className="text-xs font-medium text-slate-700">Received Lines (Bonus items enter FIFO at zero cost)</span>
            <Button type="button" variant="secondary" size="sm" onClick={() => setLines((p) => [...p, { productId: '', receivedQty: '1', bonusQty: '0', unitCost: '0', batchNumber: '', expiryDate: '' }])}>
              <Plus className="h-3.5 w-3.5" /> Add Line
            </Button>
          </div>
          {lines.map((line, idx) => (
            <div key={idx} className="grid grid-cols-12 gap-2 items-center">
              <div className="col-span-4">
                <Select
                  required
                  value={line.productId}
                  onChange={(e) => {
                    const p = products.find((x) => x.id === e.target.value);
                    setLines((prev) => prev.map((x, i) => (i === idx ? { ...x, productId: e.target.value, unitCost: p?.costPrice ?? '0' } : x)));
                  }}
                >
                  <option value="">Product...</option>
                  {products.map((p) => <option key={p.id} value={p.id}>{p.sku} — {p.name}</option>)}
                </Select>
              </div>
              <div className="col-span-2"><Input type="number" step="0.01" min="0" placeholder="Recv" required value={line.receivedQty} onChange={(e) => setLines((p) => p.map((x, i) => (i === idx ? { ...x, receivedQty: e.target.value } : x)))} /></div>
              <div className="col-span-1"><Input type="number" step="0.01" min="0" placeholder="Free" value={line.bonusQty} onChange={(e) => setLines((p) => p.map((x, i) => (i === idx ? { ...x, bonusQty: e.target.value } : x)))} /></div>
              <div className="col-span-2"><Input type="number" step="0.01" min="0" placeholder="Unit cost" required value={line.unitCost} onChange={(e) => setLines((p) => p.map((x, i) => (i === idx ? { ...x, unitCost: e.target.value } : x)))} /></div>
              <div className="col-span-2"><Input placeholder="Batch #" value={line.batchNumber} onChange={(e) => setLines((p) => p.map((x, i) => (i === idx ? { ...x, batchNumber: e.target.value } : x)))} /></div>
              <div className="col-span-1 text-right">
                {lines.length > 1 && (
                  <button type="button" onClick={() => setLines((p) => p.filter((_, i) => i !== idx))} className="text-slate-400 hover:text-red-600 p-1 cursor-pointer">
                    <Trash2 className="h-4 w-4" />
                  </button>
                )}
              </div>
            </div>
          ))}
        </div>

        <div className="flex justify-end gap-2 pt-2 border-t border-slate-200">
          <Button type="button" variant="secondary" onClick={onClose}>Cancel</Button>
          <Button type="submit" disabled={saving}>{saving ? 'Posting...' : 'Post GRN'}</Button>
        </div>
      </form>
    </Modal>
  );
}

export function NewSupplierInvoiceModal({
  open,
  onClose,
  businessId,
  suppliers,
  products,
  grns,
  taxCodes,
  canApprove,
  onSaved,
  onNotify,
}: {
  open: boolean;
  onClose: () => void;
  businessId: string;
  suppliers: SimpleContact[];
  products: SimpleProduct[];
  grns: SimpleGrn[];
  taxCodes: TaxCode[];
  canApprove: boolean;
  onSaved: () => void;
  onNotify: (type: 'success' | 'error', msg: string) => void;
}) {
  const defaultTax = taxCodes.find((t) => t.isDefault)?.id ?? '';
  const [grnId, setGrnId] = useState('');
  const [purchaseOrderId, setPurchaseOrderId] = useState<string | null>(null);
  const [supplierId, setSupplierId] = useState('');
  const [supplierInvoiceRef, setSupplierInvoiceRef] = useState('');
  const [invoiceDate, setInvoiceDate] = useState(todayIso());
  const [dueDate, setDueDate] = useState(() => new Date(Date.now() + 30 * 86400000).toISOString().slice(0, 10));
  const [overrideVariance, setOverrideVariance] = useState(false);
  const [lines, setLines] = useState<Array<{ purchaseOrderLineId?: string | null; grnLineId?: string | null; productId?: string | null; description: string; quantity: string; unitPrice: string; taxCodeId: string }>>([
    { description: '', quantity: '1', unitPrice: '0', taxCodeId: defaultTax },
  ]);
  const [saving, setSaving] = useState(false);

  const loadGrn = async (id: string) => {
    setGrnId(id);
    if (!id) {
      setPurchaseOrderId(null);
      return;
    }
    try {
      const res = await apiRequest<{
        grn: { supplierId: string; purchaseOrderId: string | null };
        lines: Array<{ id: string; purchase_order_line_id: string | null; product_id: string; product_name: string; received_qty: string; unit_cost: string; tax_code_id: string | null }>;
      }>(`/api/v1/businesses/${businessId}/procurement/grns/${id}`);
      setSupplierId(res.grn.supplierId);
      setPurchaseOrderId(res.grn.purchaseOrderId);
      setLines(
        res.lines.map((l) => ({
          purchaseOrderLineId: l.purchase_order_line_id,
          grnLineId: l.id,
          productId: l.product_id,
          description: l.product_name,
          quantity: l.received_qty,
          unitPrice: l.unit_cost,
          taxCodeId: l.tax_code_id || defaultTax,
        })),
      );
    } catch (err) {
      onNotify('error', err instanceof Error ? err.message : 'Unable to load GRN lines.');
    }
  };

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setSaving(true);
    try {
      await apiRequest(`/api/v1/businesses/${businessId}/procurement/invoices`, {
        method: 'POST',
        body: JSON.stringify({
          supplierId,
          purchaseOrderId,
          grnId: grnId || null,
          supplierInvoiceRef,
          invoiceDate,
          dueDate,
          overrideVariance,
          lines: lines.map((l) => ({ ...l, taxCodeId: l.taxCodeId || null })),
        }),
      });
      onNotify('success', 'Supplier invoice posted to Accounts Payable & VAT Input Ledger.');
      setSupplierInvoiceRef('');
      setGrnId('');
      setPurchaseOrderId(null);
      onSaved();
      onClose();
    } catch (err) {
      onNotify('error', err instanceof Error ? err.message : 'Unable to post supplier invoice.');
    } finally {
      setSaving(false);
    }
  };

  return (
    <Modal open={open} onClose={onClose} title="Post Supplier Invoice (3-Way Matching)" maxWidth="max-w-5xl">
      <form onSubmit={handleSubmit} className="space-y-4">
        <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
          <Field label="Link to GRN (Enables 3-Way Match)">
            <Select value={grnId} onChange={(e) => loadGrn(e.target.value)}>
              <option value="">Direct Supplier Bill (Expense / Service)</option>
              {grns.map((g) => (
                <option key={g.id} value={g.id}>{g.grn_number} — {g.supplier_name}</option>
              ))}
            </Select>
          </Field>
          <Field label="Supplier" required>
            <Select required value={supplierId} onChange={(e) => setSupplierId(e.target.value)}>
              <option value="">Select supplier</option>
              {suppliers.map((s) => <option key={s.id} value={s.id}>{s.name}</option>)}
            </Select>
          </Field>
        </div>
        <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
          <Field label="Supplier Invoice / Tax Ref" required>
            <Input required value={supplierInvoiceRef} onChange={(e) => setSupplierInvoiceRef(e.target.value)} placeholder="SUP-INV-2026-041" />
          </Field>
          <Field label="Invoice Date" required>
            <Input type="date" required value={invoiceDate} onChange={(e) => setInvoiceDate(e.target.value)} />
          </Field>
          <Field label="Due Date" required>
            <Input type="date" required value={dueDate} onChange={(e) => setDueDate(e.target.value)} />
          </Field>
        </div>

        <div className="space-y-2">
          <div className="flex items-center justify-between">
            <span className="text-xs font-medium text-slate-700">Invoice Lines</span>
            <Button type="button" variant="secondary" size="sm" onClick={() => setLines((p) => [...p, { description: '', quantity: '1', unitPrice: '0', taxCodeId: defaultTax }])}>
              <Plus className="h-3.5 w-3.5" /> Add Line
            </Button>
          </div>
          {lines.map((line, idx) => (
            <div key={idx} className="grid grid-cols-12 gap-2 items-center">
              <div className="col-span-5">
                <Input required placeholder="Description" value={line.description} onChange={(e) => setLines((p) => p.map((x, i) => (i === idx ? { ...x, description: e.target.value } : x)))} list="proc-prod-list" />
              </div>
              <div className="col-span-2"><Input type="number" step="0.01" min="0.01" required value={line.quantity} onChange={(e) => setLines((p) => p.map((x, i) => (i === idx ? { ...x, quantity: e.target.value } : x)))} /></div>
              <div className="col-span-2"><Input type="number" step="0.01" min="0" required value={line.unitPrice} onChange={(e) => setLines((p) => p.map((x, i) => (i === idx ? { ...x, unitPrice: e.target.value } : x)))} /></div>
              <div className="col-span-2">
                <Select value={line.taxCodeId} onChange={(e) => setLines((p) => p.map((x, i) => (i === idx ? { ...x, taxCodeId: e.target.value } : x)))}>
                  <option value="">No Tax</option>
                  {taxCodes.map((t) => <option key={t.id} value={t.id}>{t.code} ({Number(t.rate)}%)</option>)}
                </Select>
              </div>
              <div className="col-span-1 text-right">
                {lines.length > 1 && (
                  <button type="button" onClick={() => setLines((p) => p.filter((_, i) => i !== idx))} className="text-slate-400 hover:text-red-600 p-1 cursor-pointer">
                    <Trash2 className="h-4 w-4" />
                  </button>
                )}
              </div>
            </div>
          ))}
          <datalist id="proc-prod-list">
            {products.map((p) => <option key={p.id} value={p.name} />)}
          </datalist>
        </div>

        {canApprove && grnId && (
          <label className="flex items-center gap-2 text-xs text-slate-700 cursor-pointer">
            <input type="checkbox" checked={overrideVariance} onChange={(e) => setOverrideVariance(e.target.checked)} />
            Approve override if 3-Way Match variance exceeds tolerance
          </label>
        )}

        <div className="flex justify-end gap-2 pt-2 border-t border-slate-200">
          <Button type="button" variant="secondary" onClick={onClose}>Cancel</Button>
          <Button type="submit" disabled={saving}>{saving ? 'Posting...' : 'Post Supplier Invoice'}</Button>
        </div>
      </form>
    </Modal>
  );
}

export function NewReturnModal({
  open,
  onClose,
  businessId,
  suppliers,
  warehouses,
  products,
  taxCodes,
  onSaved,
  onNotify,
}: {
  open: boolean;
  onClose: () => void;
  businessId: string;
  suppliers: SimpleContact[];
  warehouses: Warehouse[];
  products: SimpleProduct[];
  taxCodes: TaxCode[];
  onSaved: () => void;
  onNotify: (type: 'success' | 'error', msg: string) => void;
}) {
  const defaultTax = taxCodes.find((t) => t.isDefault)?.id ?? '';
  const [supplierId, setSupplierId] = useState('');
  const [warehouseId, setWarehouseId] = useState(warehouses[0]?.id ?? '');
  const [returnDate, setReturnDate] = useState(todayIso());
  const [reason, setReason] = useState('');
  const [lines, setLines] = useState([{ productId: '', quantity: '1', unitCost: '0', taxCodeId: defaultTax }]);
  const [saving, setSaving] = useState(false);

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setSaving(true);
    try {
      await apiRequest(`/api/v1/businesses/${businessId}/procurement/returns`, {
        method: 'POST',
        body: JSON.stringify({
          supplierId,
          warehouseId,
          returnDate,
          reason,
          lines: lines.filter((l) => l.productId).map((l) => ({ ...l, taxCodeId: l.taxCodeId || null })),
        }),
      });
      onNotify('success', 'Purchase return / Debit note posted. Stock and AP reduced.');
      setReason('');
      onSaved();
      onClose();
    } catch (err) {
      onNotify('error', err instanceof Error ? err.message : 'Unable to post purchase return.');
    } finally {
      setSaving(false);
    }
  };

  return (
    <Modal open={open} onClose={onClose} title="New Purchase Return / Debit Note" maxWidth="max-w-3xl">
      <form onSubmit={handleSubmit} className="space-y-4">
        <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
          <Field label="Supplier" required>
            <Select required value={supplierId} onChange={(e) => setSupplierId(e.target.value)}>
              <option value="">Select supplier</option>
              {suppliers.map((s) => <option key={s.id} value={s.id}>{s.name}</option>)}
            </Select>
          </Field>
          <Field label="Return From Warehouse" required>
            <Select required value={warehouseId} onChange={(e) => setWarehouseId(e.target.value)}>
              {warehouses.map((w) => <option key={w.id} value={w.id}>{w.name}</option>)}
            </Select>
          </Field>
          <Field label="Return Date" required>
            <Input type="date" required value={returnDate} onChange={(e) => setReturnDate(e.target.value)} />
          </Field>
        </div>
        <Field label="Reason" required>
          <Input required value={reason} onChange={(e) => setReason(e.target.value)} placeholder="Damaged goods / wrong specification" />
        </Field>
        <div className="space-y-2">
          {lines.map((line, idx) => (
            <div key={idx} className="grid grid-cols-12 gap-2 items-center">
              <div className="col-span-5">
                <Select
                  required
                  value={line.productId}
                  onChange={(e) => {
                    const p = products.find((x) => x.id === e.target.value);
                    setLines((prev) => prev.map((x, i) => (i === idx ? { ...x, productId: e.target.value, unitCost: p?.costPrice ?? '0' } : x)));
                  }}
                >
                  <option value="">Product...</option>
                  {products.map((p) => <option key={p.id} value={p.id}>{p.sku} — {p.name}</option>)}
                </Select>
              </div>
              <div className="col-span-2"><Input type="number" step="0.01" min="0.01" required value={line.quantity} onChange={(e) => setLines((p) => p.map((x, i) => (i === idx ? { ...x, quantity: e.target.value } : x)))} /></div>
              <div className="col-span-2"><Input type="number" step="0.01" min="0" required value={line.unitCost} onChange={(e) => setLines((p) => p.map((x, i) => (i === idx ? { ...x, unitCost: e.target.value } : x)))} /></div>
              <div className="col-span-3">
                <Select value={line.taxCodeId} onChange={(e) => setLines((p) => p.map((x, i) => (i === idx ? { ...x, taxCodeId: e.target.value } : x)))}>
                  <option value="">No Tax</option>
                  {taxCodes.map((t) => <option key={t.id} value={t.id}>{t.code}</option>)}
                </Select>
              </div>
            </div>
          ))}
        </div>
        <div className="flex justify-end gap-2 pt-2 border-t border-slate-200">
          <Button type="button" variant="secondary" onClick={onClose}>Cancel</Button>
          <Button type="submit" disabled={saving}>{saving ? 'Posting...' : 'Post Debit Note'}</Button>
        </div>
      </form>
    </Modal>
  );
}

export function NewPaymentModal({
  open,
  onClose,
  businessId,
  currency,
  suppliers,
  openInvoices,
  paymentAccounts,
  onSaved,
  onNotify,
}: {
  open: boolean;
  onClose: () => void;
  businessId: string;
  currency: string;
  suppliers: SimpleContact[];
  openInvoices: SimpleOpenInvoice[];
  paymentAccounts: SimplePaymentAccount[];
  onSaved: () => void;
  onNotify: (type: 'success' | 'error', msg: string) => void;
}) {
  const [supplierId, setSupplierId] = useState('');
  const [paymentDate, setPaymentDate] = useState(todayIso());
  const [paymentMethod, setPaymentMethod] = useState<'BANK_TRANSFER' | 'CASH' | 'MOBILE_MONEY' | 'CHEQUE'>('BANK_TRANSFER');
  const [creditAccountId, setCreditAccountId] = useState('');
  const [reference, setReference] = useState('');
  const [allocMap, setAllocMap] = useState<Record<string, string>>({});
  const [saving, setSaving] = useState(false);

  const supplierInvs = openInvoices.filter((i) => i.supplier_id === supplierId && Number(i.balance_due) > 0);
  const totalAllocated = Object.entries(allocMap).reduce((sum, [id, val]) => {
    const exists = supplierInvs.some((i) => i.id === id);
    return exists ? sum + (Number(val) || 0) : sum;
  }, 0);

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    const allocations = supplierInvs
      .map((i) => ({ invoiceId: i.id, amount: allocMap[i.id] || '0' }))
      .filter((a) => Number(a.amount) > 0);
    if (allocations.length === 0) {
      onNotify('error', 'Enter a payment allocation for at least one open invoice.');
      return;
    }
    setSaving(true);
    try {
      await apiRequest(`/api/v1/businesses/${businessId}/procurement/payments`, {
        method: 'POST',
        body: JSON.stringify({
          supplierId,
          paymentDate,
          paymentMethod,
          creditAccountId: creditAccountId || null,
          reference,
          allocations,
        }),
      });
      onNotify('success', 'Payment voucher posted. Accounts Payable and Cash/Bank updated.');
      setAllocMap({});
      setReference('');
      onSaved();
      onClose();
    } catch (err) {
      onNotify('error', err instanceof Error ? err.message : 'Unable to post payment.');
    } finally {
      setSaving(false);
    }
  };

  return (
    <Modal open={open} onClose={onClose} title="Record Supplier Payment Voucher" maxWidth="max-w-3xl">
      <form onSubmit={handleSubmit} className="space-y-4">
        <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
          <Field label="Supplier" required>
            <Select required value={supplierId} onChange={(e) => { setSupplierId(e.target.value); setAllocMap({}); }}>
              <option value="">Select supplier</option>
              {suppliers.map((s) => <option key={s.id} value={s.id}>{s.name}</option>)}
            </Select>
          </Field>
          <Field label="Payment Date" required>
            <Input type="date" required value={paymentDate} onChange={(e) => setPaymentDate(e.target.value)} />
          </Field>
        </div>
        <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
          <Field label="Method">
            <Select value={paymentMethod} onChange={(e) => setPaymentMethod(e.target.value as 'BANK_TRANSFER' | 'CASH' | 'MOBILE_MONEY' | 'CHEQUE')}>
              <option value="BANK_TRANSFER">Bank Transfer</option>
              <option value="MOBILE_MONEY">Mobile Money (M-Pesa / Tigo)</option>
              <option value="CASH">Cash</option>
              <option value="CHEQUE">Cheque</option>
            </Select>
          </Field>
          <Field label="Paid From Account">
            <Select value={creditAccountId} onChange={(e) => setCreditAccountId(e.target.value)}>
              <option value="">Default for method</option>
              {paymentAccounts.map((a) => <option key={a.id} value={a.id}>{a.code} — {a.name}</option>)}
            </Select>
          </Field>
          <Field label="Reference / Txn ID">
            <Input value={reference} onChange={(e) => setReference(e.target.value)} placeholder="CRDB-TXN-8941" />
          </Field>
        </div>

        <div className="border border-slate-200 rounded-lg overflow-hidden">
          <div className="bg-slate-50 px-3 py-2 text-xs font-medium text-slate-700 border-b border-slate-200 flex justify-between">
            <span>Allocate to Open Supplier Invoices</span>
            <span className="tabular-nums font-semibold text-slate-900">Total: {formatMoney(totalAllocated, currency)}</span>
          </div>
          {supplierInvs.length === 0 ? (
            <p className="text-xs text-slate-400 p-4 text-center">No unpaid invoices for the selected supplier.</p>
          ) : (
            <div className="divide-y divide-slate-100">
              {supplierInvs.map((inv) => (
                <div key={inv.id} className="grid grid-cols-12 gap-2 px-3 py-2 items-center text-xs">
                  <div className="col-span-5">
                    <span className="font-mono font-medium text-slate-900">{inv.invoice_number}</span>
                    <span className="text-slate-500 ml-2">Ref: {inv.supplier_invoice_ref}</span>
                  </div>
                  <div className="col-span-3 text-right tabular-nums text-slate-600">
                    Due {formatMoney(inv.balance_due, currency)}
                  </div>
                  <div className="col-span-4 flex items-center gap-1.5">
                    <Input
                      type="number"
                      step="0.01"
                      min="0"
                      max={Number(inv.balance_due)}
                      placeholder="0.00"
                      value={allocMap[inv.id] ?? ''}
                      onChange={(e) => setAllocMap((m) => ({ ...m, [inv.id]: e.target.value }))}
                    />
                    <Button type="button" variant="secondary" size="sm" onClick={() => setAllocMap((m) => ({ ...m, [inv.id]: inv.balance_due }))}>
                      Full
                    </Button>
                  </div>
                </div>
              ))}
            </div>
          )}
        </div>

        <div className="flex justify-end gap-2 pt-2 border-t border-slate-200">
          <Button type="button" variant="secondary" onClick={onClose}>Cancel</Button>
          <Button type="submit" disabled={saving || totalAllocated <= 0}>{saving ? 'Posting...' : 'Post Payment Voucher'}</Button>
        </div>
      </form>
    </Modal>
  );
}
