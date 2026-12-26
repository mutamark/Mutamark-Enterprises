import React, { useEffect, useState } from 'react';
import { Archive, Download, Edit3, Plus, RefreshCw, Search } from 'lucide-react';
import { apiRequest, exportToCsv, formatMoney } from '../../lib/api.ts';
import { CONTACT_SEQUENCE_MAP } from '../../lib/sku-barcode.ts';
import {
  Button,
  ConfirmDialog,
  EmptyState,
  Field,
  Input,
  Modal,
  SectionHeader,
  Select,
  SkeletonRows,
  StatusText,
} from '../ui/Primitives.tsx';
import { RichTextEditor } from '../ui/RichTextEditor.tsx';

interface ContactRow {
  id: string;
  code: string;
  contactType: 'CUSTOMER' | 'SUPPLIER' | 'BOTH';
  name: string;
  companyName: string | null;
  customerGroupId: string | null;
  customerGroupName: string | null;
  tinNumber: string | null;
  vrnNumber: string | null;
  email: string | null;
  phone: string | null;
  mobile: string | null;
  address: string | null;
  city: string | null;
  country: string | null;
  paymentTermsDays: number;
  creditLimit: string;
  openingBalance: string;
  loyaltyPoints: number;
  notes: string | null;
  isActive: boolean;
}

interface LookupItem {
  id: string;
  code: string;
  name: string;
}

