import { useEffect, useMemo, useState } from 'react';
import { Plus, Printer, Trash2 } from 'lucide-react';
import { apiRequest, formatDateEAT, formatMoney } from '../../../lib/api.ts';
import type { TaxCode, Warehouse } from '../../../types/erp.ts';
import { Button, Field, Input, Modal, Select } from '../../ui/Primitives.tsx';
import { RichTextEditor, RichTextPreview } from '../../ui/RichTextEditor.tsx';

export interface SalesContact {
  id: string;
  code: string;
  name: string;
  contactType: string;
  creditLimit?: string;
  paymentTermsDays?: number;
}

export interface SalesProduct {
  id: string;
  sku: string;
  barcode?: string | null;
  name: string;
  productType: string;
  sellingPrice: string;
  costPrice: string;
  taxCodeId?: string | null;
  trackInventory: boolean;
}

export interface SalesAccount {
  id: string;
  code: string;
  name: string;
  subType: string;
}

interface LineDraft {
  productId: string;
  description: string;
  quantity: string;
  unitPrice: string;
  discountPercent: string;
  taxCodeId: string;
}

function todayIso() {
  return new Date().toISOString().slice(0, 10);
}

function makeUuidLike(): string {
  if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') {
    return crypto.randomUUID();
  }
  return `sale-${Date.now()}-${Math.random().toString(36).slice(2, 10)}`;
}

function calcLinePreview(line: LineDraft, taxCodes: TaxCode[], taxInclusive: boolean) {
  const qty = Number(line.quantity || 0);
  const price = Number(line.unitPrice || 0);
  const disc = Number(line.discountPercent || 0);
  const tc = taxCodes.find((t) => t.id === line.taxCodeId);
  const rate = tc ? Number(tc.rate) : 0;
  const gross = qty * price;
  const discAmt = gross * (disc / 100);
  const afterDisc = gross - discAmt;
  if (taxInclusive && rate > 0) {
    const net = afterDisc / (1 + rate / 100);
    return { net, tax: afterDisc - net, total: afterDisc, discAmt };
  }
  const tax = afterDisc * (rate / 100);
  return { net: afterDisc, tax, total: afterDisc + tax, discAmt };
}

