import React, { useState } from 'react';
import { Download, Edit3, Plus, RefreshCw } from 'lucide-react';
import { apiRequest, exportToCsv } from '../../lib/api.ts';
import { generateUniqueCodeFromName } from '../../lib/sku-barcode.ts';
import type { Business } from '../../types/erp.ts';
import { Button, EmptyState, Field, Input, Modal, SectionHeader, Select, StatusText } from '../ui/Primitives.tsx';

export function BusinessesView({
  businesses,
  activeBusinessId,
  isSuperAdmin,
  canEdit,
  onSelectBusiness,
  onRefresh,
  onNotify,
  openCreateExternal,
  onCloseCreateExternal,
}: {
  businesses: Business[];
  activeBusinessId: string | null;
  isSuperAdmin: boolean;
  canEdit: boolean;
  onSelectBusiness: (id: string) => void;
  onRefresh: (selectId?: string) => Promise<void>;
  onNotify: (type: 'success' | 'error', message: string) => void;
  openCreateExternal: boolean;
  onCloseCreateExternal: () => void;
}) {
  const [modalMode, setModalMode] = useState<'create' | 'edit' | null>(null);
  const [editing, setEditing] = useState<Business | null>(null);
  const [saving, setSaving] = useState(false);
  const [autoCode, setAutoCode] = useState(true);

  const [form, setForm] = useState({
    code: '',
    legalName: '',
    tradingName: '',
    tinNumber: '',
    vrnNumber: '',
    registrationNumber: '',
    industry: '',
    email: '',
    phone: '',
    physicalAddress: '',
    city: 'Dar es Salaam',
    country: 'Tanzania',
    baseCurrency: 'TZS',
    timezone: 'Africa/Dar_es_Salaam',
    inventoryValuationMethod: 'FIFO' as 'FIFO' | 'WEIGHTED_AVERAGE',
    defaultTaxRate: '18',
    taxInclusiveDefault: false,
    fiscalYearStartMonth: '1',
    decimalPrecision: '2',
    createHeadOffice: true,
    headOfficeName: 'Head Office — Dar es Salaam',
    mainWarehouseName: 'Main Warehouse',
  });

  const isCreateOpen = modalMode === 'create' || openCreateExternal;

  const openCreate = () => {
    setEditing(null);
    setAutoCode(true);
    setForm({
      code: '',
      legalName: '',
      tradingName: '',
      tinNumber: '',
      vrnNumber: '',
      registrationNumber: '',
      industry: 'General Trading & Distribution',
      email: '',
      phone: '',
      physicalAddress: '',
      city: 'Dar es Salaam',
      country: 'Tanzania',
      baseCurrency: 'TZS',
      timezone: 'Africa/Dar_es_Salaam',
      inventoryValuationMethod: 'FIFO',
      defaultTaxRate: '18',
      taxInclusiveDefault: false,
      fiscalYearStartMonth: '1',
      decimalPrecision: '2',
      createHeadOffice: true,
      headOfficeName: 'Head Office — Dar es Salaam',
      mainWarehouseName: 'Main Warehouse',
    });
    setModalMode('create');
  };

  const openEdit = (biz: Business) => {
    setEditing(biz);
    setAutoCode(false);
    setForm({
      code: biz.code,
      legalName: biz.legalName,
      tradingName: biz.tradingName,
      tinNumber: biz.tinNumber ?? '',
      vrnNumber: biz.vrnNumber ?? '',
      registrationNumber: biz.registrationNumber ?? '',
      industry: biz.industry ?? '',
      email: biz.email ?? '',
      phone: biz.phone ?? '',
      physicalAddress: biz.physicalAddress ?? '',
      city: biz.city ?? 'Dar es Salaam',
      country: biz.country,
      baseCurrency: biz.baseCurrency,
      timezone: biz.timezone,
      inventoryValuationMethod: biz.inventoryValuationMethod,
      defaultTaxRate: String(Number(biz.defaultTaxRate)),
      taxInclusiveDefault: biz.taxInclusiveDefault,
      fiscalYearStartMonth: String(biz.fiscalYearStartMonth),
      decimalPrecision: String(biz.decimalPrecision),
      createHeadOffice: false,
      headOfficeName: '',
      mainWarehouseName: '',
    });
    setModalMode('edit');
  };

  const closeModal = () => {
    setModalMode(null);
    setEditing(null);
    onCloseCreateExternal();
  };

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setSaving(true);
    try {
      if (editing) {
        await apiRequest(`/api/v1/businesses/${editing.id}`, {
          method: 'PATCH',
          body: JSON.stringify({
            legalName: form.legalName,
            tradingName: form.tradingName,
            tinNumber: form.tinNumber,
            vrnNumber: form.vrnNumber,
            registrationNumber: form.registrationNumber,
            industry: form.industry,
            email: form.email,
            phone: form.phone,
            physicalAddress: form.physicalAddress,
            city: form.city,
            country: form.country,
            baseCurrency: form.baseCurrency,
            timezone: form.timezone,
            inventoryValuationMethod: form.inventoryValuationMethod,
            defaultTaxRate: Number(form.defaultTaxRate),
            taxInclusiveDefault: form.taxInclusiveDefault,
            fiscalYearStartMonth: Number(form.fiscalYearStartMonth),
            decimalPrecision: Number(form.decimalPrecision),
          }),
        });
        onNotify('success', `Updated business profile for ${form.tradingName}.`);
        closeModal();
        await onRefresh(editing.id);
      } else {
        const res = await apiRequest<{ business: Business }>('/api/v1/businesses', {
          method: 'POST',
          body: JSON.stringify({
            code: autoCode ? '' : form.code.trim(),
            legalName: form.legalName,
            tradingName: form.tradingName,
            tinNumber: form.tinNumber,
            vrnNumber: form.vrnNumber,
            registrationNumber: form.registrationNumber,
            industry: form.industry,
            email: form.email,
            phone: form.phone,
            physicalAddress: form.physicalAddress,
            city: form.city,
            country: form.country,
            baseCurrency: form.baseCurrency,
            timezone: form.timezone,
            inventoryValuationMethod: form.inventoryValuationMethod,
            defaultTaxRate: Number(form.defaultTaxRate),
            taxInclusiveDefault: form.taxInclusiveDefault,
            fiscalYearStartMonth: Number(form.fiscalYearStartMonth),
            decimalPrecision: Number(form.decimalPrecision),
            createHeadOffice: form.createHeadOffice,
            headOfficeName: form.headOfficeName || 'Head Office',
            mainWarehouseName: form.mainWarehouseName || 'Main Warehouse',
          }),
        });
        onNotify(
          'success',
          `Registered ${res.business.tradingName} with Tanzania VAT (${form.defaultTaxRate}%), fiscal periods, and numbering sequences.`,
        );
        closeModal();
        await onRefresh(res.business.id);
      }
    } catch (err) {
      onNotify('error', err instanceof Error ? err.message : 'Unable to save business.');
    } finally {
      setSaving(false);
    }
  };

  return (
    <div className="space-y-6">
      <SectionHeader
        title="Businesses"
        subtitle="Manage registered legal entities with strict database-level data isolation, independent tax rules, and fiscal years."
        actions={
          <>
            {businesses.length > 0 && (
              <Button
                variant="secondary"
                onClick={() =>
                  exportToCsv(
                    'mutamark-businesses.csv',
                    ['Code', 'Trading Name', 'Legal Name', 'TIN', 'VRN', 'Country', 'Currency', 'VAT %', 'Costing', 'Branches', 'Warehouses'],
                    businesses.map((b) => [
                      b.code,
                      b.tradingName,
                      b.legalName,
                      b.tinNumber,
                      b.vrnNumber,
                      b.country,
                      b.baseCurrency,
                      Number(b.defaultTaxRate).toFixed(2),
                      b.inventoryValuationMethod,
                      b.counts?.branches ?? 0,
                      b.counts?.warehouses ?? 0,
                    ]),
                  )
                }
              >
                <Download className="h-4 w-4" />
                Export CSV
              </Button>
            )}
            {isSuperAdmin && (
              <Button onClick={openCreate}>
                <Plus className="h-4 w-4" />
                Register Business
              </Button>
            )}
          </>
        }
      />

      {businesses.length === 0 ? (
        <EmptyState
          title="No businesses registered yet"
          description="Register Mutamark Enterprises (or any subsidiary unit) to auto-provision branches, warehouses, departments, Tanzania VAT rules, fiscal periods, and document sequences."
          action={
            isSuperAdmin ? (
              <Button onClick={openCreate}>
                <Plus className="h-4 w-4" />
                Register First Business
              </Button>
            ) : undefined
          }
        />
      ) : (
        <div className="overflow-x-auto rounded-lg border border-slate-200 bg-white">
          <table className="w-full text-left text-sm">
            <thead className="bg-slate-50 border-b border-slate-200 text-xs font-semibold text-slate-600">
              <tr>
                <th className="px-4 py-3">Business</th>
                <th className="px-4 py-3">Tax IDs (TIN / VRN)</th>
                <th className="px-4 py-3">Localization</th>
                <th className="px-4 py-3">Costing</th>
                <th className="px-4 py-3 text-right">Branches</th>
                <th className="px-4 py-3 text-right">Warehouses</th>
                <th className="px-4 py-3">Status</th>
                <th className="px-4 py-3 text-right">Actions</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100">
              {businesses.map((b) => {
                const isSelected = b.id === activeBusinessId;
                return (
                  <tr key={b.id} className={isSelected ? 'bg-[#eff6ff]/50' : 'hover:bg-slate-50/70'}>
                    <td className="px-4 py-3">
                      <p className="font-semibold text-slate-900">{b.tradingName}</p>
                      <p className="text-xs text-slate-500">
                        <span className="font-mono">{b.code}</span> · {b.legalName}
                      </p>
                    </td>
                    <td className="px-4 py-3 font-mono text-xs text-slate-700 tabular-nums">
                      <div>TIN: {b.tinNumber || '—'}</div>
                      <div className="text-slate-500">VRN: {b.vrnNumber || '—'}</div>
                    </td>
                    <td className="px-4 py-3 text-xs text-slate-700">
                      <div>{b.country} · {b.baseCurrency} · VAT {Number(b.defaultTaxRate).toFixed(0)}%</div>
                      <div className="text-slate-500">{b.timezone}</div>
                    </td>
                    <td className="px-4 py-3 text-xs font-medium text-slate-700">
                      {b.inventoryValuationMethod === 'FIFO' ? 'FIFO' : 'Weighted Avg'}
                    </td>
                    <td className="px-4 py-3 text-right font-mono tabular-nums text-slate-700">
                      {b.counts?.branches ?? 0}
                    </td>
                    <td className="px-4 py-3 text-right font-mono tabular-nums text-slate-700">
                      {b.counts?.warehouses ?? 0}
                    </td>
                    <td className="px-4 py-3">
                      <StatusText status={b.isActive ? 'ACTIVE' : 'SUSPENDED'} />
                    </td>
                    <td className="px-4 py-3 text-right">
                      <div className="inline-flex items-center gap-1.5">
                        {!isSelected && (
                          <Button size="sm" variant="secondary" onClick={() => onSelectBusiness(b.id)}>
                            Switch
                          </Button>
                        )}
                        {canEdit && (
                          <Button size="sm" variant="ghost" onClick={() => openEdit(b)} aria-label={`Edit ${b.tradingName}`}>
                            <Edit3 className="h-3.5 w-3.5" />
                            Edit
                          </Button>
                        )}
                      </div>
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      )}

      <Modal
        open={isCreateOpen || modalMode === 'edit'}
        title={editing ? `Edit ${editing.tradingName}` : 'Register New Business'}
        subtitle={
          editing
            ? 'Changes are logged automatically in the immutable audit trail.'
            : 'Creates the tenant entity plus Tanzania VAT codes, document sequences, fiscal year, and optional Head Office.'
        }
        onClose={closeModal}
        maxWidth="max-w-2xl"
      >
        <form onSubmit={handleSubmit} className="space-y-4">
          <div className="grid grid-cols-1 sm:grid-cols-3 gap-4">
            <Field label="Business Code" hint={editing ? 'Immutable code' : autoCode ? 'Auto from name' : 'Custom code'}>
              <div className="flex gap-1.5">
                <Input
                  value={form.code}
                  onChange={(e) => {
                    setAutoCode(false);
                    setForm({ ...form, code: e.target.value.toUpperCase() });
                  }}
                  placeholder="Auto (e.g. MMK)"
                  disabled={Boolean(editing)}
                />
                {!editing && (
                  <Button
                    type="button"
                    size="sm"
                    variant="secondary"
                    onClick={() => {
                      setAutoCode(true);
                      const next = form.tradingName
                        ? generateUniqueCodeFromName(form.tradingName, businesses.map((b) => b.code), 16, 'BIZ')
                        : '';
                      setForm({ ...form, code: next });
                    }}
                  >
                    <RefreshCw className="h-3.5 w-3.5" />
                  </Button>
                )}
              </div>
            </Field>
            <div className="sm:col-span-2">
              <Field label="Trading Name" required>
                <Input
                  value={form.tradingName}
                  onChange={(e) => {
                    const name = e.target.value;
                    setForm((prev) => ({
                      ...prev,
                      tradingName: name,
                      code:
                        !editing && autoCode && name.trim().length >= 2
                          ? generateUniqueCodeFromName(name, businesses.map((b) => b.code), 16, 'BIZ')
                          : !editing && autoCode
                            ? ''
                            : prev.code,
                    }));
                  }}
                  placeholder="Mutamark Enterprises"
                  required
                />
              </Field>
            </div>
          </div>

          <Field label="Registered Legal Name" required>
            <Input
              value={form.legalName}
              onChange={(e) => setForm({ ...form, legalName: e.target.value })}
              placeholder="Mutamark Enterprises Limited"
              required
            />
          </Field>

          <div className="grid grid-cols-1 sm:grid-cols-3 gap-4">
            <Field label="TIN Number (TRA)">
              <Input value={form.tinNumber} onChange={(e) => setForm({ ...form, tinNumber: e.target.value })} placeholder="123-456-789" />
            </Field>
            <Field label="VRN (VAT Reg. No.)">
              <Input value={form.vrnNumber} onChange={(e) => setForm({ ...form, vrnNumber: e.target.value })} placeholder="40-012345-A" />
            </Field>
            <Field label="BRELA Reg. No.">
              <Input value={form.registrationNumber} onChange={(e) => setForm({ ...form, registrationNumber: e.target.value })} />
            </Field>
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-3 gap-4">
            <Field label="Email">
              <Input type="email" value={form.email} onChange={(e) => setForm({ ...form, email: e.target.value })} placeholder="info@mutamark.co.tz" />
            </Field>
            <Field label="Phone">
              <Input value={form.phone} onChange={(e) => setForm({ ...form, phone: e.target.value })} placeholder="+255 7XX XXX XXX" />
            </Field>
            <Field label="City / Region">
              <Input value={form.city} onChange={(e) => setForm({ ...form, city: e.target.value })} />
            </Field>
          </div>

          <Field label="Physical Address">
            <Input value={form.physicalAddress} onChange={(e) => setForm({ ...form, physicalAddress: e.target.value })} />
          </Field>

          <div className="pt-3 border-t border-slate-200 grid grid-cols-1 sm:grid-cols-4 gap-4">
            <Field label="Currency" required>
              <Input value={form.baseCurrency} maxLength={3} onChange={(e) => setForm({ ...form, baseCurrency: e.target.value.toUpperCase() })} required />
            </Field>
            <Field label="Default VAT (%)" required>
              <Input type="number" step="0.01" min="0" max="100" value={form.defaultTaxRate} onChange={(e) => setForm({ ...form, defaultTaxRate: e.target.value })} required />
            </Field>
            <Field label="Inventory Costing" required>
              <Select
                value={form.inventoryValuationMethod}
                onChange={(e) => setForm({ ...form, inventoryValuationMethod: e.target.value as 'FIFO' | 'WEIGHTED_AVERAGE' })}
              >
                <option value="FIFO">FIFO</option>
                <option value="WEIGHTED_AVERAGE">Weighted Average</option>
              </Select>
            </Field>
            <Field label="FY Start Month">
              <Select value={form.fiscalYearStartMonth} onChange={(e) => setForm({ ...form, fiscalYearStartMonth: e.target.value })}>
                <option value="1">January</option>
                <option value="7">July</option>
                <option value="4">April</option>
                <option value="10">October</option>
              </Select>
            </Field>
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
            <Field label="Timezone">
              <Select value={form.timezone} onChange={(e) => setForm({ ...form, timezone: e.target.value })}>
                <option value="Africa/Dar_es_Salaam">Africa/Dar_es_Salaam (EAT)</option>
                <option value="Africa/Nairobi">Africa/Nairobi (EAT)</option>
                <option value="Africa/Kampala">Africa/Kampala (EAT)</option>
                <option value="UTC">UTC</option>
              </Select>
            </Field>
            <Field label="Decimal Precision">
              <Select value={form.decimalPrecision} onChange={(e) => setForm({ ...form, decimalPrecision: e.target.value })}>
                <option value="0">0 decimals (whole TZS)</option>
                <option value="2">2 decimals (0.00)</option>
                <option value="4">4 decimals (0.0000)</option>
              </Select>
            </Field>
          </div>

          {!editing && (
            <div className="rounded-lg border border-slate-200 bg-slate-50 p-4 space-y-3">
              <label className="flex items-center gap-2 text-sm font-medium text-slate-800 cursor-pointer">
                <input
                  type="checkbox"
                  checked={form.createHeadOffice}
                  onChange={(e) => setForm({ ...form, createHeadOffice: e.target.checked })}
                  className="rounded border-slate-300"
                />
                Auto-create Head Office branch, Main Warehouse, and 6 core departments
              </label>
              {form.createHeadOffice && (
                <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                  <Field label="Head Office Name">
                    <Input value={form.headOfficeName} onChange={(e) => setForm({ ...form, headOfficeName: e.target.value })} />
                  </Field>
                  <Field label="Main Warehouse Name">
                    <Input value={form.mainWarehouseName} onChange={(e) => setForm({ ...form, mainWarehouseName: e.target.value })} />
                  </Field>
                </div>
              )}
            </div>
          )}

          <div className="flex items-center justify-end gap-2 pt-3 border-t border-slate-200">
            <Button variant="secondary" onClick={closeModal} disabled={saving}>
              Cancel
            </Button>
            <Button type="submit" disabled={saving}>
              {saving ? 'Saving...' : editing ? 'Save Changes' : 'Register Business'}
            </Button>
          </div>
        </form>
      </Modal>
    </div>
  );
}