export function ContactsView({
  businessId,
  currency,
  canCreate,
  canEdit,
  canDelete,
  onNotify,
}: {
  businessId: string;
  currency: string;
  canCreate: boolean;
  canEdit: boolean;
  canDelete: boolean;
  onNotify: (type: 'success' | 'error', message: string) => void;
}) {
  const [rows, setRows] = useState<ContactRow[]>([]);
  const [customerGroups, setCustomerGroups] = useState<LookupItem[]>([]);
  const [tab, setTab] = useState<'ALL' | 'CUSTOMER' | 'SUPPLIER'>('ALL');
  const [search, setSearch] = useState('');
  const [loading, setLoading] = useState(true);
  const [modalOpen, setModalOpen] = useState(false);
  const [editing, setEditing] = useState<ContactRow | null>(null);
  const [deleting, setDeleting] = useState<ContactRow | null>(null);
  const [saving, setSaving] = useState(false);
  const [autoCode, setAutoCode] = useState(true);
  const [previewCode, setPreviewCode] = useState('');

  const [form, setForm] = useState({
    code: '',
    contactType: 'CUSTOMER' as ContactRow['contactType'],
    name: '',
    companyName: '',
    customerGroupId: '',
    tinNumber: '',
    vrnNumber: '',
    email: '',
    phone: '',
    mobile: '',
    address: '',
    city: 'Dar es Salaam',
    country: 'Tanzania',
    paymentTermsDays: '30',
    creditLimit: '0',
    openingBalance: '0',
    notes: '',
    isActive: true,
  });

  const load = async () => {
    setLoading(true);
    try {
      const [cRes, lRes] = await Promise.all([
        apiRequest<{ contacts: ContactRow[] }>(`/api/v1/businesses/${businessId}/contacts?type=${tab}`),
        apiRequest<{ customerGroups: LookupItem[] }>(`/api/v1/businesses/${businessId}/master-lookups`),
      ]);
      setRows(cRes.contacts);
      setCustomerGroups(lRes.customerGroups);
    } catch (err) {
      onNotify('error', err instanceof Error ? err.message : 'Unable to load contacts.');
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    load();
  }, [businessId, tab]);

  const fetchCodePreview = async (contactType: ContactRow['contactType']) => {
    const seqDef = CONTACT_SEQUENCE_MAP[contactType];
    try {
      const res = await apiRequest<{ code: string }>(
        `/api/v1/businesses/${businessId}/sequences/preview?type=${seqDef.documentType}`,
      );
      setPreviewCode(res.code);
      return res.code;
    } catch {
      return '';
    }
  };

  useEffect(() => {
    if (!modalOpen || editing) return;
    let active = true;
    fetchCodePreview(form.contactType).then((code) => {
      if (active && code && autoCode) {
        setForm((prev) => ({ ...prev, code }));
      }
    });
    return () => {
      active = false;
    };
  }, [modalOpen, editing, form.contactType, businessId]);

  const openCreate = () => {
    setEditing(null);
    setAutoCode(true);
    setPreviewCode('');
    setForm({
      code: '',
      contactType: tab === 'SUPPLIER' ? 'SUPPLIER' : 'CUSTOMER',
      name: '',
      companyName: '',
      customerGroupId: customerGroups[0]?.id ?? '',
      tinNumber: '',
      vrnNumber: '',
      email: '',
      phone: '',
      mobile: '',
      address: '',
      city: 'Dar es Salaam',
      country: 'Tanzania',
      paymentTermsDays: '30',
      creditLimit: '0',
      openingBalance: '0',
      notes: '',
      isActive: true,
    });
    setModalOpen(true);
  };

  const openEdit = (c: ContactRow) => {
    setEditing(c);
    setAutoCode(false);
    setPreviewCode('');
    setForm({
      code: c.code,
      contactType: c.contactType,
      name: c.name,
      companyName: c.companyName ?? '',
      customerGroupId: c.customerGroupId ?? '',
      tinNumber: c.tinNumber ?? '',
      vrnNumber: c.vrnNumber ?? '',
      email: c.email ?? '',
      phone: c.phone ?? '',
      mobile: c.mobile ?? '',
      address: c.address ?? '',
      city: c.city ?? 'Dar es Salaam',
      country: c.country ?? 'Tanzania',
      paymentTermsDays: String(c.paymentTermsDays),
      creditLimit: String(Number(c.creditLimit)),
      openingBalance: String(Number(c.openingBalance)),
      notes: c.notes ?? '',
      isActive: c.isActive,
    });
    setModalOpen(true);
  };

  const handleSave = async (e: React.FormEvent) => {
    e.preventDefault();
    setSaving(true);
    try {
      const payload = {
        ...form,
        paymentTermsDays: Number(form.paymentTermsDays),
        creditLimit: Number(form.creditLimit),
        openingBalance: Number(form.openingBalance),
      };
      if (editing) {
        const { code: _code, ...rest } = payload;
        void _code;
        await apiRequest(`/api/v1/businesses/${businessId}/contacts/${editing.id}`, {
          method: 'PATCH',
          body: JSON.stringify(rest),
        });
        onNotify('success', `Updated ${form.name}.`);
      } else {
        const res = await apiRequest<{ contact: ContactRow }>(`/api/v1/businesses/${businessId}/contacts`, {
          method: 'POST',
          body: JSON.stringify({
            ...payload,
            code: autoCode ? '' : form.code.trim(),
          }),
        });
        onNotify(
          'success',
          `Added ${res.contact.contactType === 'BOTH' ? 'contact' : res.contact.contactType.toLowerCase()} ${res.contact.name} (${res.contact.code}).`,
        );
      }
      setModalOpen(false);
      await load();
    } catch (err) {
      onNotify('error', err instanceof Error ? err.message : 'Unable to save contact.');
    } finally {
      setSaving(false);
    }
  };

  const handleDelete = async () => {
    if (!deleting) return;
    setSaving(true);
    try {
      await apiRequest(`/api/v1/businesses/${businessId}/contacts/${deleting.id}`, { method: 'DELETE' });
      onNotify('success', `Archived ${deleting.name}.`);
      setDeleting(null);
      await load();
    } catch (err) {
      onNotify('error', err instanceof Error ? err.message : 'Unable to archive contact.');
    } finally {
      setSaving(false);
    }
  };

  const filtered = rows.filter((c) =>
    `${c.code} ${c.name} ${c.companyName ?? ''} ${c.tinNumber ?? ''} ${c.phone ?? ''}`
      .toLowerCase()
      .includes(search.toLowerCase()),
  );

  return (
    <div className="space-y-6">
      <SectionHeader
        title="Customers & Suppliers"
        subtitle="Centralized registry of business contacts, Tanzania tax identifiers (TIN/VRN), payment terms, credit limits, and customer groups."
        actions={
          <>
            <Button
              variant="secondary"
              onClick={() =>
                exportToCsv(
                  'mutamark-contacts.csv',
                  ['Code', 'Type', 'Name', 'Company', 'TIN', 'VRN', 'Phone', 'Email', 'Terms Days', 'Credit Limit', 'Opening Balance'],
                  filtered.map((c) => [c.code, c.contactType, c.name, c.companyName, c.tinNumber, c.vrnNumber, c.phone, c.email, c.paymentTermsDays, c.creditLimit, c.openingBalance]),
                )
              }
            >
              <Download className="h-4 w-4" />
              Export CSV
            </Button>
            {canCreate && (
              <Button onClick={openCreate}>
                <Plus className="h-4 w-4" />
                Add Contact
              </Button>
            )}
          </>
        }
      />

      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="inline-flex items-center gap-1 p-1 rounded-lg bg-slate-100">
          {(['ALL', 'CUSTOMER', 'SUPPLIER'] as const).map((t) => (
            <button
              key={t}
              type="button"
              onClick={() => setTab(t)}
              className={`px-3 py-1.5 text-xs font-medium rounded-md cursor-pointer transition-colors ${
                tab === t ? 'bg-white text-slate-900 shadow-sm' : 'text-slate-600 hover:text-slate-900'
              }`}
            >
              {t === 'ALL' ? 'All Contacts' : t === 'CUSTOMER' ? 'Customers' : 'Suppliers'}
            </button>
          ))}
        </div>

        <div className="relative w-full sm:w-72">
          <Search className="h-4 w-4 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2" />
          <Input className="pl-9" value={search} onChange={(e) => setSearch(e.target.value)} placeholder="Search name, code, TIN, phone..." />
        </div>
      </div>

      {loading ? (
        <SkeletonRows rows={5} cols={6} />
      ) : filtered.length === 0 ? (
        <EmptyState
          title="No customers or suppliers yet"
          description="Register customers and suppliers with TIN/VRN details, credit limits, and payment terms to prepare for Procurement and Sales."
          action={canCreate ? <Button onClick={openCreate}>Add First Contact</Button> : undefined}
        />
      ) : (
        <div className="overflow-x-auto rounded-lg border border-slate-200 bg-white">
          <table className="w-full text-left text-sm">
            <thead className="bg-slate-50 border-b border-slate-200 text-xs font-semibold text-slate-600">
              <tr>
                <th className="px-4 py-3">Code</th>
                <th className="px-4 py-3">Contact</th>
                <th className="px-4 py-3">Type</th>
                <th className="px-4 py-3">TIN / VRN</th>
                <th className="px-4 py-3">Terms</th>
                <th className="px-4 py-3 text-right">Credit Limit</th>
                <th className="px-4 py-3">Status</th>
                <th className="px-4 py-3 text-right">Actions</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100">
              {filtered.map((c) => (
                <tr key={c.id} className="hover:bg-slate-50/70">
                  <td className="px-4 py-3 font-mono text-xs text-slate-700">{c.code}</td>
                  <td className="px-4 py-3">
                    <p className="font-medium text-slate-900">{c.name}</p>
                    <p className="text-xs text-slate-500">
                      {[c.companyName, c.phone || c.email, c.city].filter(Boolean).join(' · ') || '—'}
                    </p>
                  </td>
                  <td className="px-4 py-3 text-xs text-slate-700">
                    {c.contactType === 'BOTH' ? 'Customer & Supplier' : c.contactType === 'CUSTOMER' ? 'Customer' : 'Supplier'}
                    {c.customerGroupName && <span className="text-slate-400"> · {c.customerGroupName}</span>}
                  </td>
                  <td className="px-4 py-3 font-mono text-xs text-slate-600 tabular-nums">
                    <div>{c.tinNumber || '—'}</div>
                    {c.vrnNumber && <div className="text-slate-400">{c.vrnNumber}</div>}
                  </td>
                  <td className="px-4 py-3 font-mono text-xs text-slate-600 tabular-nums">{c.paymentTermsDays} days</td>
                  <td className="px-4 py-3 text-right font-mono text-xs text-slate-900 tabular-nums">
                    {formatMoney(c.creditLimit, currency, 0)}
                  </td>
                  <td className="px-4 py-3"><StatusText status={c.isActive ? 'ACTIVE' : 'SUSPENDED'} /></td>
                  <td className="px-4 py-3 text-right">
                    <div className="inline-flex items-center gap-1">
                      {canEdit && (
                        <Button size="sm" variant="ghost" onClick={() => openEdit(c)}>
                          <Edit3 className="h-3.5 w-3.5" />
                          Edit
                        </Button>
                      )}
                      {canDelete && (
                        <Button size="sm" variant="ghost" onClick={() => setDeleting(c)} className="text-red-600 hover:bg-red-50">
                          <Archive className="h-3.5 w-3.5" />
                        </Button>
                      )}
                    </div>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}

      <Modal open={modalOpen} title={editing ? `Edit ${editing.name}` : 'Add Customer / Supplier'} onClose={() => setModalOpen(false)} maxWidth="max-w-2xl">
        <form onSubmit={handleSave} className="space-y-4">
          <div className="grid grid-cols-1 sm:grid-cols-3 gap-4">
            <Field
              label="Contact Code"
              hint={editing ? 'Immutable identifier' : autoCode ? 'Auto from series' : 'Custom code'}
            >
              <div className="flex gap-1.5">
                <Input
                  value={form.code}
                  disabled={Boolean(editing)}
                  onChange={(e) => {
                    setAutoCode(false);
                    setForm({ ...form, code: e.target.value.toUpperCase() });
                  }}
                  placeholder={previewCode || 'Auto-generated'}
                />
                {!editing && (
                  <Button
                    type="button"
                    size="sm"
                    variant="secondary"
                    title="Reset to next series code"
                    onClick={async () => {
                      setAutoCode(true);
                      const next = await fetchCodePreview(form.contactType);
                      if (next) setForm((prev) => ({ ...prev, code: next }));
                    }}
                  >
                    <RefreshCw className="h-3.5 w-3.5" />
                    Auto
                  </Button>
                )}
              </div>
            </Field>
            <Field label="Contact Type" required>
              <Select
                value={form.contactType}
                onChange={(e) => {
                  const nextType = e.target.value as ContactRow['contactType'];
                  setForm({ ...form, contactType: nextType });
                }}
              >
                <option value="CUSTOMER">Customer</option>
                <option value="SUPPLIER">Supplier</option>
                <option value="BOTH">Both (Customer & Supplier)</option>
              </Select>
            </Field>
            <Field label="Customer Group">
              <Select value={form.customerGroupId} onChange={(e) => setForm({ ...form, customerGroupId: e.target.value })}>
                <option value="">None</option>
                {customerGroups.map((g) => <option key={g.id} value={g.id}>{g.name}</option>)}
              </Select>
            </Field>
          </div>
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
            <Field label="Contact Name" required>
              <Input value={form.name} onChange={(e) => setForm({ ...form, name: e.target.value })} placeholder="Kilimanjaro Trading Co." required />
            </Field>
            <Field label="Company / Legal Name">
              <Input value={form.companyName} onChange={(e) => setForm({ ...form, companyName: e.target.value })} />
            </Field>
          </div>
          <div className="grid grid-cols-1 sm:grid-cols-3 gap-4">
            <Field label="TIN Number"><Input value={form.tinNumber} onChange={(e) => setForm({ ...form, tinNumber: e.target.value })} /></Field>
            <Field label="VRN (VAT Reg.)"><Input value={form.vrnNumber} onChange={(e) => setForm({ ...form, vrnNumber: e.target.value })} /></Field>
            <Field label="City"><Input value={form.city} onChange={(e) => setForm({ ...form, city: e.target.value })} /></Field>
          </div>
          <div className="grid grid-cols-1 sm:grid-cols-3 gap-4">
            <Field label="Phone"><Input value={form.phone} onChange={(e) => setForm({ ...form, phone: e.target.value })} placeholder="+255..." /></Field>
            <Field label="Email"><Input type="email" value={form.email} onChange={(e) => setForm({ ...form, email: e.target.value })} /></Field>
            <Field label="Payment Terms (days)"><Input type="number" min={0} max={365} value={form.paymentTermsDays} onChange={(e) => setForm({ ...form, paymentTermsDays: e.target.value })} /></Field>
          </div>
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
            <Field label={`Credit Limit (${currency})`}>
              <Input type="number" step="0.01" min={0} value={form.creditLimit} onChange={(e) => setForm({ ...form, creditLimit: e.target.value })} />
            </Field>
            <Field label={`Opening Balance (${currency})`}>
              <Input type="number" step="0.01" value={form.openingBalance} onChange={(e) => setForm({ ...form, openingBalance: e.target.value })} />
            </Field>
          </div>
          <Field label="Address"><Input value={form.address} onChange={(e) => setForm({ ...form, address: e.target.value })} /></Field>
          <Field label="Notes">
            <RichTextEditor
              compact
              value={form.notes}
              onChange={(html) => setForm({ ...form, notes: html })}
              placeholder="Account terms, delivery preferences, key contacts, or special instructions..."
            />
          </Field>
          <div className="flex justify-end gap-2 pt-3 border-t border-slate-200">
            <Button variant="secondary" onClick={() => setModalOpen(false)}>Cancel</Button>
            <Button type="submit" disabled={saving}>{saving ? 'Saving...' : 'Save Contact'}</Button>
          </div>
        </form>
      </Modal>

      <ConfirmDialog
        open={Boolean(deleting)}
        title="Archive contact?"
        message={`Archive "${deleting?.name}"? All historical invoices, ledgers, and audit entries remain preserved.`}
        confirmLabel="Archive"
        danger
        loading={saving}
        onConfirm={handleDelete}
        onCancel={() => setDeleting(null)}
      />
    </div>
  );
}