function LineItemsEditor({
  lines,
  setLines,
  products,
  taxCodes,
  currency,
  taxInclusive,
}: {
  lines: LineDraft[];
  setLines: (next: LineDraft[]) => void;
  products: SalesProduct[];
  taxCodes: TaxCode[];
  currency: string;
  taxInclusive: boolean;
}) {
  const update = (idx: number, patch: Partial<LineDraft>) => {
    setLines(lines.map((l, i) => (i === idx ? { ...l, ...patch } : l)));
  };

  const totals = useMemo(() => {
    return lines.reduce(
      (acc, l) => {
        const c = calcLinePreview(l, taxCodes, taxInclusive);
        return { net: acc.net + c.net, tax: acc.tax + c.tax, total: acc.total + c.total };
      },
      { net: 0, tax: 0, total: 0 },
    );
  }, [lines, taxCodes, taxInclusive]);

  return (
    <div className="space-y-2.5">
      <div className="flex items-center justify-between">
        <span className="text-xs font-semibold text-slate-700">Line Items</span>
        <Button
          size="sm"
          variant="secondary"
          onClick={() =>
            setLines([
              ...lines,
              { productId: '', description: '', quantity: '1', unitPrice: '0', discountPercent: '0', taxCodeId: '' },
            ])
          }
        >
          <Plus className="h-3.5 w-3.5" /> Add Line
        </Button>
      </div>
      <div className="overflow-x-auto rounded-lg border border-slate-200">
        <table className="w-full text-xs">
          <thead className="bg-slate-50 border-b border-slate-200 text-slate-600">
            <tr>
              <th className="px-2.5 py-2 text-left font-semibold min-w-[200px]">Product / Service</th>
              <th className="px-2 py-2 text-right font-semibold w-20">Qty</th>
              <th className="px-2 py-2 text-right font-semibold w-28">Unit Price</th>
              <th className="px-2 py-2 text-right font-semibold w-20">Disc %</th>
              <th className="px-2 py-2 text-left font-semibold w-32">Tax</th>
              <th className="px-2.5 py-2 text-right font-semibold w-28">Total</th>
              <th className="px-2 py-2 w-8" />
            </tr>
          </thead>
          <tbody className="divide-y divide-slate-100">
            {lines.map((line, idx) => {
              const c = calcLinePreview(line, taxCodes, taxInclusive);
              return (
                <tr key={idx}>
                  <td className="p-1.5">
                    <Select
                      value={line.productId}
                      onChange={(e) => {
                        const prod = products.find((p) => p.id === e.target.value);
                        update(idx, {
                          productId: e.target.value,
                          description: prod?.name ?? '',
                          unitPrice: prod?.sellingPrice ?? '0',
                          taxCodeId: prod?.taxCodeId ?? '',
                        });
                      }}
                      className="text-xs py-1.5"
                    >
                      <option value="">Select item...</option>
                      {products.map((p) => (
                        <option key={p.id} value={p.id}>
                          {p.sku} — {p.name}
                        </option>
                      ))}
                    </Select>
                  </td>
                  <td className="p-1.5">
                    <Input
                      type="number"
                      min="0.0001"
                      step="any"
                      value={line.quantity}
                      onChange={(e) => update(idx, { quantity: e.target.value })}
                      className="text-right text-xs py-1.5 tabular-nums"
                    />
                  </td>
                  <td className="p-1.5">
                    <Input
                      type="number"
                      min="0"
                      step="any"
                      value={line.unitPrice}
                      onChange={(e) => update(idx, { unitPrice: e.target.value })}
                      className="text-right text-xs py-1.5 tabular-nums"
                    />
                  </td>
                  <td className="p-1.5">
                    <Input
                      type="number"
                      min="0"
                      max="100"
                      step="any"
                      value={line.discountPercent}
                      onChange={(e) => update(idx, { discountPercent: e.target.value })}
                      className="text-right text-xs py-1.5 tabular-nums"
                    />
                  </td>
                  <td className="p-1.5">
                    <Select
                      value={line.taxCodeId}
                      onChange={(e) => update(idx, { taxCodeId: e.target.value })}
                      className="text-xs py-1.5"
                    >
                      <option value="">No Tax</option>
                      {taxCodes.map((tc) => (
                        <option key={tc.id} value={tc.id}>
                          {tc.code} ({Number(tc.rate)}%)
                        </option>
                      ))}
                    </Select>
                  </td>
                  <td className="px-2.5 py-2 text-right font-medium tabular-nums text-slate-800">
                    {formatMoney(c.total, currency)}
                  </td>
                  <td className="p-1 text-center">
                    {lines.length > 1 && (
                      <button
                        type="button"
                        onClick={() => setLines(lines.filter((_, i) => i !== idx))}
                        className="p-1 text-slate-400 hover:text-red-600 cursor-pointer"
                        aria-label="Remove line"
                      >
                        <Trash2 className="h-3.5 w-3.5" />
                      </button>
                    )}
                  </td>
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>
      <div className="flex justify-end">
        <div className="w-64 space-y-1 text-xs">
          <div className="flex justify-between text-slate-600">
            <span>Net Subtotal</span>
            <span className="tabular-nums font-medium">{formatMoney(totals.net, currency)}</span>
          </div>
          <div className="flex justify-between text-slate-600">
            <span>VAT / Tax</span>
            <span className="tabular-nums font-medium">{formatMoney(totals.tax, currency)}</span>
          </div>
          <div className="flex justify-between text-sm font-semibold text-slate-900 border-t border-slate-200 pt-1">
            <span>Total ({currency})</span>
            <span className="tabular-nums">{formatMoney(totals.total, currency)}</span>
          </div>
        </div>
      </div>
    </div>
  );
}

// =============================================================================
// 1. NEW QUOTATION / PROFORMA MODAL
// =============================================================================
export function NewQuotationModal({
  open,
  businessId,
  currency,
  customers,
  warehouses,
  products,
  taxCodes,
  onClose,
  onSaved,
  onNotify,
}: {
  open: boolean;
  businessId: string;
  currency: string;
  customers: SalesContact[];
  warehouses: Warehouse[];
  products: SalesProduct[];
  taxCodes: TaxCode[];
  onClose: () => void;
  onSaved: () => void;
  onNotify: (t: 'success' | 'error', m: string) => void;
}) {
  const [docType, setDocType] = useState<'QUOTATION' | 'PROFORMA'>('QUOTATION');
  const [customerId, setCustomerId] = useState('');
  const [warehouseId, setWarehouseId] = useState('');
  const [quoteDate, setQuoteDate] = useState(todayIso());
  const [validUntil, setValidUntil] = useState('');
  const [taxInclusive, setTaxInclusive] = useState(false);
  const [terms, setTerms] = useState('');
  const [notes, setNotes] = useState('');
  const [lines, setLines] = useState<LineDraft[]>([
    { productId: '', description: '', quantity: '1', unitPrice: '0', discountPercent: '0', taxCodeId: '' },
  ]);
  const [saving, setSaving] = useState(false);

  useEffect(() => {
    if (open && !warehouseId && warehouses[0]) setWarehouseId(warehouses[0].id);
  }, [open, warehouseId, warehouses]);

  const handleSubmit = async () => {
    const validLines = lines.filter((l) => l.productId);
    if (!customerId || validLines.length === 0) {
      onNotify('error', 'Select a customer and at least one product.');
      return;
    }
    setSaving(true);
    try {
      await apiRequest(`/api/v1/businesses/${businessId}/sales/quotations`, {
        method: 'POST',
        body: JSON.stringify({
          docType,
          customerId,
          warehouseId: warehouseId || null,
          quoteDate,
          validUntil: validUntil || null,
          taxInclusive,
          terms: terms || null,
          notes: notes || null,
          lines: validLines.map((l) => ({
            productId: l.productId,
            description: l.description,
            quantity: l.quantity,
            unitPrice: l.unitPrice,
            discountPercent: l.discountPercent || '0',
            taxCodeId: l.taxCodeId || null,
          })),
        }),
      });
      onNotify('success', `${docType === 'PROFORMA' ? 'Proforma Invoice' : 'Quotation'} created.`);
      onSaved();
      onClose();
    } catch (err) {
      onNotify('error', err instanceof Error ? err.message : 'Unable to save quotation.');
    } finally {
      setSaving(false);
    }
  };

  return (
    <Modal open={open} title="New Quotation / Proforma Invoice" onClose={onClose} maxWidth="max-w-4xl">
      <div className="space-y-4">
        <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
          <Field label="Document Type" required>
            <Select value={docType} onChange={(e) => setDocType(e.target.value as 'QUOTATION' | 'PROFORMA')}>
              <option value="QUOTATION">Sales Quotation (QT)</option>
              <option value="PROFORMA">Proforma Invoice (PI)</option>
            </Select>
          </Field>
          <Field label="Customer" required>
            <Select value={customerId} onChange={(e) => setCustomerId(e.target.value)}>
              <option value="">Select customer...</option>
              {customers.map((c) => (
                <option key={c.id} value={c.id}>
                  {c.code} — {c.name}
                </option>
              ))}
            </Select>
          </Field>
          <Field label="Warehouse">
            <Select value={warehouseId} onChange={(e) => setWarehouseId(e.target.value)}>
              <option value="">Optional</option>
              {warehouses.map((w) => (
                <option key={w.id} value={w.id}>
                  {w.name}
                </option>
              ))}
            </Select>
          </Field>
          <Field label="Date" required>
            <Input type="date" value={quoteDate} onChange={(e) => setQuoteDate(e.target.value)} />
          </Field>
          <Field label="Valid Until">
            <Input type="date" value={validUntil} onChange={(e) => setValidUntil(e.target.value)} />
          </Field>
          <div className="flex items-end pb-2">
            <label className="flex items-center gap-2 text-xs font-medium text-slate-700 cursor-pointer">
              <input type="checkbox" checked={taxInclusive} onChange={(e) => setTaxInclusive(e.target.checked)} />
              Prices are VAT-inclusive
            </label>
          </div>
        </div>

        <LineItemsEditor
          lines={lines}
          setLines={setLines}
          products={products}
          taxCodes={taxCodes}
          currency={currency}
          taxInclusive={taxInclusive}
        />

        <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
          <Field label="Terms & Conditions">
            <RichTextEditor value={terms} onChange={setTerms} compact placeholder="Validity, payment & delivery terms..." />
          </Field>
          <Field label="Notes">
            <RichTextEditor value={notes} onChange={setNotes} compact placeholder="Optional internal or customer notes..." />
          </Field>
        </div>

        <div className="flex justify-end gap-2 pt-3 border-t border-slate-200">
          <Button variant="secondary" onClick={onClose}>
            Cancel
          </Button>
          <Button onClick={handleSubmit} disabled={saving}>
            {saving ? 'Saving...' : 'Create Document'}
          </Button>
        </div>
      </div>
    </Modal>
  );
}

// =============================================================================
// 2. NEW SALES ORDER MODAL
// =============================================================================
export function NewSalesOrderModal({
  open,
  businessId,
  currency,
  customers,
  warehouses,
  products,
  taxCodes,
  onClose,
  onSaved,
  onNotify,
}: {
  open: boolean;
  businessId: string;
  currency: string;
  customers: SalesContact[];
  warehouses: Warehouse[];
  products: SalesProduct[];
  taxCodes: TaxCode[];
  onClose: () => void;
  onSaved: () => void;
  onNotify: (t: 'success' | 'error', m: string) => void;
}) {
  const [customerId, setCustomerId] = useState('');
  const [warehouseId, setWarehouseId] = useState('');
  const [orderDate, setOrderDate] = useState(todayIso());
  const [expectedDeliveryDate, setExpectedDeliveryDate] = useState('');
  const [customerReference, setCustomerReference] = useState('');
  const [taxInclusive, setTaxInclusive] = useState(false);
  const [notes, setNotes] = useState('');
  const [lines, setLines] = useState<LineDraft[]>([
    { productId: '', description: '', quantity: '1', unitPrice: '0', discountPercent: '0', taxCodeId: '' },
  ]);
  const [saving, setSaving] = useState(false);

  useEffect(() => {
    if (open && !warehouseId && warehouses[0]) setWarehouseId(warehouses[0].id);
  }, [open, warehouseId, warehouses]);

  const handleSubmit = async () => {
    const validLines = lines.filter((l) => l.productId);
    if (!customerId || !warehouseId || validLines.length === 0) {
      onNotify('error', 'Select customer, warehouse, and at least one line item.');
      return;
    }
    setSaving(true);
    try {
      await apiRequest(`/api/v1/businesses/${businessId}/sales/orders`, {
        method: 'POST',
        body: JSON.stringify({
          customerId,
          warehouseId,
          orderDate,
          expectedDeliveryDate: expectedDeliveryDate || null,
          customerReference: customerReference || null,
          taxInclusive,
          notes: notes || null,
          lines: validLines.map((l) => ({
            productId: l.productId,
            description: l.description,
            quantity: l.quantity,
            unitPrice: l.unitPrice,
            discountPercent: l.discountPercent || '0',
            taxCodeId: l.taxCodeId || null,
          })),
        }),
      });
      onNotify('success', 'Sales Order created.');
      onSaved();
      onClose();
    } catch (err) {
      onNotify('error', err instanceof Error ? err.message : 'Unable to create sales order.');
    } finally {
      setSaving(false);
    }
  };

  return (
    <Modal open={open} title="New Sales Order" onClose={onClose} maxWidth="max-w-4xl">
      <div className="space-y-4">
        <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
          <Field label="Customer" required>
            <Select value={customerId} onChange={(e) => setCustomerId(e.target.value)}>
              <option value="">Select customer...</option>
              {customers.map((c) => (
                <option key={c.id} value={c.id}>
                  {c.code} — {c.name}
                </option>
              ))}
            </Select>
          </Field>
          <Field label="Dispatch Warehouse" required>
            <Select value={warehouseId} onChange={(e) => setWarehouseId(e.target.value)}>
              {warehouses.map((w) => (
                <option key={w.id} value={w.id}>
                  {w.name}
                </option>
              ))}
            </Select>
          </Field>
          <Field label="Customer PO / Ref">
            <Input value={customerReference} onChange={(e) => setCustomerReference(e.target.value)} placeholder="e.g. LPO-2026-44" />
          </Field>
          <Field label="Order Date" required>
            <Input type="date" value={orderDate} onChange={(e) => setOrderDate(e.target.value)} />
          </Field>
          <Field label="Expected Delivery">
            <Input type="date" value={expectedDeliveryDate} onChange={(e) => setExpectedDeliveryDate(e.target.value)} />
          </Field>
          <div className="flex items-end pb-2">
            <label className="flex items-center gap-2 text-xs font-medium text-slate-700 cursor-pointer">
              <input type="checkbox" checked={taxInclusive} onChange={(e) => setTaxInclusive(e.target.checked)} />
              VAT-inclusive prices
            </label>
          </div>
        </div>

        <LineItemsEditor
          lines={lines}
          setLines={setLines}
          products={products}
          taxCodes={taxCodes}
          currency={currency}
          taxInclusive={taxInclusive}
        />

        <Field label="Order Notes">
          <RichTextEditor value={notes} onChange={setNotes} compact placeholder="Packing, delivery, or special handling instructions..." />
        </Field>

        <div className="flex justify-end gap-2 pt-3 border-t border-slate-200">
          <Button variant="secondary" onClick={onClose}>
            Cancel
          </Button>
          <Button onClick={handleSubmit} disabled={saving}>
            {saving ? 'Saving...' : 'Create Sales Order'}
          </Button>
        </div>
      </div>
    </Modal>
  );
}

// =============================================================================
// 3. NEW DELIVERY NOTE MODAL
// =============================================================================
export function NewDeliveryNoteModal({
  open,
  businessId,
  customers,
  warehouses,
  products,
  onClose,
  onSaved,
  onNotify,
}: {
  open: boolean;
  businessId: string;
  customers: SalesContact[];
  warehouses: Warehouse[];
  products: SalesProduct[];
  onClose: () => void;
  onSaved: () => void;
  onNotify: (t: 'success' | 'error', m: string) => void;
}) {
  const [customerId, setCustomerId] = useState('');
  const [warehouseId, setWarehouseId] = useState('');
  const [deliveryDate, setDeliveryDate] = useState(todayIso());
  const [driverName, setDriverName] = useState('');
  const [vehicleNumber, setVehicleNumber] = useState('');
  const [deliveryAddress, setDeliveryAddress] = useState('');
  const [notes, setNotes] = useState('');
  const [lines, setLines] = useState<Array<{ productId: string; quantity: string }>>([{ productId: '', quantity: '1' }]);
  const [saving, setSaving] = useState(false);

  useEffect(() => {
    if (open && !warehouseId && warehouses[0]) setWarehouseId(warehouses[0].id);
  }, [open, warehouseId, warehouses]);

  const handleSubmit = async () => {
    const valid = lines.filter((l) => l.productId && Number(l.quantity) > 0);
    if (!customerId || !warehouseId || valid.length === 0) {
      onNotify('error', 'Select customer, warehouse, and at least one item to dispatch.');
      return;
    }
    setSaving(true);
    try {
      await apiRequest(`/api/v1/businesses/${businessId}/sales/deliveries`, {
        method: 'POST',
        body: JSON.stringify({
          customerId,
          warehouseId,
          deliveryDate,
          driverName: driverName || null,
          vehicleNumber: vehicleNumber || null,
          deliveryAddress: deliveryAddress || null,
          notes: notes || null,
          lines: valid,
        }),
      });
      onNotify('success', 'Delivery Note posted. Stock issued and COGS recorded in General Ledger.');
      onSaved();
      onClose();
    } catch (err) {
      onNotify('error', err instanceof Error ? err.message : 'Unable to post delivery note.');
    } finally {
      setSaving(false);
    }
  };

  return (
    <Modal open={open} title="Post Delivery Note (Stock Issue)" onClose={onClose} maxWidth="max-w-2xl">
      <div className="space-y-4">
        <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
          <Field label="Customer" required>
            <Select value={customerId} onChange={(e) => setCustomerId(e.target.value)}>
              <option value="">Select customer...</option>
              {customers.map((c) => (
                <option key={c.id} value={c.id}>
                  {c.code} — {c.name}
                </option>
              ))}
            </Select>
          </Field>
          <Field label="Warehouse" required>
            <Select value={warehouseId} onChange={(e) => setWarehouseId(e.target.value)}>
              {warehouses.map((w) => (
                <option key={w.id} value={w.id}>
                  {w.name}
                </option>
              ))}
            </Select>
          </Field>
          <Field label="Delivery Date" required>
            <Input type="date" value={deliveryDate} onChange={(e) => setDeliveryDate(e.target.value)} />
          </Field>
          <Field label="Driver Name">
            <Input value={driverName} onChange={(e) => setDriverName(e.target.value)} placeholder="Driver full name" />
          </Field>
          <Field label="Vehicle Registration">
            <Input value={vehicleNumber} onChange={(e) => setVehicleNumber(e.target.value)} placeholder="e.g. T 123 ABC" />
          </Field>
          <Field label="Delivery Address">
            <Input value={deliveryAddress} onChange={(e) => setDeliveryAddress(e.target.value)} placeholder="Destination address" />
          </Field>
        </div>

        <div className="space-y-2">
          <div className="flex justify-between items-center">
            <span className="text-xs font-semibold text-slate-700">Dispatched Items</span>
            <Button size="sm" variant="secondary" onClick={() => setLines([...lines, { productId: '', quantity: '1' }])}>
              <Plus className="h-3.5 w-3.5" /> Add Item
            </Button>
          </div>
          {lines.map((l, idx) => (
            <div key={idx} className="grid grid-cols-12 gap-2 items-center">
              <div className="col-span-8">
                <Select
                  value={l.productId}
                  onChange={(e) => setLines(lines.map((r, i) => (i === idx ? { ...r, productId: e.target.value } : r)))}
                >
                  <option value="">Select product...</option>
                  {products
                    .filter((p) => p.productType !== 'SERVICE')
                    .map((p) => (
                      <option key={p.id} value={p.id}>
                        {p.sku} — {p.name}
                      </option>
                    ))}
                </Select>
              </div>
              <div className="col-span-3">
                <Input
                  type="number"
                  min="0.001"
                  step="any"
                  value={l.quantity}
                  onChange={(e) => setLines(lines.map((r, i) => (i === idx ? { ...r, quantity: e.target.value } : r)))}
                  className="text-right tabular-nums"
                />
              </div>
              <div className="col-span-1 text-right">
                {lines.length > 1 && (
                  <button
                    type="button"
                    onClick={() => setLines(lines.filter((_, i) => i !== idx))}
                    className="text-slate-400 hover:text-red-600 cursor-pointer"
                  >
                    <Trash2 className="h-3.5 w-3.5" />
                  </button>
                )}
              </div>
            </div>
          ))}
        </div>

        <Field label="Dispatch Notes">
          <RichTextEditor value={notes} onChange={setNotes} compact placeholder="Waybill or handover notes..." />
        </Field>

        <div className="flex justify-end gap-2 pt-3 border-t border-slate-200">
          <Button variant="secondary" onClick={onClose}>
            Cancel
          </Button>
          <Button onClick={handleSubmit} disabled={saving}>
            {saving ? 'Posting...' : 'Post Delivery Note'}
          </Button>
        </div>
      </div>
    </Modal>
  );
}

// =============================================================================
// 4. NEW SALES INVOICE MODAL
// =============================================================================
export function NewSalesInvoiceModal({
  open,
  businessId,
  currency,
  customers,
  warehouses,
  products,
  taxCodes,
  paymentAccounts,
  onClose,
  onSaved,
  onNotify,
}: {
  open: boolean;
  businessId: string;
  currency: string;
  customers: SalesContact[];
  warehouses: Warehouse[];
  products: SalesProduct[];
  taxCodes: TaxCode[];
  paymentAccounts: SalesAccount[];
  onClose: () => void;
  onSaved: (invoiceId?: string) => void;
  onNotify: (t: 'success' | 'error', m: string) => void;
}) {
  const [customerId, setCustomerId] = useState('');
  const [warehouseId, setWarehouseId] = useState('');
  const [invoiceDate, setInvoiceDate] = useState(todayIso());
  const [dueDate, setDueDate] = useState('');
  const [taxInclusive, setTaxInclusive] = useState(false);
  const [paymentMode, setPaymentMode] = useState<'CREDIT' | 'CASH' | 'MOBILE_MONEY' | 'BANK_TRANSFER' | 'CARD'>('CREDIT');
  const [paidAmount, setPaidAmount] = useState('');
  const [paymentAccountId, setPaymentAccountId] = useState('');
  const [paymentRef, setPaymentRef] = useState('');
  const [terms, setTerms] = useState('');
  const [notes, setNotes] = useState('');
  const [lines, setLines] = useState<LineDraft[]>([
    { productId: '', description: '', quantity: '1', unitPrice: '0', discountPercent: '0', taxCodeId: '' },
  ]);
  const [saving, setSaving] = useState(false);

  useEffect(() => {
    if (open && !warehouseId && warehouses[0]) setWarehouseId(warehouses[0].id);
  }, [open, warehouseId, warehouses]);

  const totalPreview = useMemo(
    () => lines.reduce((sum, l) => sum + calcLinePreview(l, taxCodes, taxInclusive).total, 0),
    [lines, taxCodes, taxInclusive],
  );

  const handleSubmit = async () => {
    const validLines = lines.filter((l) => l.productId);
    if (!warehouseId || validLines.length === 0) {
      onNotify('error', 'Select warehouse and at least one item.');
      return;
    }
    const payments =
      paymentMode !== 'CREDIT'
        ? [
            {
              paymentMethod: paymentMode,
              accountId: paymentAccountId || null,
              amount: paidAmount || totalPreview.toFixed(4),
              reference: paymentRef || null,
            },
          ]
        : [];
    setSaving(true);
    try {
      const res = await apiRequest<{ invoice: { id: string; invoiceNumber: string } }>(
        `/api/v1/businesses/${businessId}/sales/invoices`,
        {
          method: 'POST',
          body: JSON.stringify({
            customerId: customerId || null,
            warehouseId,
            invoiceDate,
            dueDate: dueDate || null,
            taxInclusive,
            idempotencyKey: makeUuidLike(),
            terms: terms || null,
            notes: notes || null,
            lines: validLines.map((l) => ({
              productId: l.productId,
              description: l.description,
              quantity: l.quantity,
              unitPrice: l.unitPrice,
              discountPercent: l.discountPercent || '0',
              taxCodeId: l.taxCodeId || null,
            })),
            payments,
          }),
        },
      );
      onNotify('success', `Invoice ${res.invoice.invoiceNumber} posted to inventory and General Ledger.`);
      onSaved(res.invoice.id);
      onClose();
    } catch (err) {
      onNotify('error', err instanceof Error ? err.message : 'Unable to post sales invoice.');
    } finally {
      setSaving(false);
    }
  };

  return (
    <Modal open={open} title="New Sales Invoice" onClose={onClose} maxWidth="max-w-4xl">
      <div className="space-y-4">
        <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
          <Field label="Customer" hint="Required for credit sales">
            <Select value={customerId} onChange={(e) => setCustomerId(e.target.value)}>
              <option value="">Walk-in (Cash only)</option>
              {customers.map((c) => (
                <option key={c.id} value={c.id}>
                  {c.code} — {c.name}
                </option>
              ))}
            </Select>
          </Field>
          <Field label="Warehouse" required>
            <Select value={warehouseId} onChange={(e) => setWarehouseId(e.target.value)}>
              {warehouses.map((w) => (
                <option key={w.id} value={w.id}>
                  {w.name}
                </option>
              ))}
            </Select>
          </Field>
          <Field label="Settlement Mode">
            <Select value={paymentMode} onChange={(e) => setPaymentMode(e.target.value as typeof paymentMode)}>
              <option value="CREDIT">Credit Sale (Accounts Receivable)</option>
              <option value="CASH">Cash Sale (Paid Now)</option>
              <option value="MOBILE_MONEY">Mobile Money (M-Pesa / Tigo / Airtel)</option>
              <option value="BANK_TRANSFER">Bank Transfer</option>
              <option value="CARD">Card Payment</option>
            </Select>
          </Field>
          <Field label="Invoice Date" required>
            <Input type="date" value={invoiceDate} onChange={(e) => setInvoiceDate(e.target.value)} />
          </Field>
          <Field label="Due Date">
            <Input type="date" value={dueDate} onChange={(e) => setDueDate(e.target.value)} />
          </Field>
          <div className="flex items-end pb-2">
            <label className="flex items-center gap-2 text-xs font-medium text-slate-700 cursor-pointer">
              <input type="checkbox" checked={taxInclusive} onChange={(e) => setTaxInclusive(e.target.checked)} />
              VAT-inclusive prices
            </label>
          </div>
        </div>

        {paymentMode !== 'CREDIT' && (
          <div className="grid grid-cols-1 sm:grid-cols-3 gap-3 p-3 rounded-lg bg-slate-50 border border-slate-200">
            <Field label="Amount Paid Now" hint={`Leave blank for full ${formatMoney(totalPreview, currency)}`}>
              <Input
                type="number"
                min="0"
                step="any"
                value={paidAmount}
                onChange={(e) => setPaidAmount(e.target.value)}
                placeholder={totalPreview.toFixed(2)}
                className="tabular-nums"
              />
            </Field>
            <Field label="Deposit Account">
              <Select value={paymentAccountId} onChange={(e) => setPaymentAccountId(e.target.value)}>
                <option value="">Default for method</option>
                {paymentAccounts.map((a) => (
                  <option key={a.id} value={a.id}>
                    {a.code} — {a.name}
                  </option>
                ))}
              </Select>
            </Field>
            <Field label="Payment Reference">
              <Input value={paymentRef} onChange={(e) => setPaymentRef(e.target.value)} placeholder="M-Pesa / Bank ref" />
            </Field>
          </div>
        )}

        <LineItemsEditor
          lines={lines}
          setLines={setLines}
          products={products}
          taxCodes={taxCodes}
          currency={currency}
          taxInclusive={taxInclusive}
        />

        <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
          <Field label="Invoice Terms">
            <RichTextEditor value={terms} onChange={setTerms} compact placeholder="Payment terms, bank / M-Pesa details..." />
          </Field>
          <Field label="Notes">
            <RichTextEditor value={notes} onChange={setNotes} compact placeholder="Additional remarks..." />
          </Field>
        </div>

        <div className="flex justify-end gap-2 pt-3 border-t border-slate-200">
          <Button variant="secondary" onClick={onClose}>
            Cancel
          </Button>
          <Button onClick={handleSubmit} disabled={saving}>
            {saving ? 'Posting...' : 'Post Invoice'}
          </Button>
        </div>
      </div>
    </Modal>
  );
}

// =============================================================================
// 5. NEW SALES RETURN / CREDIT NOTE MODAL
// =============================================================================
export function NewSalesReturnModal({
  open,
  businessId,
  invoices,
  warehouses,
  products,
  taxCodes,
  onClose,
  onSaved,
  onNotify,
}: {
  open: boolean;
  businessId: string;
  invoices: Array<Record<string, unknown>>;
  warehouses: Warehouse[];
  products: SalesProduct[];
  taxCodes: TaxCode[];
  onClose: () => void;
  onSaved: () => void;
  onNotify: (t: 'success' | 'error', m: string) => void;
}) {
  const [salesInvoiceId, setSalesInvoiceId] = useState('');
  const [warehouseId, setWarehouseId] = useState('');
  const [returnDate, setReturnDate] = useState(todayIso());
  const [refundMethod, setRefundMethod] = useState<'CREDIT_ACCOUNT' | 'CASH' | 'MOBILE_MONEY' | 'BANK_TRANSFER'>('CREDIT_ACCOUNT');
  const [restock, setRestock] = useState(true);
  const [reason, setReason] = useState('');
  const [productId, setProductId] = useState('');
  const [quantity, setQuantity] = useState('1');
  const [unitPrice, setUnitPrice] = useState('0');
  const [taxCodeId, setTaxCodeId] = useState('');
  const [saving, setSaving] = useState(false);

  useEffect(() => {
    if (open && !warehouseId && warehouses[0]) setWarehouseId(warehouses[0].id);
  }, [open, warehouseId, warehouses]);

  const handleSubmit = async () => {
    if (!salesInvoiceId || !warehouseId || !productId || !reason.trim()) {
      onNotify('error', 'Select invoice, warehouse, product, and return reason.');
      return;
    }
    setSaving(true);
    try {
      await apiRequest(`/api/v1/businesses/${businessId}/sales/returns`, {
        method: 'POST',
        body: JSON.stringify({
          salesInvoiceId,
          warehouseId,
          returnDate,
          reason: reason.trim(),
          restock,
          refundMethod,
          lines: [{ productId, quantity, unitPrice, taxCodeId: taxCodeId || null }],
        }),
      });
      onNotify('success', 'Credit Note posted.');
      onSaved();
      onClose();
    } catch (err) {
      onNotify('error', err instanceof Error ? err.message : 'Unable to post credit note.');
    } finally {
      setSaving(false);
    }
  };

  return (
    <Modal open={open} title="Record Sales Return / Credit Note" onClose={onClose} maxWidth="max-w-xl">
      <div className="space-y-3.5">
        <Field label="Original Invoice / Receipt" required>
          <Select value={salesInvoiceId} onChange={(e) => setSalesInvoiceId(e.target.value)}>
            <option value="">Select invoice...</option>
            {invoices.map((inv) => (
              <option key={String(inv['id'])} value={String(inv['id'])}>
                {String(inv['invoice_number'])} — {String(inv['customer_name_snapshot'])}
              </option>
            ))}
          </Select>
        </Field>
        <div className="grid grid-cols-2 gap-3">
          <Field label="Restock Warehouse" required>
            <Select value={warehouseId} onChange={(e) => setWarehouseId(e.target.value)}>
              {warehouses.map((w) => (
                <option key={w.id} value={w.id}>
                  {w.name}
                </option>
              ))}
            </Select>
          </Field>
          <Field label="Return Date" required>
            <Input type="date" value={returnDate} onChange={(e) => setReturnDate(e.target.value)} />
          </Field>
          <Field label="Refund Method">
            <Select value={refundMethod} onChange={(e) => setRefundMethod(e.target.value as typeof refundMethod)}>
              <option value="CREDIT_ACCOUNT">Credit Customer Balance</option>
              <option value="CASH">Cash Refund</option>
              <option value="MOBILE_MONEY">Mobile Money Refund</option>
              <option value="BANK_TRANSFER">Bank Refund</option>
            </Select>
          </Field>
          <div className="flex items-end pb-2">
            <label className="flex items-center gap-2 text-xs font-medium text-slate-700 cursor-pointer">
              <input type="checkbox" checked={restock} onChange={(e) => setRestock(e.target.checked)} />
              Return goods into inventory
            </label>
          </div>
        </div>
        <Field label="Returned Item" required>
          <Select
            value={productId}
            onChange={(e) => {
              const p = products.find((x) => x.id === e.target.value);
              setProductId(e.target.value);
              if (p) {
                setUnitPrice(p.sellingPrice);
                setTaxCodeId(p.taxCodeId ?? '');
              }
            }}
          >
            <option value="">Select item...</option>
            {products.map((p) => (
              <option key={p.id} value={p.id}>
                {p.sku} — {p.name}
              </option>
            ))}
          </Select>
        </Field>
        <div className="grid grid-cols-3 gap-3">
          <Field label="Qty Returned" required>
            <Input type="number" min="0.001" step="any" value={quantity} onChange={(e) => setQuantity(e.target.value)} />
          </Field>
          <Field label="Unit Price" required>
            <Input type="number" min="0" step="any" value={unitPrice} onChange={(e) => setUnitPrice(e.target.value)} />
          </Field>
          <Field label="Tax Code">
            <Select value={taxCodeId} onChange={(e) => setTaxCodeId(e.target.value)}>
              <option value="">No Tax</option>
              {taxCodes.map((tc) => (
                <option key={tc.id} value={tc.id}>
                  {tc.code} ({Number(tc.rate)}%)
                </option>
              ))}
            </Select>
          </Field>
        </div>
        <Field label="Reason for Return" required>
          <Input value={reason} onChange={(e) => setReason(e.target.value)} placeholder="e.g. Damaged packaging / wrong size" />
        </Field>
        <div className="flex justify-end gap-2 pt-3 border-t border-slate-200">
          <Button variant="secondary" onClick={onClose}>
            Cancel
          </Button>
          <Button onClick={handleSubmit} disabled={saving}>
            {saving ? 'Posting...' : 'Post Credit Note'}
          </Button>
        </div>
      </div>
    </Modal>
  );
}

// =============================================================================
// 6. RECORD CUSTOMER PAYMENT (RECEIPT VOUCHER)
// =============================================================================
export function NewCustomerPaymentModal({
  open,
  businessId,
  currency,
  customers,
  invoices,
  paymentAccounts,
  onClose,
  onSaved,
  onNotify,
}: {
  open: boolean;
  businessId: string;
  currency: string;
  customers: SalesContact[];
  invoices: Array<Record<string, unknown>>;
  paymentAccounts: SalesAccount[];
  onClose: () => void;
  onSaved: () => void;
  onNotify: (t: 'success' | 'error', m: string) => void;
}) {
  const [customerId, setCustomerId] = useState('');
  const [paymentDate, setPaymentDate] = useState(todayIso());
  const [paymentMethod, setPaymentMethod] = useState<'BANK_TRANSFER' | 'CASH' | 'MOBILE_MONEY' | 'CARD' | 'CHEQUE'>('BANK_TRANSFER');
  const [depositAccountId, setDepositAccountId] = useState('');
  const [reference, setReference] = useState('');
  const [notes, setNotes] = useState('');
  const [allocMap, setAllocMap] = useState<Record<string, string>>({});
  const [saving, setSaving] = useState(false);

  const openInvoices = useMemo(
    () =>
      invoices.filter(
        (i) => String(i['customer_id'] ?? '') === customerId && Number(i['balance_due'] ?? 0) > 0 && i['status'] !== 'VOIDED',
      ),
    [invoices, customerId],
  );

  const handleSubmit = async () => {
    const allocations = Object.entries(allocMap)
      .filter(([, amt]) => Number(amt) > 0)
      .map(([invoiceId, amount]) => ({ invoiceId, amount }));
    if (!customerId || allocations.length === 0) {
      onNotify('error', 'Select a customer and allocate an amount to at least one invoice.');
      return;
    }
    setSaving(true);
    try {
      await apiRequest(`/api/v1/businesses/${businessId}/sales/payments`, {
        method: 'POST',
        body: JSON.stringify({
          customerId,
          paymentDate,
          paymentMethod,
          depositAccountId: depositAccountId || null,
          reference: reference || null,
          notes: notes || null,
          allocations,
        }),
      });
      onNotify('success', 'Customer receipt voucher posted.');
      setAllocMap({});
      onSaved();
      onClose();
    } catch (err) {
      onNotify('error', err instanceof Error ? err.message : 'Unable to post receipt.');
    } finally {
      setSaving(false);
    }
  };

  return (
    <Modal open={open} title="Record Customer Payment (Receipt Voucher)" onClose={onClose} maxWidth="max-w-2xl">
      <div className="space-y-4">
        <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
          <Field label="Customer" required>
            <Select
              value={customerId}
              onChange={(e) => {
                setCustomerId(e.target.value);
                setAllocMap({});
              }}
            >
              <option value="">Select customer...</option>
              {customers.map((c) => (
                <option key={c.id} value={c.id}>
                  {c.code} — {c.name}
                </option>
              ))}
            </Select>
          </Field>
          <Field label="Payment Date" required>
            <Input type="date" value={paymentDate} onChange={(e) => setPaymentDate(e.target.value)} />
          </Field>
          <Field label="Payment Method">
            <Select value={paymentMethod} onChange={(e) => setPaymentMethod(e.target.value as typeof paymentMethod)}>
              <option value="BANK_TRANSFER">Bank Transfer</option>
              <option value="CASH">Cash</option>
              <option value="MOBILE_MONEY">Mobile Money (M-Pesa / Tigo / Airtel)</option>
              <option value="CARD">Card</option>
              <option value="CHEQUE">Cheque</option>
            </Select>
          </Field>
          <Field label="Deposit Account">
            <Select value={depositAccountId} onChange={(e) => setDepositAccountId(e.target.value)}>
              <option value="">Default for method</option>
              {paymentAccounts.map((a) => (
                <option key={a.id} value={a.id}>
                  {a.code} — {a.name}
                </option>
              ))}
            </Select>
          </Field>
          <Field label="Reference / Transaction ID">
            <Input value={reference} onChange={(e) => setReference(e.target.value)} placeholder="e.g. M-Pesa / CRDB ref" />
          </Field>
        </div>

        {customerId && (
          <div className="space-y-2">
            <span className="text-xs font-semibold text-slate-700">Allocate to Open Invoices</span>
            {openInvoices.length === 0 ? (
              <p className="text-xs text-slate-500">No open unpaid invoices for this customer.</p>
            ) : (
              <div className="overflow-x-auto rounded-lg border border-slate-200">
                <table className="w-full text-xs">
                  <thead className="bg-slate-50 border-b border-slate-200 text-slate-600">
                    <tr>
                      <th className="px-3 py-2 text-left">Invoice</th>
                      <th className="px-3 py-2 text-left">Due Date</th>
                      <th className="px-3 py-2 text-right">Balance Due</th>
                      <th className="px-3 py-2 text-right w-36">Pay Amount</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-100">
                    {openInvoices.map((inv) => {
                      const id = String(inv['id']);
                      const bal = String(inv['balance_due']);
                      return (
                        <tr key={id}>
                          <td className="px-3 py-2 font-mono">{String(inv['invoice_number'])}</td>
                          <td className="px-3 py-2">{formatDateEAT(String(inv['due_date']))}</td>
                          <td className="px-3 py-2 text-right tabular-nums">{formatMoney(bal, currency)}</td>
                          <td className="px-2 py-1.5">
                            <div className="flex gap-1">
                              <Input
                                type="number"
                                min="0"
                                step="any"
                                value={allocMap[id] ?? ''}
                                onChange={(e) => setAllocMap({ ...allocMap, [id]: e.target.value })}
                                placeholder="0.00"
                                className="text-right text-xs py-1 tabular-nums"
                              />
                              <button
                                type="button"
                                onClick={() => setAllocMap({ ...allocMap, [id]: Number(bal).toFixed(2) })}
                                className="text-[10px] font-medium text-[#1d63b8] hover:underline shrink-0 cursor-pointer"
                              >
                                Full
                              </button>
                            </div>
                          </td>
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              </div>
            )}
          </div>
        )}

        <Field label="Notes">
          <RichTextEditor value={notes} onChange={setNotes} compact placeholder="Receipt remarks..." />
        </Field>

        <div className="flex justify-end gap-2 pt-3 border-t border-slate-200">
          <Button variant="secondary" onClick={onClose}>
            Cancel
          </Button>
          <Button onClick={handleSubmit} disabled={saving}>
            {saving ? 'Posting...' : 'Post Receipt Voucher'}
          </Button>
        </div>
      </div>
    </Modal>
  );
}

// =============================================================================
// 7. PRINTABLE INVOICE / THERMAL RECEIPT MODAL
// =============================================================================
export function InvoicePrintModal({
  open,
  businessId,
  invoiceId,
  onClose,
}: {
  open: boolean;
  businessId: string;
  invoiceId: string | null;
  onClose: () => void;
}) {
  const [data, setData] = useState<{
    invoice: Record<string, unknown>;
    lines: Array<Record<string, unknown>>;
    payments: Array<Record<string, unknown>>;
    customer: Record<string, unknown> | null;
    business: Record<string, unknown> | null;
    invoiceTermsText: string | null;
    receiptFooterText: string | null;
  } | null>(null);
  const [loading, setLoading] = useState(false);

  useEffect(() => {
    if (!open || !invoiceId) return;
    setLoading(true);
    apiRequest<typeof data>(`/api/v1/businesses/${businessId}/sales/invoices/${invoiceId}`)
      .then((res) => setData(res))
      .catch(() => setData(null))
      .finally(() => setLoading(false));
  }, [open, businessId, invoiceId]);

  const inv = data?.invoice;
  const isPos = inv?.['saleChannel'] === 'POS';
  const currency = String(data?.business?.['baseCurrency'] ?? 'TZS');

  return (
    <Modal open={open} title={isPos ? 'POS Receipt Preview' : 'Tax Invoice Preview'} onClose={onClose} maxWidth={isPos ? 'max-w-md' : 'max-w-3xl'}>
      {loading || !data || !inv ? (
        <p className="text-sm text-slate-500 py-8 text-center">Loading document...</p>
      ) : (
        <div className="space-y-4">
          <div className="flex justify-end no-print">
            <Button size="sm" onClick={() => window.print()}>
              <Printer className="h-3.5 w-3.5" /> Print {isPos ? 'Receipt' : 'Invoice'}
            </Button>
          </div>
          <div className={`bg-white border border-slate-200 rounded-lg p-5 ${isPos ? 'font-mono text-xs' : 'text-sm'} space-y-4`}>
            <div className={isPos ? 'text-center space-y-0.5' : 'flex justify-between gap-4 border-b border-slate-200 pb-3'}>
              <div>
                <h3 className="font-bold text-slate-900 text-base">{String(data.business?.['tradingName'] ?? 'Mutamark Enterprises')}</h3>
                {Boolean(data.business?.['physicalAddress']) && <p className="text-xs text-slate-600">{String(data.business?.['physicalAddress'])}</p>}
                <p className="text-xs text-slate-600">
                  TIN: {String(data.business?.['tinNumber'] ?? '—')} · VRN: {String(data.business?.['vrnNumber'] ?? '—')}
                </p>
              </div>
              <div className={isPos ? 'pt-2 border-t border-dashed border-slate-300' : 'text-right'}>
                <p className="font-semibold text-slate-900">{isPos ? 'SALES RECEIPT' : 'TAX INVOICE'}</p>
                <p className="font-mono text-xs">{String(inv['invoiceNumber'])}</p>
                <p className="text-xs text-slate-500">{formatDateEAT(String(inv['invoiceDate']))}</p>
              </div>
            </div>

            <div className="text-xs text-slate-700">
              <span className="font-semibold">Customer: </span>
              {String(inv['customerNameSnapshot'])}
              {data.customer?.['tinNumber'] ? ` (TIN: ${String(data.customer['tinNumber'])})` : ''}
            </div>

            <table className="w-full text-xs">
              <thead className="border-y border-slate-300 text-slate-700">
                <tr>
                  <th className="py-1.5 text-left">Item</th>
                  <th className="py-1.5 text-right">Qty</th>
                  {!Boolean(inv['isGiftReceipt']) && (
                    <>
                      <th className="py-1.5 text-right">Price</th>
                      <th className="py-1.5 text-right">Total</th>
                    </>
                  )}
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100">
                {data.lines.map((l, i) => (
                  <tr key={i}>
                    <td className="py-1.5 pr-2">{String(l['description'])}</td>
                    <td className="py-1.5 text-right tabular-nums">{Number(l['quantity']).toFixed(2)}</td>
                    {!Boolean(inv['isGiftReceipt']) && (
                      <>
                        <td className="py-1.5 text-right tabular-nums">{formatMoney(String(l['unitPrice']), currency)}</td>
                        <td className="py-1.5 text-right tabular-nums">{formatMoney(String(l['lineTotal']), currency)}</td>
                      </>
                    )}
                  </tr>
                ))}
              </tbody>
            </table>

            {!Boolean(inv['isGiftReceipt']) && (
              <div className="border-t border-slate-300 pt-2 space-y-1 text-xs">
                <div className="flex justify-between">
                  <span className="text-slate-600">Subtotal</span>
                  <span className="tabular-nums">{formatMoney(String(inv['subtotal']), currency)}</span>
                </div>
                {Number(inv['discountAmount']) > 0 && (
                  <div className="flex justify-between">
                    <span className="text-slate-600">Discount</span>
                    <span className="tabular-nums">-{formatMoney(String(inv['discountAmount']), currency)}</span>
                  </div>
                )}
                <div className="flex justify-between">
                  <span className="text-slate-600">VAT</span>
                  <span className="tabular-nums">{formatMoney(String(inv['taxAmount']), currency)}</span>
                </div>
                <div className="flex justify-between text-sm font-bold text-slate-900 pt-1 border-t border-slate-200">
                  <span>TOTAL</span>
                  <span className="tabular-nums">{formatMoney(String(inv['totalAmount']), currency)}</span>
                </div>
                <div className="flex justify-between text-slate-700">
                  <span>Paid</span>
                  <span className="tabular-nums">{formatMoney(String(inv['amountPaid']), currency)}</span>
                </div>
                {Number(inv['changeGiven']) > 0 && (
                  <div className="flex justify-between text-slate-700">
                    <span>Change</span>
                    <span className="tabular-nums">{formatMoney(String(inv['changeGiven']), currency)}</span>
                  </div>
                )}
                {Number(inv['balanceDue']) > 0 && (
                  <div className="flex justify-between font-semibold text-amber-800">
                    <span>Balance Due</span>
                    <span className="tabular-nums">{formatMoney(String(inv['balanceDue']), currency)}</span>
                  </div>
                )}
              </div>
            )}

            {Boolean(inv['qrPayload']) && (
              <div className="border border-dashed border-slate-300 rounded p-2 text-[10px] text-slate-600 break-all">
                <p className="font-semibold text-slate-800">Document Verification Reference</p>
                <p>{String(inv['qrPayload'])}</p>
              </div>
            )}

            {(inv['terms'] || data.invoiceTermsText || data.receiptFooterText) && (
              <div className="pt-2 border-t border-slate-200 text-[11px] text-slate-600">
                {inv['terms'] ? (
                  <RichTextPreview html={String(inv['terms'])} />
                ) : isPos && data.receiptFooterText ? (
                  <RichTextPreview html={data.receiptFooterText} />
                ) : data.invoiceTermsText ? (
                  <RichTextPreview html={data.invoiceTermsText} />
                ) : null}
              </div>
            )}
          </div>
        </div>
      )}
    </Modal>
  );
}

// =============================================================================
// 8. CUSTOMER STATEMENT MODAL
// =============================================================================
export function CustomerStatementModal({
  open,
  businessId,
  currency,
  customerId,
  onClose,
}: {
  open: boolean;
  businessId: string;
  currency: string;
  customerId: string | null;
  onClose: () => void;
}) {
  const [data, setData] = useState<{ customer: Record<string, unknown>; entries: Array<Record<string, unknown>> } | null>(null);
  const [loading, setLoading] = useState(false);

  useEffect(() => {
    if (!open || !customerId) return;
    setLoading(true);
    apiRequest<typeof data>(`/api/v1/businesses/${businessId}/sales/customers/${customerId}/statement`)
      .then((res) => setData(res))
      .catch(() => setData(null))
      .finally(() => setLoading(false));
  }, [open, businessId, customerId]);

  let running = 0;

  return (
    <Modal open={open} title="Customer Account Statement" onClose={onClose} maxWidth="max-w-3xl">
      {loading || !data ? (
        <p className="text-sm text-slate-500 py-8 text-center">Loading statement...</p>
      ) : (
        <div className="space-y-4">
          <div className="flex justify-between items-start border-b border-slate-200 pb-3">
            <div>
              <h3 className="text-base font-semibold text-slate-900">{String(data.customer['name'])}</h3>
              <p className="text-xs text-slate-500">
                Code: {String(data.customer['code'])} · TIN: {String(data.customer['tinNumber'] ?? '—')}
              </p>
            </div>
            <Button size="sm" variant="secondary" onClick={() => window.print()} className="no-print">
              <Printer className="h-3.5 w-3.5" /> Print
            </Button>
          </div>
          <div className="overflow-x-auto rounded-lg border border-slate-200">
            <table className="w-full text-xs">
              <thead className="bg-slate-50 border-b border-slate-200 text-slate-600">
                <tr>
                  <th className="px-3 py-2 text-left">Date</th>
                  <th className="px-3 py-2 text-left">Reference</th>
                  <th className="px-3 py-2 text-left">Type</th>
                  <th className="px-3 py-2 text-right">Debit</th>
                  <th className="px-3 py-2 text-right">Credit</th>
                  <th className="px-3 py-2 text-right">Running Bal</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100">
                {data.entries.map((e, i) => {
                  const dr = Number(e['debit'] ?? 0);
                  const cr = Number(e['credit'] ?? 0);
                  running += dr - cr;
                  return (
                    <tr key={i}>
                      <td className="px-3 py-2">{formatDateEAT(String(e['tx_date']))}</td>
                      <td className="px-3 py-2 font-mono">{String(e['ref_no'])}</td>
                      <td className="px-3 py-2">{String(e['tx_type']).replace(/_/g, ' ')}</td>
                      <td className="px-3 py-2 text-right tabular-nums">{dr > 0 ? formatMoney(dr, currency) : '—'}</td>
                      <td className="px-3 py-2 text-right tabular-nums">{cr > 0 ? formatMoney(cr, currency) : '—'}</td>
                      <td className="px-3 py-2 text-right font-semibold tabular-nums">{formatMoney(running, currency)}</td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        </div>
      )}
    </Modal>
  );
}
