import React, { useEffect, useState } from 'react';
import { Edit3, Lock, Plus } from 'lucide-react';
import { apiRequest, formatSequencePreview } from '../../lib/api.ts';
import { generateUpperSnakeCode } from '../../lib/sku-barcode.ts';
import type {
  AccountingPeriod,
  Business,
  BusinessSettings,
  DocumentSequence,
  FiscalYear,
  TaxCode,
} from '../../types/erp.ts';
import {
  Button,
  ConfirmDialog,
  Field,
  Input,
  Modal,
  SectionHeader,
  Select,
  SkeletonRows,
  StatusText,
} from '../ui/Primitives.tsx';
import { RichTextEditor } from '../ui/RichTextEditor.tsx';

// =============================================================================
// TANZANIA TAX CODES VIEW
// =============================================================================
export function TaxCodesView({
  businessId,
  canCreate,
  onNotify,
}: {
  businessId: string;
  canCreate: boolean;
  onNotify: (type: 'success' | 'error', message: string) => void;
}) {
  const [rows, setRows] = useState<TaxCode[]>([]);
  const [loading, setLoading] = useState(true);
  const [modalOpen, setModalOpen] = useState(false);
  const [saving, setSaving] = useState(false);
  const [autoCode, setAutoCode] = useState(true);
  const [form, setForm] = useState({
    code: '',
    name: '',
    taxType: 'VAT' as TaxCode['taxType'],
    rate: '18',
    isInclusive: false,
    effectiveFrom: new Date().toISOString().slice(0, 10),
    isDefault: false,
    description: '',
  });

  const load = async () => {
    setLoading(true);
    try {
      const res = await apiRequest<{ taxCodes: TaxCode[] }>(`/api/v1/businesses/${businessId}/tax-codes`);
      setRows(res.taxCodes);
    } catch (err) {
      onNotify('error', err instanceof Error ? err.message : 'Unable to load tax codes.');
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    load();
  }, [businessId]);

  const handleSave = async (e: React.FormEvent) => {
    e.preventDefault();
    setSaving(true);
    try {
      const res = await apiRequest<{ taxCode?: TaxCode }>(`/api/v1/businesses/${businessId}/tax-codes`, {
        method: 'POST',
        body: JSON.stringify({ ...form, rate: Number(form.rate) }),
      });
      const savedCode = res?.taxCode?.code || form.code || 'AUTO';
      onNotify('success', `Saved version-controlled tax rule ${savedCode} (${form.rate}%).`);
      setModalOpen(false);
      setAutoCode(true);
      setForm((prev) => ({ ...prev, code: '', name: '', description: '' }));
      await load();
    } catch (err) {
      onNotify('error', err instanceof Error ? err.message : 'Unable to save tax code.');
    } finally {
      setSaving(false);
    }
  };

  return (
    <div className="space-y-6">
      <SectionHeader
        title="Tax Rules & VAT"
        subtitle="Version-controlled Tanzania tax rates (default 18% VAT, Zero-Rated, Exempt, Withholding, and Service Levy). Saving an existing code creates a new version so historical invoices stay exact."
        actions={
          canCreate ? (
            <Button
              onClick={() => {
                setAutoCode(true);
                setForm((prev) => ({ ...prev, code: '', name: '', description: '' }));
                setModalOpen(true);
              }}
            >
              <Plus className="h-4 w-4" />
              Add Tax Rule / Version
            </Button>
          ) : undefined
        }
      />

      {loading ? (
        <SkeletonRows rows={3} cols={5} />
      ) : (
        <div className="overflow-x-auto rounded-lg border border-slate-200 bg-white">
          <table className="w-full text-left text-sm">
            <thead className="bg-slate-50 border-b border-slate-200 text-xs font-semibold text-slate-600">
              <tr>
                <th className="px-4 py-3">Code</th>
                <th className="px-4 py-3">Tax Name</th>
                <th className="px-4 py-3">Type</th>
                <th className="px-4 py-3 text-right">Rate (%)</th>
                <th className="px-4 py-3">Pricing Mode</th>
                <th className="px-4 py-3">Effective From</th>
                <th className="px-4 py-3 text-right">Version</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100">
              {rows.map((t) => (
                <tr key={t.id} className="hover:bg-slate-50/70">
                  <td className="px-4 py-3 font-mono text-xs text-slate-800">
                    {t.code}
                    {t.isDefault && <span className="ml-2 font-sans text-xs text-emerald-700">· Default</span>}
                  </td>
                  <td className="px-4 py-3 font-medium text-slate-900">{t.name}</td>
                  <td className="px-4 py-3 text-xs text-slate-600">{t.taxType.replace('_', ' ')}</td>
                  <td className="px-4 py-3 text-right font-mono tabular-nums text-slate-900">{Number(t.rate).toFixed(2)}%</td>
                  <td className="px-4 py-3 text-xs text-slate-600">{t.isInclusive ? 'Tax Inclusive' : 'Tax Exclusive'}</td>
                  <td className="px-4 py-3 font-mono text-xs text-slate-600 tabular-nums">{t.effectiveFrom}</td>
                  <td className="px-4 py-3 text-right font-mono text-xs text-slate-500 tabular-nums">v{t.version}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}

      <Modal open={modalOpen} title="Add Version-Controlled Tax Rule" onClose={() => setModalOpen(false)}>
        <form onSubmit={handleSave} className="space-y-4">
          <div className="grid grid-cols-1 sm:grid-cols-3 gap-4">
            <Field label="Code" hint={autoCode ? 'Auto from name · reuse to bump version' : 'Custom code · reuse to bump version'}>
              <Input
                value={form.code}
                onChange={(e) => {
                  setAutoCode(false);
                  setForm({ ...form, code: e.target.value.toUpperCase() });
                }}
                placeholder="Auto-generated if blank"
              />
            </Field>
            <div className="sm:col-span-2">
              <Field label="Tax Rule Name" required>
                <Input
                  value={form.name}
                  onChange={(e) => {
                    const nextName = e.target.value;
                    setForm((prev) => ({
                      ...prev,
                      name: nextName,
                      code: autoCode
                        ? nextName.trim()
                          ? generateUpperSnakeCode(nextName, rows.map((r) => r.code), 20)
                          : ''
                        : prev.code,
                    }));
                  }}
                  placeholder="Standard VAT (18%)"
                  required
                />
              </Field>
            </div>
          </div>
          <div className="grid grid-cols-1 sm:grid-cols-3 gap-4">
            <Field label="Tax Type">
              <Select value={form.taxType} onChange={(e) => setForm({ ...form, taxType: e.target.value as TaxCode['taxType'] })}>
                <option value="VAT">VAT</option>
                <option value="WITHHOLDING">Withholding Tax</option>
                <option value="EXCISE">Excise Duty</option>
                <option value="SERVICE_LEVY">Service Levy</option>
                <option value="STATUTORY">Statutory</option>
              </Select>
            </Field>
            <Field label="Rate (%)" required>
              <Input type="number" step="0.01" min="0" max="100" value={form.rate} onChange={(e) => setForm({ ...form, rate: e.target.value })} required />
            </Field>
            <Field label="Effective From" required>
              <Input type="date" value={form.effectiveFrom} onChange={(e) => setForm({ ...form, effectiveFrom: e.target.value })} required />
            </Field>
          </div>
          <Field label="Description">
            <RichTextEditor
              compact
              value={form.description}
              onChange={(html) => setForm({ ...form, description: html })}
              placeholder="Statutory reference, applicable supplies, exemptions, or effective notes..."
            />
          </Field>
          <div className="flex items-center gap-6">
            <label className="flex items-center gap-2 text-sm text-slate-700 cursor-pointer">
              <input type="checkbox" checked={form.isInclusive} onChange={(e) => setForm({ ...form, isInclusive: e.target.checked })} />
              Tax-inclusive pricing
            </label>
            <label className="flex items-center gap-2 text-sm text-slate-700 cursor-pointer">
              <input type="checkbox" checked={form.isDefault} onChange={(e) => setForm({ ...form, isDefault: e.target.checked })} />
              Set as business default
            </label>
          </div>
          <div className="flex justify-end gap-2 pt-3 border-t border-slate-200">
            <Button variant="secondary" onClick={() => setModalOpen(false)}>Cancel</Button>
            <Button type="submit" disabled={saving}>{saving ? 'Saving...' : 'Save Tax Rule'}</Button>
          </div>
        </form>
      </Modal>
    </div>
  );
}

// =============================================================================
// FISCAL YEARS & ACCOUNTING PERIODS VIEW
// =============================================================================
export function FiscalYearsView({
  businessId,
  canCreate,
  canManage,
  onNotify,
}: {
  businessId: string;
  canCreate: boolean;
  canManage: boolean;
  onNotify: (type: 'success' | 'error', message: string) => void;
}) {
  const [years, setYears] = useState<FiscalYear[]>([]);
  const [loading, setLoading] = useState(true);
  const [createOpen, setCreateOpen] = useState(false);
  const [pendingChange, setPendingChange] = useState<{ period: AccountingPeriod; status: 'OPEN' | 'CLOSED' | 'LOCKED' } | null>(null);
  const [saving, setSaving] = useState(false);
  const [form, setForm] = useState({ name: 'FY 2027', startDate: '2027-01-01', endDate: '2027-12-31', isCurrent: false });

  const load = async () => {
    setLoading(true);
    try {
      const res = await apiRequest<{ fiscalYears: FiscalYear[] }>(`/api/v1/businesses/${businessId}/fiscal-years`);
      setYears(res.fiscalYears);
    } catch (err) {
      onNotify('error', err instanceof Error ? err.message : 'Unable to load fiscal years.');
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    load();
  }, [businessId]);

  const handleCreate = async (e: React.FormEvent) => {
    e.preventDefault();
    setSaving(true);
    try {
      await apiRequest(`/api/v1/businesses/${businessId}/fiscal-years`, {
        method: 'POST',
        body: JSON.stringify(form),
      });
      onNotify('success', `Created ${form.name} with 12 monthly accounting periods.`);
      setCreateOpen(false);
      await load();
    } catch (err) {
      onNotify('error', err instanceof Error ? err.message : 'Unable to create fiscal year.');
    } finally {
      setSaving(false);
    }
  };

  const confirmPeriodStatus = async () => {
    if (!pendingChange) return;
    setSaving(true);
    try {
      await apiRequest(`/api/v1/businesses/${businessId}/periods/${pendingChange.period.id}`, {
        method: 'PATCH',
        body: JSON.stringify({ status: pendingChange.status }),
      });
      onNotify('success', `Updated ${pendingChange.period.name} to ${pendingChange.status}.`);
      setPendingChange(null);
      await load();
    } catch (err) {
      onNotify('error', err instanceof Error ? err.message : 'Unable to update period.');
    } finally {
      setSaving(false);
    }
  };

  return (
    <div className="space-y-6">
      <SectionHeader
        title="Fiscal Years & Accounting Periods"
        subtitle="Control open, closed, and permanently locked periods to enforce financial integrity and prevent back-dated postings."
        actions={
          canCreate ? (
            <Button onClick={() => setCreateOpen(true)}>
              <Plus className="h-4 w-4" />
              New Fiscal Year
            </Button>
          ) : undefined
        }
      />

      {loading ? (
        <SkeletonRows rows={6} cols={4} />
      ) : (
        <div className="space-y-6">
          {years.map((fy) => (
            <div key={fy.id} className="overflow-hidden rounded-lg border border-slate-200 bg-white">
              <div className="flex items-center justify-between px-5 py-3.5 bg-slate-50 border-b border-slate-200">
                <div>
                  <h2 className="text-sm font-semibold text-slate-900">
                    {fy.name}
                    {fy.isCurrent && <span className="ml-2 text-xs font-normal text-emerald-700">· Current Fiscal Year</span>}
                  </h2>
                  <p className="font-mono text-xs text-slate-500 tabular-nums mt-0.5">
                    {fy.startDate} → {fy.endDate}
                  </p>
                </div>
                <StatusText status={fy.status} />
              </div>

              <div className="overflow-x-auto">
                <table className="w-full text-left text-sm">
                  <thead className="border-b border-slate-100 text-xs font-semibold text-slate-500">
                    <tr>
                      <th className="px-5 py-2.5">Period</th>
                      <th className="px-5 py-2.5">Start Date</th>
                      <th className="px-5 py-2.5">End Date</th>
                      <th className="px-5 py-2.5">Status</th>
                      <th className="px-5 py-2.5 text-right">Controls</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-100">
                    {fy.periods.map((p) => (
                      <tr key={p.id} className="hover:bg-slate-50/70">
                        <td className="px-5 py-2.5 font-medium text-slate-900">{p.periodNumber}. {p.name}</td>
                        <td className="px-5 py-2.5 font-mono text-xs text-slate-600 tabular-nums">{p.startDate}</td>
                        <td className="px-5 py-2.5 font-mono text-xs text-slate-600 tabular-nums">{p.endDate}</td>
                        <td className="px-5 py-2.5"><StatusText status={p.status} /></td>
                        <td className="px-5 py-2.5 text-right">
                          {canManage && (
                            <div className="inline-flex items-center gap-1.5">
                              {p.status === 'OPEN' && (
                                <Button size="sm" variant="secondary" onClick={() => setPendingChange({ period: p, status: 'CLOSED' })}>
                                  Close
                                </Button>
                              )}
                              {p.status === 'CLOSED' && (
                                <>
                                  <Button size="sm" variant="ghost" onClick={() => setPendingChange({ period: p, status: 'OPEN' })}>
                                    Reopen
                                  </Button>
                                  <Button size="sm" variant="secondary" onClick={() => setPendingChange({ period: p, status: 'LOCKED' })}>
                                    <Lock className="h-3.5 w-3.5" />
                                    Lock
                                  </Button>
                                </>
                              )}
                              {p.status === 'LOCKED' && <span className="text-xs text-slate-400">Locked</span>}
                            </div>
                          )}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </div>
          ))}
        </div>
      )}

      <Modal open={createOpen} title="Create Fiscal Year" onClose={() => setCreateOpen(false)}>
        <form onSubmit={handleCreate} className="space-y-4">
          <Field label="Fiscal Year Name" required>
            <Input value={form.name} onChange={(e) => setForm({ ...form, name: e.target.value })} placeholder="FY 2027" required />
          </Field>
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
            <Field label="Start Date" required>
              <Input type="date" value={form.startDate} onChange={(e) => setForm({ ...form, startDate: e.target.value })} required />
            </Field>
            <Field label="End Date" required>
              <Input type="date" value={form.endDate} onChange={(e) => setForm({ ...form, endDate: e.target.value })} required />
            </Field>
          </div>
          <label className="flex items-center gap-2 text-sm text-slate-700 cursor-pointer">
            <input type="checkbox" checked={form.isCurrent} onChange={(e) => setForm({ ...form, isCurrent: e.target.checked })} />
            Mark as current fiscal year
          </label>
          <div className="flex justify-end gap-2 pt-3 border-t border-slate-200">
            <Button variant="secondary" onClick={() => setCreateOpen(false)}>Cancel</Button>
            <Button type="submit" disabled={saving}>{saving ? 'Creating...' : 'Create Fiscal Year'}</Button>
          </div>
        </form>
      </Modal>

      <ConfirmDialog
        open={Boolean(pendingChange)}
        title={`Change period to ${pendingChange?.status}?`}
        message={`Set "${pendingChange?.period.name}" to ${pendingChange?.status}. Locked periods prevent all back-dated journal and stock postings and require a Super Administrator to reopen.`}
        confirmLabel={`Set ${pendingChange?.status}`}
        danger={pendingChange?.status === 'LOCKED'}
        loading={saving}
        onConfirm={confirmPeriodStatus}
        onCancel={() => setPendingChange(null)}
      />
    </div>
  );
}

// =============================================================================
// DOCUMENT SEQUENCES VIEW
// =============================================================================
export function SequencesView({
  businessId,
  canEdit,
  onNotify,
}: {
  businessId: string;
  canEdit: boolean;
  onNotify: (type: 'success' | 'error', message: string) => void;
}) {
  const [rows, setRows] = useState<DocumentSequence[]>([]);
  const [loading, setLoading] = useState(true);
  const [editing, setEditing] = useState<DocumentSequence | null>(null);
  const [saving, setSaving] = useState(false);

  const load = async () => {
    setLoading(true);
    try {
      const res = await apiRequest<{ sequences: DocumentSequence[] }>(`/api/v1/businesses/${businessId}/sequences`);
      setRows(res.sequences);
    } catch (err) {
      onNotify('error', err instanceof Error ? err.message : 'Unable to load numbering sequences.');
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    load();
  }, [businessId]);

  const handleSave = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!editing) return;
    setSaving(true);
    try {
      await apiRequest(`/api/v1/businesses/${businessId}/sequences/${editing.id}`, {
        method: 'PATCH',
        body: JSON.stringify({
          prefix: editing.prefix,
          suffix: editing.suffix,
          padding: Number(editing.padding),
          nextNumber: Number(editing.nextNumber),
          includeYear: editing.includeYear,
          resetFrequency: editing.resetFrequency,
        }),
      });
      onNotify('success', `Updated numbering scheme for ${editing.label}.`);
      setEditing(null);
      await load();
    } catch (err) {
      onNotify('error', err instanceof Error ? err.message : 'Unable to update sequence.');
    } finally {
      setSaving(false);
    }
  };

  return (
    <div className="space-y-6">
      <SectionHeader
        title="Document Numbering"
        subtitle="Configure gap-safe numbering schemes for customers (CUS-), suppliers (SUP-), dual contacts (PRT-), branches, warehouses, departments, and all transaction documents."
      />

      {loading ? (
        <SkeletonRows rows={6} cols={4} />
      ) : (
        <div className="overflow-x-auto rounded-lg border border-slate-200 bg-white">
          <table className="w-full text-left text-sm">
            <thead className="bg-slate-50 border-b border-slate-200 text-xs font-semibold text-slate-600">
              <tr>
                <th className="px-4 py-3">Document Type</th>
                <th className="px-4 py-3">Next Preview</th>
                <th className="px-4 py-3">Reset Rule</th>
                <th className="px-4 py-3 text-right">Next #</th>
                <th className="px-4 py-3 text-right">Actions</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100">
              {rows.map((s) => (
                <tr key={s.id} className="hover:bg-slate-50/70">
                  <td className="px-4 py-3">
                    <p className="font-medium text-slate-900">{s.label}</p>
                    <p className="font-mono text-xs text-slate-400">{s.documentType}</p>
                  </td>
                  <td className="px-4 py-3 font-mono text-xs font-semibold text-[#112240] tabular-nums">
                    {formatSequencePreview(s)}
                  </td>
                  <td className="px-4 py-3 text-xs text-slate-600 capitalize">{s.resetFrequency.toLowerCase()}</td>
                  <td className="px-4 py-3 text-right font-mono text-xs text-slate-700 tabular-nums">{s.nextNumber}</td>
                  <td className="px-4 py-3 text-right">
                    {canEdit && (
                      <Button size="sm" variant="ghost" onClick={() => setEditing({ ...s })}>
                        <Edit3 className="h-3.5 w-3.5" />
                        Configure
                      </Button>
                    )}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}

      <Modal open={Boolean(editing)} title={`Configure — ${editing?.label ?? ''}`} onClose={() => setEditing(null)}>
        {editing && (
          <form onSubmit={handleSave} className="space-y-4">
            <div className="rounded-lg bg-slate-50 border border-slate-200 px-4 py-3 flex items-center justify-between">
              <span className="text-xs text-slate-500">Live Preview</span>
              <span className="font-mono text-sm font-semibold text-[#112240] tabular-nums">
                {formatSequencePreview(editing)}
              </span>
            </div>
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
              <Field label="Prefix" required>
                <Input value={editing.prefix} onChange={(e) => setEditing({ ...editing, prefix: e.target.value })} required />
              </Field>
              <Field label="Suffix">
                <Input value={editing.suffix} onChange={(e) => setEditing({ ...editing, suffix: e.target.value })} />
              </Field>
            </div>
            <div className="grid grid-cols-1 sm:grid-cols-3 gap-4">
              <Field label="Padding Digits">
                <Input type="number" min={3} max={10} value={editing.padding} onChange={(e) => setEditing({ ...editing, padding: Number(e.target.value) })} />
              </Field>
              <Field label="Next Number">
                <Input type="number" min={1} value={editing.nextNumber} onChange={(e) => setEditing({ ...editing, nextNumber: Number(e.target.value) })} />
              </Field>
              <Field label="Reset Cycle">
                <Select value={editing.resetFrequency} onChange={(e) => setEditing({ ...editing, resetFrequency: e.target.value as DocumentSequence['resetFrequency'] })}>
                  <option value="YEARLY">Yearly</option>
                  <option value="MONTHLY">Monthly</option>
                  <option value="NEVER">Never</option>
                </Select>
              </Field>
            </div>
            <label className="flex items-center gap-2 text-sm text-slate-700 cursor-pointer">
              <input type="checkbox" checked={editing.includeYear} onChange={(e) => setEditing({ ...editing, includeYear: e.target.checked })} />
              Include current year segment
            </label>
            <div className="flex justify-end gap-2 pt-3 border-t border-slate-200">
              <Button variant="secondary" onClick={() => setEditing(null)}>Cancel</Button>
              <Button type="submit" disabled={saving}>{saving ? 'Saving...' : 'Save Scheme'}</Button>
            </div>
          </form>
        )}
      </Modal>
    </div>
  );
}

// =============================================================================
// SYSTEM & OPERATIONAL SETTINGS VIEW
// =============================================================================
export function SettingsView({
  businessId,
  canManage,
  onNotify,
}: {
  businessId: string;
  canManage: boolean;
  onNotify: (type: 'success' | 'error', message: string) => void;
}) {
  const [settings, setSettings] = useState<BusinessSettings | null>(null);
  const [business, setBusiness] = useState<Business | null>(null);
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);

  useEffect(() => {
    setLoading(true);
    apiRequest<{ settings: BusinessSettings; business: Business }>(`/api/v1/businesses/${businessId}/settings`)
      .then((res) => {
        setSettings(res.settings);
        setBusiness(res.business);
      })
      .catch((err) => onNotify('error', err instanceof Error ? err.message : 'Unable to load settings.'))
      .finally(() => setLoading(false));
  }, [businessId]);

  const handleSave = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!settings) return;
    setSaving(true);
    try {
      const res = await apiRequest<{ settings: BusinessSettings }>(`/api/v1/businesses/${businessId}/settings`, {
        method: 'PATCH',
        body: JSON.stringify({
          dateFormat: settings.dateFormat,
          language: settings.language,
          sessionTimeoutMinutes: Number(settings.sessionTimeoutMinutes),
          allowNegativeStock: settings.allowNegativeStock,
          requireApprovalForAdjustments: settings.requireApprovalForAdjustments,
          requireThreeWayMatching: settings.requireThreeWayMatching,
          enforceMakerChecker: settings.enforceMakerChecker,
          enableInvoiceQrCodes: settings.enableInvoiceQrCodes,
          barcodeFormat: settings.barcodeFormat,
          backupSchedule: settings.backupSchedule,
          invoiceTermsText: settings.invoiceTermsText,
          receiptFooterText: settings.receiptFooterText,
        }),
      });
      setSettings(res.settings);
      onNotify('success', 'System and operational controls saved.');
    } catch (err) {
      onNotify('error', err instanceof Error ? err.message : 'Unable to save settings.');
    } finally {
      setSaving(false);
    }
  };

  if (loading || !settings) {
    return (
      <div className="space-y-6">
        <SectionHeader title="System Settings" />
        <SkeletonRows rows={5} cols={2} />
      </div>
    );
  }

  return (
    <form onSubmit={handleSave} className="space-y-6 max-w-4xl">
      <SectionHeader
        title="System Settings"
        subtitle={`Operational controls, internal audit policies, and document defaults for ${business?.tradingName ?? 'active business'}.`}
        actions={
          canManage ? (
            <Button type="submit" disabled={saving}>
              {saving ? 'Saving...' : 'Save Settings'}
            </Button>
          ) : undefined
        }
      />

      <div className="rounded-lg border border-slate-200 bg-white p-6 space-y-5">
        <h2 className="text-sm font-semibold text-slate-900">Localization & Session Policy</h2>
        <div className="grid grid-cols-1 sm:grid-cols-4 gap-4">
          <Field label="Date Format">
            <Select disabled={!canManage} value={settings.dateFormat} onChange={(e) => setSettings({ ...settings, dateFormat: e.target.value as BusinessSettings['dateFormat'] })}>
              <option value="DD/MM/YYYY">DD/MM/YYYY</option>
              <option value="YYYY-MM-DD">YYYY-MM-DD</option>
              <option value="MM/DD/YYYY">MM/DD/YYYY</option>
            </Select>
          </Field>
          <Field label="Language">
            <Select disabled={!canManage} value={settings.language} onChange={(e) => setSettings({ ...settings, language: e.target.value as BusinessSettings['language'] })}>
              <option value="en">English</option>
              <option value="sw">Kiswahili</option>
            </Select>
          </Field>
          <Field label="Session Timeout (min)">
            <Input disabled={!canManage} type="number" min={5} max={480} value={settings.sessionTimeoutMinutes} onChange={(e) => setSettings({ ...settings, sessionTimeoutMinutes: Number(e.target.value) })} />
          </Field>
          <Field label="Barcode Standard">
            <Select disabled={!canManage} value={settings.barcodeFormat} onChange={(e) => setSettings({ ...settings, barcodeFormat: e.target.value as BusinessSettings['barcodeFormat'] })}>
              <option value="CODE128">CODE 128</option>
              <option value="EAN13">EAN-13</option>
              <option value="QR">QR Code</option>
            </Select>
          </Field>
        </div>
      </div>

      <div className="rounded-lg border border-slate-200 bg-white p-6 space-y-4">
        <h2 className="text-sm font-semibold text-slate-900">Internal Financial & Inventory Controls</h2>
        <div className="grid grid-cols-1 sm:grid-cols-2 gap-4 text-sm">
          <label className="flex items-start gap-2.5 cursor-pointer">
            <input type="checkbox" disabled={!canManage} checked={settings.allowNegativeStock} onChange={(e) => setSettings({ ...settings, allowNegativeStock: e.target.checked })} className="mt-1" />
            <span>
              <span className="font-medium text-slate-900 block">Allow Negative Stock</span>
              <span className="text-xs text-slate-500">Recommended OFF to protect FIFO valuation accuracy.</span>
            </span>
          </label>
          <label className="flex items-start gap-2.5 cursor-pointer">
            <input type="checkbox" disabled={!canManage} checked={settings.requireApprovalForAdjustments} onChange={(e) => setSettings({ ...settings, requireApprovalForAdjustments: e.target.checked })} className="mt-1" />
            <span>
              <span className="font-medium text-slate-900 block">Approve Stock Adjustments</span>
              <span className="text-xs text-slate-500">Require manager sign-off on manual stock write-offs/gains.</span>
            </span>
          </label>
          <label className="flex items-start gap-2.5 cursor-pointer">
            <input type="checkbox" disabled={!canManage} checked={settings.requireThreeWayMatching} onChange={(e) => setSettings({ ...settings, requireThreeWayMatching: e.target.checked })} className="mt-1" />
            <span>
              <span className="font-medium text-slate-900 block">Enforce Three-Way Matching</span>
              <span className="text-xs text-slate-500">Match PO, GRN, and Supplier Invoice before AP posting.</span>
            </span>
          </label>
          <label className="flex items-start gap-2.5 cursor-pointer">
            <input type="checkbox" disabled={!canManage} checked={settings.enforceMakerChecker} onChange={(e) => setSettings({ ...settings, enforceMakerChecker: e.target.checked })} className="mt-1" />
            <span>
              <span className="font-medium text-slate-900 block">Enforce Maker-Checker</span>
              <span className="text-xs text-slate-500">Prevent creators from approving their own financial documents.</span>
            </span>
          </label>
          <label className="flex items-start gap-2.5 cursor-pointer">
            <input type="checkbox" disabled={!canManage} checked={settings.enableInvoiceQrCodes} onChange={(e) => setSettings({ ...settings, enableInvoiceQrCodes: e.target.checked })} className="mt-1" />
            <span>
              <span className="font-medium text-slate-900 block">Enable Invoice QR Codes</span>
              <span className="text-xs text-slate-500">Include verification QR payload on issued invoices and receipts.</span>
            </span>
          </label>
          <Field label="Backup Policy Target">
            <Select disabled={!canManage} value={settings.backupSchedule} onChange={(e) => setSettings({ ...settings, backupSchedule: e.target.value as BusinessSettings['backupSchedule'] })}>
              <option value="HOURLY">Hourly</option>
              <option value="DAILY">Daily</option>
              <option value="WEEKLY">Weekly</option>
            </Select>
          </Field>
        </div>
      </div>

      <div className="rounded-lg border border-slate-200 bg-white p-6 space-y-4">
        <h2 className="text-sm font-semibold text-slate-900">Document Footer Defaults</h2>
        <Field label="Sales Invoice Payment Terms">
          <RichTextEditor
            disabled={!canManage}
            value={settings.invoiceTermsText ?? ''}
            onChange={(html) => setSettings({ ...settings, invoiceTermsText: html })}
            placeholder="Payment instructions, bank details, late-payment terms, or warranty clauses..."
          />
        </Field>
        <Field label="POS Receipt Footer">
          <RichTextEditor
            compact
            disabled={!canManage}
            value={settings.receiptFooterText ?? ''}
            onChange={(html) => setSettings({ ...settings, receiptFooterText: html })}
            placeholder="Thank you message, return policy, or contact details..."
          />
        </Field>
      </div>
    </form>
  );
}
