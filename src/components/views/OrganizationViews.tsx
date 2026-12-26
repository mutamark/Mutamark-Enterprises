import React, { useEffect, useState } from 'react';
import { Archive, Download, Edit3, Plus, RefreshCw, Search } from 'lucide-react';
import { apiRequest, exportToCsv } from '../../lib/api.ts';
import type { Branch, Department, Warehouse } from '../../types/erp.ts';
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
import { stripHtmlToText } from '../../lib/rich-text.ts';

// =============================================================================
// BRANCHES VIEW
// =============================================================================
export function BranchesView({
  businessId,
  canCreate,
  canEdit,
  canDelete,
  onNotify,
  onChanged,
}: {
  businessId: string;
  canCreate: boolean;
  canEdit: boolean;
  canDelete: boolean;
  onNotify: (type: 'success' | 'error', message: string) => void;
  onChanged: () => void;
}) {
  const [rows, setRows] = useState<Branch[]>([]);
  const [loading, setLoading] = useState(true);
  const [search, setSearch] = useState('');
  const [modalOpen, setModalOpen] = useState(false);
  const [editing, setEditing] = useState<Branch | null>(null);
  const [deleting, setDeleting] = useState<Branch | null>(null);
  const [saving, setSaving] = useState(false);
  const [autoCode, setAutoCode] = useState(true);

  const [form, setForm] = useState({
    code: '',
    name: '',
    branchType: 'BRANCH' as Branch['branchType'],
    email: '',
    phone: '',
    address: '',
    city: 'Dar es Salaam',
    region: 'Dar es Salaam',
    isHeadOffice: false,
    isActive: true,
  });

  const load = async () => {
    setLoading(true);
    try {
      const res = await apiRequest<{ branches: Branch[] }>(`/api/v1/businesses/${businessId}/branches`);
      setRows(res.branches);
    } catch (err) {
      onNotify('error', err instanceof Error ? err.message : 'Unable to load branches.');
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    load();
  }, [businessId]);

  const fetchBranchCode = async () => {
    try {
      const res = await apiRequest<{ code: string }>(`/api/v1/businesses/${businessId}/sequences/preview?type=BRANCH`);
      return res.code;
    } catch {
      return '';
    }
  };

  const openCreate = () => {
    setEditing(null);
    setAutoCode(true);
    setForm({
      code: '',
      name: '',
      branchType: 'BRANCH',
      email: '',
      phone: '',
      address: '',
      city: 'Dar es Salaam',
      region: 'Dar es Salaam',
      isHeadOffice: false,
      isActive: true,
    });
    setModalOpen(true);
    fetchBranchCode().then((code) => {
      if (code) setForm((prev) => (prev.code ? prev : { ...prev, code }));
    });
  };

  const openEdit = (b: Branch) => {
    setEditing(b);
    setAutoCode(false);
    setForm({
      code: b.code,
      name: b.name,
      branchType: b.branchType,
      email: b.email ?? '',
      phone: b.phone ?? '',
      address: b.address ?? '',
      city: b.city ?? '',
      region: b.region ?? '',
      isHeadOffice: b.isHeadOffice,
      isActive: b.isActive,
    });
    setModalOpen(true);
  };

  const handleSave = async (e: React.FormEvent) => {
    e.preventDefault();
    setSaving(true);
    try {
      if (editing) {
        await apiRequest(`/api/v1/businesses/${businessId}/branches/${editing.id}`, {
          method: 'PATCH',
          body: JSON.stringify({
            name: form.name,
            branchType: form.branchType,
            email: form.email,
            phone: form.phone,
            address: form.address,
            city: form.city,
            region: form.region,
            isHeadOffice: form.isHeadOffice,
            isActive: form.isActive,
          }),
        });
        onNotify('success', `Updated branch ${form.name}.`);
      } else {
        const res = await apiRequest<{ branch: Branch }>(`/api/v1/businesses/${businessId}/branches`, {
          method: 'POST',
          body: JSON.stringify({ ...form, code: autoCode ? '' : form.code.trim() }),
        });
        onNotify('success', `Created branch ${res.branch.name} (${res.branch.code}).`);
      }
      setModalOpen(false);
      await load();
      onChanged();
    } catch (err) {
      onNotify('error', err instanceof Error ? err.message : 'Unable to save branch.');
    } finally {
      setSaving(false);
    }
  };

  const handleDelete = async () => {
    if (!deleting) return;
    setSaving(true);
    try {
      await apiRequest(`/api/v1/businesses/${businessId}/branches/${deleting.id}`, { method: 'DELETE' });
      onNotify('success', `Archived branch ${deleting.name}.`);
      setDeleting(null);
      await load();
      onChanged();
    } catch (err) {
      onNotify('error', err instanceof Error ? err.message : 'Unable to archive branch.');
    } finally {
      setSaving(false);
    }
  };

  const filtered = rows.filter((b) =>
    `${b.code} ${b.name} ${b.city ?? ''} ${b.region ?? ''}`.toLowerCase().includes(search.toLowerCase()),
  );

  return (
    <div className="space-y-6">
      <SectionHeader
        title="Branches"
        subtitle="Manage head office, regional branches, retail locations, and depots scoped to the active business."
        actions={
          <>
            <Button
              variant="secondary"
              onClick={() =>
                exportToCsv(
                  'branches.csv',
                  ['Code', 'Name', 'Type', 'City', 'Region', 'Phone', 'Email', 'Head Office', 'Status'],
                  filtered.map((b) => [b.code, b.name, b.branchType, b.city, b.region, b.phone, b.email, b.isHeadOffice, b.isActive ? 'ACTIVE' : 'INACTIVE']),
                )
              }
            >
              <Download className="h-4 w-4" />
              Export CSV
            </Button>
            {canCreate && (
              <Button onClick={openCreate}>
                <Plus className="h-4 w-4" />
                Add Branch
              </Button>
            )}
          </>
        }
      />

      <div className="flex items-center gap-3">
        <div className="relative flex-1 max-w-sm">
          <Search className="h-4 w-4 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2" />
          <Input className="pl-9" value={search} onChange={(e) => setSearch(e.target.value)} placeholder="Search branches by name, code, or city..." />
        </div>
        <span className="text-xs text-slate-500 tabular-nums">{filtered.length} records</span>
      </div>

      {loading ? (
        <SkeletonRows rows={4} cols={5} />
      ) : filtered.length === 0 ? (
        <EmptyState
          title="No branches found"
          description="Add a branch to organize warehouses, staff assignments, sales registers, and branch-level reports."
          action={canCreate ? <Button onClick={openCreate}>Add Branch</Button> : undefined}
        />
      ) : (
        <div className="overflow-x-auto rounded-lg border border-slate-200 bg-white">
          <table className="w-full text-left text-sm">
            <thead className="bg-slate-50 border-b border-slate-200 text-xs font-semibold text-slate-600">
              <tr>
                <th className="px-4 py-3">Code</th>
                <th className="px-4 py-3">Branch Name</th>
                <th className="px-4 py-3">Type</th>
                <th className="px-4 py-3">Location</th>
                <th className="px-4 py-3">Contact</th>
                <th className="px-4 py-3">Status</th>
                <th className="px-4 py-3 text-right">Actions</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100">
              {filtered.map((b) => (
                <tr key={b.id} className="hover:bg-slate-50/70">
                  <td className="px-4 py-3 font-mono text-xs text-slate-700">{b.code}</td>
                  <td className="px-4 py-3 font-medium text-slate-900">
                    {b.name}
                    {b.isHeadOffice && <span className="ml-2 text-xs font-normal text-slate-500">· Primary HQ</span>}
                  </td>
                  <td className="px-4 py-3 text-xs text-slate-600">{b.branchType.replace('_', ' ')}</td>
                  <td className="px-4 py-3 text-xs text-slate-600">{[b.city, b.region].filter(Boolean).join(', ') || '—'}</td>
                  <td className="px-4 py-3 text-xs text-slate-600">{b.phone || b.email || '—'}</td>
                  <td className="px-4 py-3"><StatusText status={b.isActive ? 'ACTIVE' : 'SUSPENDED'} /></td>
                  <td className="px-4 py-3 text-right">
                    <div className="inline-flex items-center gap-1">
                      {canEdit && (
                        <Button size="sm" variant="ghost" onClick={() => openEdit(b)}>
                          <Edit3 className="h-3.5 w-3.5" />
                          Edit
                        </Button>
                      )}
                      {canDelete && !b.isHeadOffice && (
                        <Button size="sm" variant="ghost" onClick={() => setDeleting(b)} className="text-red-600 hover:text-red-700 hover:bg-red-50">
                          <Archive className="h-3.5 w-3.5" />
                          Archive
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

      <Modal open={modalOpen} title={editing ? `Edit ${editing.name}` : 'Add Branch'} onClose={() => setModalOpen(false)}>
        <form onSubmit={handleSave} className="space-y-4">
          <div className="grid grid-cols-1 sm:grid-cols-3 gap-4">
            <Field label="Branch Code" hint={editing ? undefined : autoCode ? 'Auto from series' : 'Custom code'}>
              <div className="flex gap-1.5">
                <Input
                  value={form.code}
                  disabled={Boolean(editing)}
                  onChange={(e) => {
                    setAutoCode(false);
                    setForm({ ...form, code: e.target.value.toUpperCase() });
                  }}
                  placeholder="Auto (BR-001)"
                />
                {!editing && (
                  <Button
                    type="button"
                    size="sm"
                    variant="secondary"
                    onClick={async () => {
                      setAutoCode(true);
                      const next = await fetchBranchCode();
                      if (next) setForm((prev) => ({ ...prev, code: next }));
                    }}
                  >
                    <RefreshCw className="h-3.5 w-3.5" />
                  </Button>
                )}
              </div>
            </Field>
            <div className="sm:col-span-2">
              <Field label="Branch Name" required>
                <Input value={form.name} onChange={(e) => setForm({ ...form, name: e.target.value })} placeholder="Arusha Regional Branch" required />
              </Field>
            </div>
          </div>
          <div className="grid grid-cols-1 sm:grid-cols-3 gap-4">
            <Field label="Branch Type">
              <Select value={form.branchType} onChange={(e) => setForm({ ...form, branchType: e.target.value as Branch['branchType'] })}>
                <option value="HEAD_OFFICE">Head Office</option>
                <option value="BRANCH">Branch</option>
                <option value="RETAIL">Retail Outlet</option>
                <option value="DEPOT">Depot</option>
              </Select>
            </Field>
            <Field label="City">
              <Input value={form.city} onChange={(e) => setForm({ ...form, city: e.target.value })} />
            </Field>
            <Field label="Region">
              <Input value={form.region} onChange={(e) => setForm({ ...form, region: e.target.value })} />
            </Field>
          </div>
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
            <Field label="Phone">
              <Input value={form.phone} onChange={(e) => setForm({ ...form, phone: e.target.value })} placeholder="+255..." />
            </Field>
            <Field label="Email">
              <Input type="email" value={form.email} onChange={(e) => setForm({ ...form, email: e.target.value })} />
            </Field>
          </div>
          <Field label="Street Address">
            <Input value={form.address} onChange={(e) => setForm({ ...form, address: e.target.value })} />
          </Field>
          <div className="flex items-center gap-6">
            <label className="flex items-center gap-2 text-sm text-slate-700 cursor-pointer">
              <input type="checkbox" checked={form.isHeadOffice} onChange={(e) => setForm({ ...form, isHeadOffice: e.target.checked })} />
              Designate as Head Office
            </label>
            <label className="flex items-center gap-2 text-sm text-slate-700 cursor-pointer">
              <input type="checkbox" checked={form.isActive} onChange={(e) => setForm({ ...form, isActive: e.target.checked })} />
              Active
            </label>
          </div>
          <div className="flex justify-end gap-2 pt-3 border-t border-slate-200">
            <Button variant="secondary" onClick={() => setModalOpen(false)}>Cancel</Button>
            <Button type="submit" disabled={saving}>{saving ? 'Saving...' : 'Save Branch'}</Button>
          </div>
        </form>
      </Modal>

      <ConfirmDialog
        open={Boolean(deleting)}
        title="Archive branch?"
        message={`Archive "${deleting?.name}"? Historical records linked to this branch remain preserved in the database and audit trail.`}
        confirmLabel="Archive Branch"
        danger
        loading={saving}
        onConfirm={handleDelete}
        onCancel={() => setDeleting(null)}
      />
    </div>
  );
}

// =============================================================================
// WAREHOUSES VIEW
// =============================================================================
export function WarehousesView({
  businessId,
  canCreate,
  canEdit,
  canDelete,
  onNotify,
  onChanged,
}: {
  businessId: string;
  canCreate: boolean;
  canEdit: boolean;
  canDelete: boolean;
  onNotify: (type: 'success' | 'error', message: string) => void;
  onChanged: () => void;
}) {
  const [rows, setRows] = useState<Warehouse[]>([]);
  const [branches, setBranches] = useState<Branch[]>([]);
  const [loading, setLoading] = useState(true);
  const [search, setSearch] = useState('');
  const [modalOpen, setModalOpen] = useState(false);
  const [editing, setEditing] = useState<Warehouse | null>(null);
  const [deleting, setDeleting] = useState<Warehouse | null>(null);
  const [saving, setSaving] = useState(false);
  const [whAutoCode, setWhAutoCode] = useState(true);

  const [form, setForm] = useState({
    branchId: '',
    code: '',
    name: '',
    warehouseType: 'MAIN' as Warehouse['warehouseType'],
    address: '',
    allowPosDeduction: true,
    isActive: true,
  });

  const load = async () => {
    setLoading(true);
    try {
      const [whRes, brRes] = await Promise.all([
        apiRequest<{ warehouses: Warehouse[] }>(`/api/v1/businesses/${businessId}/warehouses`),
        apiRequest<{ branches: Branch[] }>(`/api/v1/businesses/${businessId}/branches`),
      ]);
      setRows(whRes.warehouses);
      setBranches(brRes.branches);
    } catch (err) {
      onNotify('error', err instanceof Error ? err.message : 'Unable to load warehouses.');
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    load();
  }, [businessId]);

  const fetchWarehouseCode = async () => {
    try {
      const res = await apiRequest<{ code: string }>(`/api/v1/businesses/${businessId}/sequences/preview?type=WAREHOUSE`);
      return res.code;
    } catch {
      return '';
    }
  };

  const openCreate = () => {
    setEditing(null);
    setWhAutoCode(true);
    setForm({
      branchId: branches[0]?.id ?? '',
      code: '',
      name: '',
      warehouseType: 'MAIN',
      address: '',
      allowPosDeduction: true,
      isActive: true,
    });
    setModalOpen(true);
    fetchWarehouseCode().then((code) => {
      if (code) setForm((prev) => (prev.code ? prev : { ...prev, code }));
    });
  };

  const openEdit = (w: Warehouse) => {
    setEditing(w);
    setWhAutoCode(false);
    setForm({
      branchId: w.branchId,
      code: w.code,
      name: w.name,
      warehouseType: w.warehouseType,
      address: w.address ?? '',
      allowPosDeduction: w.allowPosDeduction,
      isActive: w.isActive,
    });
    setModalOpen(true);
  };

  const handleSave = async (e: React.FormEvent) => {
    e.preventDefault();
    setSaving(true);
    try {
      if (editing) {
        await apiRequest(`/api/v1/businesses/${businessId}/warehouses/${editing.id}`, {
          method: 'PATCH',
          body: JSON.stringify({
            branchId: form.branchId,
            name: form.name,
            warehouseType: form.warehouseType,
            address: form.address,
            allowPosDeduction: form.allowPosDeduction,
            isActive: form.isActive,
          }),
        });
        onNotify('success', `Updated warehouse ${form.name}.`);
      } else {
        const res = await apiRequest<{ warehouse: Warehouse }>(`/api/v1/businesses/${businessId}/warehouses`, {
          method: 'POST',
          body: JSON.stringify({ ...form, code: whAutoCode ? '' : form.code.trim() }),
        });
        onNotify('success', `Created warehouse ${res.warehouse.name} (${res.warehouse.code}).`);
      }
      setModalOpen(false);
      await load();
      onChanged();
    } catch (err) {
      onNotify('error', err instanceof Error ? err.message : 'Unable to save warehouse.');
    } finally {
      setSaving(false);
    }
  };

  const handleDelete = async () => {
    if (!deleting) return;
    setSaving(true);
    try {
      await apiRequest(`/api/v1/businesses/${businessId}/warehouses/${deleting.id}`, { method: 'DELETE' });
      onNotify('success', `Archived warehouse ${deleting.name}.`);
      setDeleting(null);
      await load();
      onChanged();
    } catch (err) {
      onNotify('error', err instanceof Error ? err.message : 'Unable to archive warehouse.');
    } finally {
      setSaving(false);
    }
  };

  const filtered = rows.filter((w) =>
    `${w.code} ${w.name} ${w.branchName ?? ''}`.toLowerCase().includes(search.toLowerCase()),
  );

  return (
    <div className="space-y-6">
      <SectionHeader
        title="Warehouses"
        subtitle="Configure physical storage locations, retail stores, transit hubs, and POS stock deduction rules."
        actions={
          <>
            <Button
              variant="secondary"
              onClick={() =>
                exportToCsv(
                  'warehouses.csv',
                  ['Code', 'Name', 'Branch', 'Type', 'POS Deduction', 'Status'],
                  filtered.map((w) => [w.code, w.name, w.branchName, w.warehouseType, w.allowPosDeduction ? 'Yes' : 'No', w.isActive ? 'ACTIVE' : 'INACTIVE']),
                )
              }
            >
              <Download className="h-4 w-4" />
              Export CSV
            </Button>
            {canCreate && branches.length > 0 && (
              <Button onClick={openCreate}>
                <Plus className="h-4 w-4" />
                Add Warehouse
              </Button>
            )}
          </>
        }
      />

      <div className="flex items-center gap-3">
        <div className="relative flex-1 max-w-sm">
          <Search className="h-4 w-4 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2" />
          <Input className="pl-9" value={search} onChange={(e) => setSearch(e.target.value)} placeholder="Search warehouses..." />
        </div>
        <span className="text-xs text-slate-500 tabular-nums">{filtered.length} records</span>
      </div>

      {loading ? (
        <SkeletonRows rows={4} cols={5} />
      ) : filtered.length === 0 ? (
        <EmptyState
          title="No warehouses found"
          description="Create storage locations linked to your branches to track FIFO stock balances, transfers, and POS deductions."
          action={canCreate && branches.length > 0 ? <Button onClick={openCreate}>Add Warehouse</Button> : undefined}
        />
      ) : (
        <div className="overflow-x-auto rounded-lg border border-slate-200 bg-white">
          <table className="w-full text-left text-sm">
            <thead className="bg-slate-50 border-b border-slate-200 text-xs font-semibold text-slate-600">
              <tr>
                <th className="px-4 py-3">Code</th>
                <th className="px-4 py-3">Warehouse Name</th>
                <th className="px-4 py-3">Branch</th>
                <th className="px-4 py-3">Type</th>
                <th className="px-4 py-3">POS Deduction</th>
                <th className="px-4 py-3">Status</th>
                <th className="px-4 py-3 text-right">Actions</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100">
              {filtered.map((w) => (
                <tr key={w.id} className="hover:bg-slate-50/70">
                  <td className="px-4 py-3 font-mono text-xs text-slate-700">{w.code}</td>
                  <td className="px-4 py-3 font-medium text-slate-900">{w.name}</td>
                  <td className="px-4 py-3 text-xs text-slate-600">{w.branchName || '—'}</td>
                  <td className="px-4 py-3 text-xs text-slate-600">{w.warehouseType.replace('_', ' ')}</td>
                  <td className="px-4 py-3 text-xs text-slate-600">{w.allowPosDeduction ? 'Allowed' : 'Disabled'}</td>
                  <td className="px-4 py-3"><StatusText status={w.isActive ? 'ACTIVE' : 'SUSPENDED'} /></td>
                  <td className="px-4 py-3 text-right">
                    <div className="inline-flex items-center gap-1">
                      {canEdit && (
                        <Button size="sm" variant="ghost" onClick={() => openEdit(w)}>
                          <Edit3 className="h-3.5 w-3.5" />
                          Edit
                        </Button>
                      )}
                      {canDelete && (
                        <Button size="sm" variant="ghost" onClick={() => setDeleting(w)} className="text-red-600 hover:text-red-700 hover:bg-red-50">
                          <Archive className="h-3.5 w-3.5" />
                          Archive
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

      <Modal open={modalOpen} title={editing ? `Edit ${editing.name}` : 'Add Warehouse'} onClose={() => setModalOpen(false)}>
        <form onSubmit={handleSave} className="space-y-4">
          <Field label="Assigned Branch" required>
            <Select value={form.branchId} onChange={(e) => setForm({ ...form, branchId: e.target.value })} required>
              {branches.map((b) => (
                <option key={b.id} value={b.id}>{b.name} ({b.code})</option>
              ))}
            </Select>
          </Field>
          <div className="grid grid-cols-1 sm:grid-cols-3 gap-4">
            <Field label="Warehouse Code" hint={editing ? undefined : whAutoCode ? 'Auto from series' : 'Custom code'}>
              <div className="flex gap-1.5">
                <Input
                  value={form.code}
                  disabled={Boolean(editing)}
                  onChange={(e) => {
                    setWhAutoCode(false);
                    setForm({ ...form, code: e.target.value.toUpperCase() });
                  }}
                  placeholder="Auto (WH-001)"
                />
                {!editing && (
                  <Button
                    type="button"
                    size="sm"
                    variant="secondary"
                    onClick={async () => {
                      setWhAutoCode(true);
                      const next = await fetchWarehouseCode();
                      if (next) setForm((prev) => ({ ...prev, code: next }));
                    }}
                  >
                    <RefreshCw className="h-3.5 w-3.5" />
                  </Button>
                )}
              </div>
            </Field>
            <div className="sm:col-span-2">
              <Field label="Warehouse Name" required>
                <Input value={form.name} onChange={(e) => setForm({ ...form, name: e.target.value })} placeholder="Kariakoo Retail Store" required />
              </Field>
            </div>
          </div>
          <Field label="Warehouse Type">
            <Select value={form.warehouseType} onChange={(e) => setForm({ ...form, warehouseType: e.target.value as Warehouse['warehouseType'] })}>
              <option value="MAIN">Main Warehouse</option>
              <option value="RETAIL_STORE">Retail Store</option>
              <option value="COLD_STORAGE">Cold Storage</option>
              <option value="TRANSIT">Goods in Transit</option>
              <option value="DAMAGED">Damaged / Quarantine</option>
            </Select>
          </Field>
          <Field label="Address / Location Notes">
            <Input value={form.address} onChange={(e) => setForm({ ...form, address: e.target.value })} />
          </Field>
          <div className="flex items-center gap-6">
            <label className="flex items-center gap-2 text-sm text-slate-700 cursor-pointer">
              <input type="checkbox" checked={form.allowPosDeduction} onChange={(e) => setForm({ ...form, allowPosDeduction: e.target.checked })} />
              Allow POS stock deduction
            </label>
            <label className="flex items-center gap-2 text-sm text-slate-700 cursor-pointer">
              <input type="checkbox" checked={form.isActive} onChange={(e) => setForm({ ...form, isActive: e.target.checked })} />
              Active
            </label>
          </div>
          <div className="flex justify-end gap-2 pt-3 border-t border-slate-200">
            <Button variant="secondary" onClick={() => setModalOpen(false)}>Cancel</Button>
            <Button type="submit" disabled={saving}>{saving ? 'Saving...' : 'Save Warehouse'}</Button>
          </div>
        </form>
      </Modal>

      <ConfirmDialog
        open={Boolean(deleting)}
        title="Archive warehouse?"
        message={`Archive "${deleting?.name}"? Stock movement history linked to this warehouse will remain immutable.`}
        confirmLabel="Archive Warehouse"
        danger
        loading={saving}
        onConfirm={handleDelete}
        onCancel={() => setDeleting(null)}
      />
    </div>
  );
}

// =============================================================================
// DEPARTMENTS VIEW
// =============================================================================
export function DepartmentsView({
  businessId,
  canCreate,
  canEdit,
  canDelete,
  onNotify,
  onChanged,
}: {
  businessId: string;
  canCreate: boolean;
  canEdit: boolean;
  canDelete: boolean;
  onNotify: (type: 'success' | 'error', message: string) => void;
  onChanged: () => void;
}) {
  const [rows, setRows] = useState<Department[]>([]);
  const [branches, setBranches] = useState<Branch[]>([]);
  const [loading, setLoading] = useState(true);
  const [search, setSearch] = useState('');
  const [modalOpen, setModalOpen] = useState(false);
  const [editing, setEditing] = useState<Department | null>(null);
  const [deleting, setDeleting] = useState<Department | null>(null);
  const [saving, setSaving] = useState(false);
  const [deptAutoCode, setDeptAutoCode] = useState(true);

  const [form, setForm] = useState({
    branchId: '',
    code: '',
    name: '',
    description: '',
    isActive: true,
  });

  const load = async () => {
    setLoading(true);
    try {
      const [dRes, bRes] = await Promise.all([
        apiRequest<{ departments: Department[] }>(`/api/v1/businesses/${businessId}/departments`),
        apiRequest<{ branches: Branch[] }>(`/api/v1/businesses/${businessId}/branches`),
      ]);
      setRows(dRes.departments);
      setBranches(bRes.branches);
    } catch (err) {
      onNotify('error', err instanceof Error ? err.message : 'Unable to load departments.');
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    load();
  }, [businessId]);

  const fetchDeptCode = async () => {
    try {
      const res = await apiRequest<{ code: string }>(`/api/v1/businesses/${businessId}/sequences/preview?type=DEPARTMENT`);
      return res.code;
    } catch {
      return '';
    }
  };

  const openCreate = () => {
    setEditing(null);
    setDeptAutoCode(true);
    setForm({ branchId: '', code: '', name: '', description: '', isActive: true });
    setModalOpen(true);
    fetchDeptCode().then((code) => {
      if (code) setForm((prev) => (prev.code ? prev : { ...prev, code }));
    });
  };

  const openEdit = (d: Department) => {
    setEditing(d);
    setDeptAutoCode(false);
    setForm({ branchId: d.branchId ?? '', code: d.code, name: d.name, description: d.description ?? '', isActive: d.isActive });
    setModalOpen(true);
  };

  const handleSave = async (e: React.FormEvent) => {
    e.preventDefault();
    setSaving(true);
    try {
      const payload = { ...form, branchId: form.branchId || null };
      if (editing) {
        await apiRequest(`/api/v1/businesses/${businessId}/departments/${editing.id}`, {
          method: 'PATCH',
          body: JSON.stringify({ branchId: payload.branchId, name: payload.name, description: payload.description, isActive: payload.isActive }),
        });
        onNotify('success', `Updated department ${form.name}.`);
      } else {
        const res = await apiRequest<{ department: Department }>(`/api/v1/businesses/${businessId}/departments`, {
          method: 'POST',
          body: JSON.stringify({ ...payload, code: deptAutoCode ? '' : form.code.trim() }),
        });
        onNotify('success', `Created department ${res.department.name} (${res.department.code}).`);
      }
      setModalOpen(false);
      await load();
      onChanged();
    } catch (err) {
      onNotify('error', err instanceof Error ? err.message : 'Unable to save department.');
    } finally {
      setSaving(false);
    }
  };

  const handleDelete = async () => {
    if (!deleting) return;
    setSaving(true);
    try {
      await apiRequest(`/api/v1/businesses/${businessId}/departments/${deleting.id}`, { method: 'DELETE' });
      onNotify('success', `Archived department ${deleting.name}.`);
      setDeleting(null);
      await load();
      onChanged();
    } catch (err) {
      onNotify('error', err instanceof Error ? err.message : 'Unable to archive department.');
    } finally {
      setSaving(false);
    }
  };

  const filtered = rows.filter((d) => `${d.code} ${d.name} ${stripHtmlToText(d.description)}`.toLowerCase().includes(search.toLowerCase()));

  return (
    <div className="space-y-6">
      <SectionHeader
        title="Departments"
        subtitle="Define cost centers, approval units, and organizational departments used across HRM, requisitions, and user permissions."
        actions={
          canCreate ? (
            <Button onClick={openCreate}>
              <Plus className="h-4 w-4" />
              Add Department
            </Button>
          ) : undefined
        }
      />

      <div className="relative max-w-sm">
        <Search className="h-4 w-4 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2" />
        <Input className="pl-9" value={search} onChange={(e) => setSearch(e.target.value)} placeholder="Search departments..." />
      </div>

      {loading ? (
        <SkeletonRows rows={4} cols={4} />
      ) : filtered.length === 0 ? (
        <EmptyState
          title="No departments found"
          description="Create departments such as Finance, Procurement, Sales, Operations, and HR."
          action={canCreate ? <Button onClick={openCreate}>Add Department</Button> : undefined}
        />
      ) : (
        <div className="overflow-x-auto rounded-lg border border-slate-200 bg-white">
          <table className="w-full text-left text-sm">
            <thead className="bg-slate-50 border-b border-slate-200 text-xs font-semibold text-slate-600">
              <tr>
                <th className="px-4 py-3">Code</th>
                <th className="px-4 py-3">Department</th>
                <th className="px-4 py-3">Branch Scope</th>
                <th className="px-4 py-3">Description</th>
                <th className="px-4 py-3">Status</th>
                <th className="px-4 py-3 text-right">Actions</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100">
              {filtered.map((d) => (
                <tr key={d.id} className="hover:bg-slate-50/70">
                  <td className="px-4 py-3 font-mono text-xs text-slate-700">{d.code}</td>
                  <td className="px-4 py-3 font-medium text-slate-900">{d.name}</td>
                  <td className="px-4 py-3 text-xs text-slate-600">{d.branchName || 'All Branches'}</td>
                  <td className="px-4 py-3 text-xs text-slate-500 max-w-xs truncate">{stripHtmlToText(d.description) || '—'}</td>
                  <td className="px-4 py-3"><StatusText status={d.isActive ? 'ACTIVE' : 'SUSPENDED'} /></td>
                  <td className="px-4 py-3 text-right">
                    <div className="inline-flex items-center gap-1">
                      {canEdit && (
                        <Button size="sm" variant="ghost" onClick={() => openEdit(d)}>
                          <Edit3 className="h-3.5 w-3.5" />
                          Edit
                        </Button>
                      )}
                      {canDelete && (
                        <Button size="sm" variant="ghost" onClick={() => setDeleting(d)} className="text-red-600 hover:text-red-700 hover:bg-red-50">
                          <Archive className="h-3.5 w-3.5" />
                          Archive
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

      <Modal open={modalOpen} title={editing ? `Edit ${editing.name}` : 'Add Department'} onClose={() => setModalOpen(false)}>
        <form onSubmit={handleSave} className="space-y-4">
          <div className="grid grid-cols-1 sm:grid-cols-3 gap-4">
            <Field label="Code" hint={editing ? undefined : deptAutoCode ? 'Auto from series' : 'Custom code'}>
              <div className="flex gap-1.5">
                <Input
                  value={form.code}
                  disabled={Boolean(editing)}
                  onChange={(e) => {
                    setDeptAutoCode(false);
                    setForm({ ...form, code: e.target.value.toUpperCase() });
                  }}
                  placeholder="Auto (DEPT-001)"
                />
                {!editing && (
                  <Button
                    type="button"
                    size="sm"
                    variant="secondary"
                    onClick={async () => {
                      setDeptAutoCode(true);
                      const next = await fetchDeptCode();
                      if (next) setForm((prev) => ({ ...prev, code: next }));
                    }}
                  >
                    <RefreshCw className="h-3.5 w-3.5" />
                  </Button>
                )}
              </div>
            </Field>
            <div className="sm:col-span-2">
              <Field label="Department Name" required>
                <Input value={form.name} onChange={(e) => setForm({ ...form, name: e.target.value })} placeholder="Information Technology" required />
              </Field>
            </div>
          </div>
          <Field label="Branch Scope (optional)">
            <Select value={form.branchId} onChange={(e) => setForm({ ...form, branchId: e.target.value })}>
              <option value="">All Branches (Business-wide)</option>
              {branches.map((b) => (
                <option key={b.id} value={b.id}>{b.name}</option>
              ))}
            </Select>
          </Field>
          <Field label="Description">
            <RichTextEditor
              compact
              value={form.description}
              onChange={(html) => setForm({ ...form, description: html })}
              placeholder="Department scope, responsibilities, and cost-center notes..."
            />
          </Field>
          <label className="flex items-center gap-2 text-sm text-slate-700 cursor-pointer">
            <input type="checkbox" checked={form.isActive} onChange={(e) => setForm({ ...form, isActive: e.target.checked })} />
            Active
          </label>
          <div className="flex justify-end gap-2 pt-3 border-t border-slate-200">
            <Button variant="secondary" onClick={() => setModalOpen(false)}>Cancel</Button>
            <Button type="submit" disabled={saving}>{saving ? 'Saving...' : 'Save Department'}</Button>
          </div>
        </form>
      </Modal>

      <ConfirmDialog
        open={Boolean(deleting)}
        title="Archive department?"
        message={`Archive "${deleting?.name}"? Existing staff and audit assignments are preserved.`}
        confirmLabel="Archive Department"
        danger
        loading={saving}
        onConfirm={handleDelete}
        onCancel={() => setDeleting(null)}
      />
    </div>
  );
}
