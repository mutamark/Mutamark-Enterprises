import React, { useEffect, useState } from 'react';
import { Download, Edit3, Plus, Search, Sparkles, Upload } from 'lucide-react';
import { apiRequest, exportToCsv, formatMoney, formatQty } from '../../lib/api.ts';
import { generateCodeFromName, generateEan13Barcode, generateSkuFromName } from '../../lib/sku-barcode.ts';
import {
  Button,
  EmptyState,
  Field,
  Input,
  Modal,
  SectionHeader,
  Select,
  SkeletonRows,
} from '../ui/Primitives.tsx';
import { RichTextEditor } from '../ui/RichTextEditor.tsx';
import { BulkImportProductsModal, downloadProductTemplate } from './products/BulkImportProductsModal.tsx';

interface ProductRow {
  id: string;
  sku: string;
  barcode: string | null;
  name: string;
  description: string | null;
  productType: 'SINGLE' | 'SERVICE' | 'COMBO';
  categoryId: string | null;
  categoryName: string | null;
  brandId: string | null;
  brandName: string | null;
  unitId: string | null;
  unitCode: string | null;
  taxCodeId: string | null;
  taxCode: string | null;
  taxRate: string | null;
  costPrice: string;
  sellingPrice: string;
  wholesalePrice: string;
  minSellingPrice: string;
  reorderLevel: string;
  trackInventory: boolean;
  trackBatches: boolean;
  trackSerials: boolean;
  trackExpiry: boolean;
  warrantyMonths: number;
  isActive: boolean;
  stockOnHand: string;
  stockValue: string;
}

interface LookupRes {
  categories: Array<{ id: string; code: string; name: string }>;
  brands: Array<{ id: string; code: string; name: string }>;
  units: Array<{ id: string; code: string; name: string; allowDecimal: boolean }>;
  taxCodes: Array<{ id: string; code: string; name: string; rate: string; isDefault: boolean }>;
}

export function ProductsView({
  businessId,
  currency,
  canCreate,
  canEdit,
  onNotify,
}: {
  businessId: string;
  currency: string;
  canCreate: boolean;
  canEdit: boolean;
  onNotify: (type: 'success' | 'error', message: string) => void;
}) {
  const [rows, setRows] = useState<ProductRow[]>([]);
  const [lookups, setLookups] = useState<LookupRes>({ categories: [], brands: [], units: [], taxCodes: [] });
  const [loading, setLoading] = useState(true);
  const [search, setSearch] = useState('');
  const [modalOpen, setModalOpen] = useState(false);
  const [editing, setEditing] = useState<ProductRow | null>(null);
  const [lookupModal, setLookupModal] = useState<'categories' | 'brands' | 'units' | null>(null);
  const [lookupForm, setLookupForm] = useState({ code: '', name: '', allowDecimal: false });
  const [bulkModalOpen, setBulkModalOpen] = useState(false);
  const [autoSku, setAutoSku] = useState(true);
  const [autoBarcode, setAutoBarcode] = useState(true);
  const [inlineCategoryOpen, setInlineCategoryOpen] = useState(false);
  const [inlineCatName, setInlineCatName] = useState('');
  const [inlineUnitOpen, setInlineUnitOpen] = useState(false);
  const [inlineUnit, setInlineUnit] = useState({ code: '', name: '', allowDecimal: false });
  const [inlineSaving, setInlineSaving] = useState(false);
  const [saving, setSaving] = useState(false);

  const [form, setForm] = useState({
    sku: '',
    barcode: '',
    name: '',
    description: '',
    productType: 'SINGLE' as ProductRow['productType'],
    categoryId: '',
    brandId: '',
    unitId: '',
    taxCodeId: '',
    costPrice: '0',
    sellingPrice: '0',
    wholesalePrice: '0',
    minSellingPrice: '0',
    reorderLevel: '5',
    trackInventory: true,
    trackBatches: false,
    trackSerials: false,
    trackExpiry: false,
    warrantyMonths: '0',
    isActive: true,
  });

  const load = async () => {
    setLoading(true);
    try {
      const [pRes, lRes] = await Promise.all([
        apiRequest<{ products: ProductRow[] }>(`/api/v1/businesses/${businessId}/products`),
        apiRequest<LookupRes>(`/api/v1/businesses/${businessId}/master-lookups`),
      ]);
      setRows(pRes.products);
      setLookups(lRes);
    } catch (err) {
      onNotify('error', err instanceof Error ? err.message : 'Unable to load products.');
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    load();
  }, [businessId]);

  const openCreate = () => {
    setEditing(null);
    setAutoSku(true);
    setAutoBarcode(true);
    setInlineCategoryOpen(false);
    setInlineUnitOpen(false);
    setInlineCatName('');
    setInlineUnit({ code: '', name: '', allowDecimal: false });
    const defaultTax = lookups.taxCodes.find((t) => t.isDefault) ?? lookups.taxCodes[0];
    setForm({
      sku: '',
      barcode: '',
      name: '',
      description: '',
      productType: 'SINGLE',
      categoryId: lookups.categories[0]?.id ?? '',
      brandId: lookups.brands[0]?.id ?? '',
      unitId: lookups.units[0]?.id ?? '',
      taxCodeId: defaultTax?.id ?? '',
      costPrice: '0',
      sellingPrice: '0',
      wholesalePrice: '0',
      minSellingPrice: '0',
      reorderLevel: '5',
      trackInventory: true,
      trackBatches: false,
      trackSerials: false,
      trackExpiry: false,
      warrantyMonths: '0',
      isActive: true,
    });
    setModalOpen(true);
  };

  const openEdit = (p: ProductRow) => {
    setEditing(p);
    setAutoSku(false);
    setAutoBarcode(false);
    setInlineCategoryOpen(false);
    setInlineUnitOpen(false);
    setForm({
      sku: p.sku,
      barcode: p.barcode ?? '',
      name: p.name,
      description: p.description ?? '',
      productType: p.productType,
      categoryId: p.categoryId ?? '',
      brandId: p.brandId ?? '',
      unitId: p.unitId ?? '',
      taxCodeId: p.taxCodeId ?? '',
      costPrice: String(Number(p.costPrice)),
      sellingPrice: String(Number(p.sellingPrice)),
      wholesalePrice: String(Number(p.wholesalePrice)),
      minSellingPrice: String(Number(p.minSellingPrice)),
      reorderLevel: String(Number(p.reorderLevel)),
      trackInventory: p.trackInventory,
      trackBatches: p.trackBatches,
      trackSerials: p.trackSerials,
      trackExpiry: p.trackExpiry,
      warrantyMonths: String(p.warrantyMonths),
      isActive: p.isActive,
    });
    setModalOpen(true);
  };

  const existingSkus = rows.map((r) => r.sku);
  const existingBarcodes = rows.map((r) => r.barcode ?? '').filter(Boolean);

  const handleNameChange = (nextName: string) => {
    setForm((prev) => {
      const updated = { ...prev, name: nextName };
      if (!editing && nextName.trim().length >= 2) {
        if (autoSku) updated.sku = generateSkuFromName(nextName, existingSkus);
        if (autoBarcode) updated.barcode = generateEan13Barcode(nextName, existingBarcodes);
      }
      return updated;
    });
  };

  const handleInlineAddCategory = async () => {
    const cleanName = inlineCatName.trim();
    if (cleanName.length < 2) {
      onNotify('error', 'Enter a category name (at least 2 characters).');
      return;
    }
    setInlineSaving(true);
    try {
      const code = generateCodeFromName(cleanName, 10);
      const res = await apiRequest<{ item: { id: string; code: string; name: string } }>(
        `/api/v1/businesses/${businessId}/master-lookups/categories`,
        {
          method: 'POST',
          body: JSON.stringify({ code, name: cleanName }),
        },
      );
      setLookups((prev) => ({
        ...prev,
        categories: [...prev.categories, res.item].sort((a, b) => a.name.localeCompare(b.name)),
      }));
      setForm((prev) => ({ ...prev, categoryId: res.item.id }));
      setInlineCatName('');
      setInlineCategoryOpen(false);
      onNotify('success', `Category "${res.item.name}" added and selected.`);
    } catch (err) {
      onNotify('error', err instanceof Error ? err.message : 'Unable to add category.');
    } finally {
      setInlineSaving(false);
    }
  };

  const handleInlineAddUnit = async () => {
    const cleanName = inlineUnit.name.trim();
    const cleanCode = (inlineUnit.code.trim() || generateCodeFromName(cleanName, 6)).toUpperCase();
    if (cleanName.length < 1 || cleanCode.length < 1) {
      onNotify('error', 'Enter a unit name and code (e.g. BDL / Bundle).');
      return;
    }
    setInlineSaving(true);
    try {
      const res = await apiRequest<{ item: { id: string; code: string; name: string; allowDecimal: boolean } }>(
        `/api/v1/businesses/${businessId}/master-lookups/units`,
        {
          method: 'POST',
          body: JSON.stringify({ code: cleanCode, name: cleanName, allowDecimal: inlineUnit.allowDecimal }),
        },
      );
      setLookups((prev) => ({
        ...prev,
        units: [...prev.units, res.item].sort((a, b) => a.code.localeCompare(b.code)),
      }));
      setForm((prev) => ({ ...prev, unitId: res.item.id }));
      setInlineUnit({ code: '', name: '', allowDecimal: false });
      setInlineUnitOpen(false);
      onNotify('success', `Unit "${res.item.code} — ${res.item.name}" added and selected.`);
    } catch (err) {
      onNotify('error', err instanceof Error ? err.message : 'Unable to add unit.');
    } finally {
      setInlineSaving(false);
    }
  };

  const handleSave = async (e: React.FormEvent) => {
    e.preventDefault();
    setSaving(true);
    try {
      const payload = {
        ...form,
        costPrice: Number(form.costPrice),
        sellingPrice: Number(form.sellingPrice),
        wholesalePrice: Number(form.wholesalePrice),
        minSellingPrice: Number(form.minSellingPrice),
        reorderLevel: Number(form.reorderLevel),
        warrantyMonths: Number(form.warrantyMonths),
      };
      if (editing) {
        const { sku: _sku, ...rest } = payload;
        void _sku;
        await apiRequest(`/api/v1/businesses/${businessId}/products/${editing.id}`, {
          method: 'PATCH',
          body: JSON.stringify(rest),
        });
        onNotify('success', `Updated product ${form.name}.`);
      } else {
        await apiRequest(`/api/v1/businesses/${businessId}/products`, {
          method: 'POST',
          body: JSON.stringify(payload),
        });
        onNotify('success', `Created product ${form.name} (${form.sku}).`);
      }
      setModalOpen(false);
      await load();
    } catch (err) {
      onNotify('error', err instanceof Error ? err.message : 'Unable to save product.');
    } finally {
      setSaving(false);
    }
  };

  const handleAddLookup = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!lookupModal) return;
    setSaving(true);
    try {
      await apiRequest(`/api/v1/businesses/${businessId}/master-lookups/${lookupModal}`, {
        method: 'POST',
        body: JSON.stringify(lookupForm),
      });
      onNotify('success', `Added ${lookupForm.name}.`);
      setLookupModal(null);
      setLookupForm({ code: '', name: '', allowDecimal: false });
      await load();
    } catch (err) {
      onNotify('error', err instanceof Error ? err.message : 'Unable to add lookup item.');
    } finally {
      setSaving(false);
    }
  };

  const filtered = rows.filter((p) =>
    `${p.sku} ${p.barcode ?? ''} ${p.name} ${p.categoryName ?? ''}`.toLowerCase().includes(search.toLowerCase()),
  );

  return (
    <div className="space-y-6">
      <SectionHeader
        title="Products & Services"
        subtitle="Manage SKUs, barcodes, pricing tiers, Tanzania VAT assignments, batch/expiry tracking, and live FIFO inventory balances."
        actions={
          <>
            {canCreate && (
              <>
                <Button variant="secondary" size="sm" onClick={downloadProductTemplate}>
                  <Download className="h-3.5 w-3.5" />
                  Template
                </Button>
                <Button variant="secondary" size="sm" onClick={() => setBulkModalOpen(true)}>
                  <Upload className="h-3.5 w-3.5" />
                  Bulk Upload
                </Button>
              </>
            )}
            <Button
              variant="secondary"
              size="sm"
              onClick={() =>
                exportToCsv(
                  'mutamark-products.csv',
                  ['SKU', 'Barcode', 'Name', 'Type', 'Category', 'Unit', 'Tax', 'Cost Price', 'Selling Price', 'Stock Qty', 'Stock Value'],
                  filtered.map((p) => [p.sku, p.barcode, p.name, p.productType, p.categoryName, p.unitCode, p.taxCode, p.costPrice, p.sellingPrice, p.stockOnHand, p.stockValue]),
                )
              }
            >
              <Download className="h-3.5 w-3.5" />
              Export CSV
            </Button>
            {canCreate && (
              <Button size="sm" onClick={openCreate}>
                <Plus className="h-3.5 w-3.5" />
                Add Product
              </Button>
            )}
          </>
        }
      />

      <div className="flex items-center gap-3">
        <div className="relative flex-1 max-w-sm">
          <Search className="h-4 w-4 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2" />
          <Input className="pl-9" value={search} onChange={(e) => setSearch(e.target.value)} placeholder="Search SKU, barcode, or product name..." />
        </div>
        <span className="text-xs text-slate-500 tabular-nums">{filtered.length} items</span>
      </div>

      {loading ? (
        <SkeletonRows rows={5} cols={7} />
      ) : filtered.length === 0 ? (
        <EmptyState
          title="No products or services yet"
          description="Add your first product or service SKU. Stocked items integrate directly with FIFO cost layers and General Ledger postings."
          action={canCreate ? <Button onClick={openCreate}>Add First Product</Button> : undefined}
        />
      ) : (
        <div className="overflow-x-auto rounded-lg border border-slate-200 bg-white">
          <table className="w-full text-left text-sm">
            <thead className="bg-slate-50 border-b border-slate-200 text-xs font-semibold text-slate-600">
              <tr>
                <th className="px-4 py-3">SKU</th>
                <th className="px-4 py-3">Product / Service</th>
                <th className="px-4 py-3">Tax</th>
                <th className="px-4 py-3 text-right">Cost</th>
                <th className="px-4 py-3 text-right">Selling Price</th>
                <th className="px-4 py-3 text-right">On Hand</th>
                <th className="px-4 py-3 text-right">Stock Value</th>
                <th className="px-4 py-3 text-right">Actions</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100">
              {filtered.map((p) => (
                <tr key={p.id} className="hover:bg-slate-50/70">
                  <td className="px-4 py-3 font-mono text-xs text-slate-700">
                    <div>{p.sku}</div>
                    {p.barcode && <div className="text-slate-400">{p.barcode}</div>}
                  </td>
                  <td className="px-4 py-3">
                    <p className="font-medium text-slate-900">{p.name}</p>
                    <p className="text-xs text-slate-500">
                      {[p.categoryName, p.brandName, p.productType === 'SERVICE' ? 'Service' : null, p.trackBatches ? 'Batch' : null, p.trackExpiry ? 'Expiry' : null].filter(Boolean).join(' · ') || 'Standard'}
                    </p>
                  </td>
                  <td className="px-4 py-3 font-mono text-xs text-slate-600">
                    {p.taxCode ? `${p.taxCode} (${Number(p.taxRate ?? 0).toFixed(0)}%)` : '—'}
                  </td>
                  <td className="px-4 py-3 text-right font-mono text-xs text-slate-600 tabular-nums">
                    {formatMoney(p.costPrice, currency, 0)}
                  </td>
                  <td className="px-4 py-3 text-right font-mono text-xs font-medium text-slate-900 tabular-nums">
                    {formatMoney(p.sellingPrice, currency, 0)}
                  </td>
                  <td className="px-4 py-3 text-right font-mono text-xs text-slate-900 tabular-nums">
                    {p.trackInventory ? `${formatQty(p.stockOnHand)} ${p.unitCode ?? ''}` : 'N/A'}
                  </td>
                  <td className="px-4 py-3 text-right font-mono text-xs text-slate-700 tabular-nums">
                    {p.trackInventory ? formatMoney(p.stockValue, currency, 0) : '—'}
                  </td>
                  <td className="px-4 py-3 text-right">
                    {canEdit && (
                      <Button size="sm" variant="ghost" onClick={() => openEdit(p)}>
                        <Edit3 className="h-3.5 w-3.5" />
                        Edit
                      </Button>
                    )}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}

      <Modal open={modalOpen} title={editing ? `Edit ${editing.name}` : 'Add Product / Service'} onClose={() => setModalOpen(false)} maxWidth="max-w-2xl">
        <form onSubmit={handleSave} className="space-y-4">
          <Field label="Product / Service Name" required hint={!editing ? 'SKU and EAN-13 barcode auto-generate as you type the item name.' : undefined}>
            <Input value={form.name} onChange={(e) => handleNameChange(e.target.value)} placeholder="Portland Cement 50kg Bag" required />
          </Field>
          <div className="grid grid-cols-1 sm:grid-cols-3 gap-4">
            <div className="space-y-1">
              <div className="flex items-center justify-between">
                <label className="text-xs font-medium text-slate-700">SKU (Auto / Manual)</label>
                {!editing && (
                  <button
                    type="button"
                    onClick={() => {
                      setAutoSku(true);
                      setForm((p) => ({ ...p, sku: generateSkuFromName(p.name || 'ITEM', existingSkus) }));
                    }}
                    className="inline-flex items-center gap-1 text-[11px] font-medium text-[#1d63b8] hover:underline cursor-pointer"
                  >
                    <Sparkles className="h-3 w-3" /> Auto
                  </button>
                )}
              </div>
              <Input
                value={form.sku}
                disabled={Boolean(editing)}
                onChange={(e) => {
                  setAutoSku(false);
                  setForm({ ...form, sku: e.target.value.toUpperCase() });
                }}
                placeholder="Auto-generated from name"
              />
            </div>
            <div className="space-y-1">
              <div className="flex items-center justify-between">
                <label className="text-xs font-medium text-slate-700">Barcode (EAN-13)</label>
                <button
                  type="button"
                  onClick={() => {
                    setAutoBarcode(true);
                    setForm((p) => ({ ...p, barcode: generateEan13Barcode(p.name || 'ITEM', existingBarcodes) }));
                  }}
                  className="inline-flex items-center gap-1 text-[11px] font-medium text-[#1d63b8] hover:underline cursor-pointer"
                >
                  <Sparkles className="h-3 w-3" /> Auto
                </button>
              </div>
              <Input
                value={form.barcode}
                onChange={(e) => {
                  setAutoBarcode(false);
                  setForm({ ...form, barcode: e.target.value });
                }}
                placeholder="200XXXXXXXXX"
              />
            </div>
            <Field label="Type">
              <Select value={form.productType} onChange={(e) => setForm({ ...form, productType: e.target.value as ProductRow['productType'], trackInventory: e.target.value !== 'SERVICE' })}>
                <option value="SINGLE">Stocked Product</option>
                <option value="SERVICE">Service (Non-stock)</option>
                <option value="COMBO">Combo / Bundle</option>
              </Select>
            </Field>
          </div>
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
            <div className="space-y-1.5">
              <div className="flex items-center justify-between">
                <label className="text-xs font-medium text-slate-700">Category</label>
                {canCreate && (
                  <button
                    type="button"
                    onClick={() => setInlineCategoryOpen((v) => !v)}
                    className="text-[11px] font-medium text-[#1d63b8] hover:underline cursor-pointer"
                  >
                    {inlineCategoryOpen ? 'Close' : '+ Add Category'}
                  </button>
                )}
              </div>
              <Select value={form.categoryId} onChange={(e) => setForm({ ...form, categoryId: e.target.value })}>
                <option value="">None</option>
                {lookups.categories.map((c) => <option key={c.id} value={c.id}>{c.name}</option>)}
              </Select>
              {inlineCategoryOpen && (
                <div className="flex items-center gap-1.5 pt-1">
                  <Input
                    value={inlineCatName}
                    onChange={(e) => setInlineCatName(e.target.value)}
                    placeholder="New category name"
                    onKeyDown={(e) => {
                      if (e.key === 'Enter') {
                        e.preventDefault();
                        void handleInlineAddCategory();
                      }
                    }}
                  />
                  <Button type="button" size="sm" disabled={inlineSaving} onClick={handleInlineAddCategory}>Add</Button>
                </div>
              )}
            </div>

            <div className="space-y-1.5">
              <div className="flex items-center justify-between">
                <label className="text-xs font-medium text-slate-700">Unit of Measure</label>
                {canCreate && (
                  <button
                    type="button"
                    onClick={() => setInlineUnitOpen((v) => !v)}
                    className="text-[11px] font-medium text-[#1d63b8] hover:underline cursor-pointer"
                  >
                    {inlineUnitOpen ? 'Close' : '+ Add Unit'}
                  </button>
                )}
              </div>
              <Select value={form.unitId} onChange={(e) => setForm({ ...form, unitId: e.target.value })}>
                <option value="">None</option>
                {lookups.units.map((u) => <option key={u.id} value={u.id}>{u.code} — {u.name}</option>)}
              </Select>
              {inlineUnitOpen && (
                <div className="space-y-1.5 pt-1 rounded-md border border-slate-200 bg-slate-50 p-2">
                  <div className="grid grid-cols-3 gap-1.5">
                    <Input
                      value={inlineUnit.code}
                      onChange={(e) => setInlineUnit({ ...inlineUnit, code: e.target.value.toUpperCase() })}
                      placeholder="Code (BDL)"
                    />
                    <div className="col-span-2">
                      <Input
                        value={inlineUnit.name}
                        onChange={(e) => setInlineUnit({ ...inlineUnit, name: e.target.value })}
                        placeholder="Name (Bundle)"
                      />
                    </div>
                  </div>
                  <div className="flex items-center justify-between">
                    <label className="flex items-center gap-1.5 text-[11px] text-slate-600 cursor-pointer">
                      <input
                        type="checkbox"
                        checked={inlineUnit.allowDecimal}
                        onChange={(e) => setInlineUnit({ ...inlineUnit, allowDecimal: e.target.checked })}
                      />
                      Allow decimals
                    </label>
                    <Button type="button" size="sm" disabled={inlineSaving} onClick={handleInlineAddUnit}>Add Unit</Button>
                  </div>
                </div>
              )}
            </div>
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
            <Field label="Brand">
              <Select value={form.brandId} onChange={(e) => setForm({ ...form, brandId: e.target.value })}>
                <option value="">None</option>
                {lookups.brands.map((b) => <option key={b.id} value={b.id}>{b.name}</option>)}
              </Select>
            </Field>
            <Field label="Tax Code">
              <Select value={form.taxCodeId} onChange={(e) => setForm({ ...form, taxCodeId: e.target.value })}>
                <option value="">None</option>
                {lookups.taxCodes.map((t) => <option key={t.id} value={t.id}>{t.code} ({Number(t.rate).toFixed(0)}%)</option>)}
              </Select>
            </Field>
          </div>
          <div className="grid grid-cols-2 sm:grid-cols-4 gap-3">
            <Field label={`Purchase Cost (${currency})`}>
              <Input type="number" step="0.01" min={0} value={form.costPrice} onChange={(e) => setForm({ ...form, costPrice: e.target.value })} />
            </Field>
            <Field label={`Selling Price (${currency})`}>
              <Input type="number" step="0.01" min={0} value={form.sellingPrice} onChange={(e) => setForm({ ...form, sellingPrice: e.target.value })} />
            </Field>
            <Field label={`Wholesale (${currency})`}>
              <Input type="number" step="0.01" min={0} value={form.wholesalePrice} onChange={(e) => setForm({ ...form, wholesalePrice: e.target.value })} />
            </Field>
            <Field label="Reorder Level">
              <Input type="number" step="0.01" min={0} value={form.reorderLevel} onChange={(e) => setForm({ ...form, reorderLevel: e.target.value })} />
            </Field>
          </div>
          <div className="flex flex-wrap items-center gap-5 pt-2 text-sm text-slate-700">
            <label className="flex items-center gap-2 cursor-pointer">
              <input type="checkbox" disabled={form.productType === 'SERVICE'} checked={form.trackInventory} onChange={(e) => setForm({ ...form, trackInventory: e.target.checked })} />
              Track Inventory
            </label>
            <label className="flex items-center gap-2 cursor-pointer">
              <input type="checkbox" checked={form.trackBatches} onChange={(e) => setForm({ ...form, trackBatches: e.target.checked })} />
              Batch Tracking
            </label>
            <label className="flex items-center gap-2 cursor-pointer">
              <input type="checkbox" checked={form.trackExpiry} onChange={(e) => setForm({ ...form, trackExpiry: e.target.checked })} />
              Expiry Dates
            </label>
            <label className="flex items-center gap-2 cursor-pointer">
              <input type="checkbox" checked={form.trackSerials} onChange={(e) => setForm({ ...form, trackSerials: e.target.checked })} />
              Serial Numbers
            </label>
          </div>
          <Field label="Description">
            <RichTextEditor
              compact
              value={form.description}
              onChange={(html) => setForm({ ...form, description: html })}
              placeholder="Product specifications, features, warranty notes, or comparison table..."
            />
          </Field>
          <div className="flex justify-end gap-2 pt-3 border-t border-slate-200">
            <Button variant="secondary" onClick={() => setModalOpen(false)}>Cancel</Button>
            <Button type="submit" disabled={saving}>{saving ? 'Saving...' : 'Save Product'}</Button>
          </div>
        </form>
      </Modal>

      <Modal open={Boolean(lookupModal)} title={`Add ${lookupModal === 'categories' ? 'Product Category' : lookupModal === 'brands' ? 'Brand' : 'Unit of Measure'}`} onClose={() => setLookupModal(null)} maxWidth="max-w-md">
        <form onSubmit={handleAddLookup} className="space-y-4">
          <Field label="Code" hint="Auto from name if blank">
            <Input value={lookupForm.code} onChange={(e) => setLookupForm({ ...lookupForm, code: e.target.value.toUpperCase() })} placeholder="Auto-generated" />
          </Field>
          <Field label="Name" required>
            <Input value={lookupForm.name} onChange={(e) => setLookupForm({ ...lookupForm, name: e.target.value })} required />
          </Field>
          {lookupModal === 'units' && (
            <label className="flex items-center gap-2 text-sm text-slate-700 cursor-pointer">
              <input type="checkbox" checked={lookupForm.allowDecimal} onChange={(e) => setLookupForm({ ...lookupForm, allowDecimal: e.target.checked })} />
              Allow decimal quantities
            </label>
          )}
          <div className="flex justify-end gap-2 pt-3 border-t border-slate-200">
            <Button variant="secondary" onClick={() => setLookupModal(null)}>Cancel</Button>
            <Button type="submit" disabled={saving}>{saving ? 'Saving...' : 'Add'}</Button>
          </div>
        </form>
      </Modal>

      <BulkImportProductsModal
        open={bulkModalOpen}
        onClose={() => setBulkModalOpen(false)}
        businessId={businessId}
        currency={currency}
        existingSkus={existingSkus}
        existingBarcodes={existingBarcodes}
        onImported={load}
        onNotify={onNotify}
      />
    </div>
  );
}
