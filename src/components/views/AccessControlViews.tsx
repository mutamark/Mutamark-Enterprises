import React, { useEffect, useMemo, useState } from 'react';
import { KeyRound, Plus, RefreshCw, Search, Shield, Trash2, UserPlus } from 'lucide-react';
import { apiRequest, formatDateEAT } from '../../lib/api.ts';
import { generateUpperSnakeCode } from '../../lib/sku-barcode.ts';
import type {
  Branch,
  Department,
  ManagedUser,
  PermissionItem,
  RoleItem,
  Warehouse,
} from '../../types/erp.ts';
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
// USERS & SCOPED ROLE ASSIGNMENTS VIEW
// =============================================================================
export function UsersView({
  businessId,
  currentUserId,
  isSuperAdmin = false,
  canCreate,
  canEdit,
  canManageRoles,
  onNotify,
  onChanged,
}: {
  businessId: string;
  currentUserId: string;
  isSuperAdmin?: boolean;
  canCreate: boolean;
  canEdit: boolean;
  canManageRoles: boolean;
  onNotify: (type: 'success' | 'error', message: string) => void;
  onChanged: () => void;
}) {
  const [users, setUsers] = useState<ManagedUser[]>([]);
  const [roles, setRoles] = useState<RoleItem[]>([]);
  const [branches, setBranches] = useState<Branch[]>([]);
  const [warehouses, setWarehouses] = useState<Warehouse[]>([]);
  const [departments, setDepartments] = useState<Department[]>([]);
  const [loading, setLoading] = useState(true);
  const [search, setSearch] = useState('');

  const [inviteOpen, setInviteOpen] = useState(false);
  const [assignTarget, setAssignTarget] = useState<ManagedUser | null>(null);
  const [revokeTarget, setRevokeTarget] = useState<{ assignmentId: string; label: string } | null>(null);
  const [passwordTarget, setPasswordTarget] = useState<ManagedUser | null>(null);
  const [newPassword, setNewPassword] = useState('');
  const [saving, setSaving] = useState(false);

  const [inviteForm, setInviteForm] = useState({
    email: '',
    fullName: '',
    phone: '',
    jobTitle: '',
    roleId: '',
    branchId: '',
    warehouseId: '',
    departmentId: '',
  });

  const [assignForm, setAssignForm] = useState({
    roleId: '',
    branchId: '',
    warehouseId: '',
    departmentId: '',
  });

  const load = async () => {
    setLoading(true);
    try {
      const [uRes, rRes, bRes, wRes, dRes] = await Promise.all([
        apiRequest<{ users: ManagedUser[] }>(`/api/v1/businesses/${businessId}/users`),
        apiRequest<{ roles: RoleItem[] }>(`/api/v1/businesses/${businessId}/roles`),
        apiRequest<{ branches: Branch[] }>(`/api/v1/businesses/${businessId}/branches`),
        apiRequest<{ warehouses: Warehouse[] }>(`/api/v1/businesses/${businessId}/warehouses`),
        apiRequest<{ departments: Department[] }>(`/api/v1/businesses/${businessId}/departments`),
      ]);
      setUsers(uRes.users);
      setRoles(rRes.roles);
      setBranches(bRes.branches);
      setWarehouses(wRes.warehouses);
      setDepartments(dRes.departments);
    } catch (err) {
      onNotify('error', err instanceof Error ? err.message : 'Unable to load users.');
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    load();
  }, [businessId]);

  const openInvite = () => {
    setInviteForm({
      email: '',
      fullName: '',
      phone: '',
      jobTitle: '',
      roleId: roles.find((r) => r.code !== 'SUPER_ADMIN')?.id ?? roles[0]?.id ?? '',
      branchId: '',
      warehouseId: '',
      departmentId: '',
    });
    setInviteOpen(true);
  };

  const handleInvite = async (e: React.FormEvent) => {
    e.preventDefault();
    setSaving(true);
    try {
      await apiRequest(`/api/v1/businesses/${businessId}/users/invite`, {
        method: 'POST',
        body: JSON.stringify({
          email: inviteForm.email,
          fullName: inviteForm.fullName,
          phone: inviteForm.phone || null,
          jobTitle: inviteForm.jobTitle || null,
          roleId: inviteForm.roleId,
          branchId: inviteForm.branchId || null,
          warehouseId: inviteForm.warehouseId || null,
          departmentId: inviteForm.departmentId || null,
        }),
      });
      onNotify('success', `Invited ${inviteForm.email} and assigned scoped access.`);
      setInviteOpen(false);
      await load();
      onChanged();
    } catch (err) {
      onNotify('error', err instanceof Error ? err.message : 'Unable to invite user.');
    } finally {
      setSaving(false);
    }
  };

  const handleAssign = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!assignTarget) return;
    setSaving(true);
    try {
      await apiRequest(`/api/v1/businesses/${businessId}/users/assign-role`, {
        method: 'POST',
        body: JSON.stringify({
          userId: assignTarget.id,
          roleId: assignForm.roleId,
          branchId: assignForm.branchId || null,
          warehouseId: assignForm.warehouseId || null,
          departmentId: assignForm.departmentId || null,
        }),
      });
      onNotify('success', `Assigned role to ${assignTarget.fullName}.`);
      setAssignTarget(null);
      await load();
    } catch (err) {
      onNotify('error', err instanceof Error ? err.message : 'Unable to assign role.');
    } finally {
      setSaving(false);
    }
  };

  const handleStatusChange = async (user: ManagedUser, nextStatus: 'ACTIVE' | 'SUSPENDED' | 'LOCKED') => {
    try {
      await apiRequest(`/api/v1/businesses/${businessId}/users/${user.id}`, {
        method: 'PATCH',
        body: JSON.stringify({ status: nextStatus }),
      });
      onNotify('success', `${user.email} status updated to ${nextStatus}.`);
      await load();
    } catch (err) {
      onNotify('error', err instanceof Error ? err.message : 'Unable to update user status.');
    }
  };

  const handleRevoke = async () => {
    if (!revokeTarget) return;
    setSaving(true);
    try {
      await apiRequest(`/api/v1/businesses/${businessId}/users/assignments/${revokeTarget.assignmentId}`, {
        method: 'DELETE',
      });
      onNotify('success', 'Revoked role assignment.');
      setRevokeTarget(null);
      await load();
      onChanged();
    } catch (err) {
      onNotify('error', err instanceof Error ? err.message : 'Unable to revoke role.');
    } finally {
      setSaving(false);
    }
  };

  const handleSetPassword = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!passwordTarget) return;
    if (newPassword.length < 8) {
      onNotify('error', 'Password must be at least 8 characters.');
      return;
    }
    setSaving(true);
    try {
      await apiRequest(`/api/v1/businesses/${businessId}/users/${passwordTarget.id}/password`, {
        method: 'POST',
        body: JSON.stringify({ password: newPassword }),
      });
      onNotify('success', `Sign-in password updated for ${passwordTarget.email}.`);
      setPasswordTarget(null);
      setNewPassword('');
      await load();
    } catch (err) {
      onNotify('error', err instanceof Error ? err.message : 'Unable to update user password.');
    } finally {
      setSaving(false);
    }
  };

  const filtered = users.filter((u) =>
    `${u.fullName} ${u.email} ${u.jobTitle ?? ''}`.toLowerCase().includes(search.toLowerCase()),
  );

  return (
    <div className="space-y-6">
      <SectionHeader
        title="Users & Access Assignments"
        subtitle="Manage team accounts and scope role permissions by business, branch, warehouse, and department."
        actions={
          canCreate ? (
            <Button onClick={openInvite}>
              <UserPlus className="h-4 w-4" />
              Invite User
            </Button>
          ) : undefined
        }
      />

      <div className="flex items-center gap-3">
        <div className="relative flex-1 max-w-sm">
          <Search className="h-4 w-4 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2" />
          <Input className="pl-9" value={search} onChange={(e) => setSearch(e.target.value)} placeholder="Search users by name or email..." />
        </div>
        <span className="text-xs text-slate-500 tabular-nums">{filtered.length} accounts</span>
      </div>

      {loading ? (
        <SkeletonRows rows={4} cols={5} />
      ) : filtered.length === 0 ? (
        <EmptyState
          title="No users found"
          description="Invite users by their Google email and assign role scope so they can sign in securely."
          action={canCreate ? <Button onClick={openInvite}>Invite User</Button> : undefined}
        />
      ) : (
        <div className="overflow-x-auto rounded-lg border border-slate-200 bg-white">
          <table className="w-full text-left text-sm">
            <thead className="bg-slate-50 border-b border-slate-200 text-xs font-semibold text-slate-600">
              <tr>
                <th className="px-4 py-3">User</th>
                <th className="px-4 py-3">Role & Location Scope</th>
                <th className="px-4 py-3">Last Login (EAT)</th>
                <th className="px-4 py-3">Status</th>
                <th className="px-4 py-3 text-right">Actions</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100">
              {filtered.map((u) => (
                <tr key={u.id} className="hover:bg-slate-50/70 align-top">
                  <td className="px-4 py-3">
                    <p className="font-medium text-slate-900">
                      {u.fullName}
                      {u.isSuperAdmin && <span className="ml-2 text-xs font-normal text-slate-500">· Super Admin</span>}
                    </p>
                    <p className="text-xs text-slate-500">{u.email}</p>
                  </td>
                  <td className="px-4 py-3 space-y-1.5">
                    {u.assignments.length === 0 ? (
                      <span className="text-xs text-slate-400">
                        {u.isSuperAdmin ? 'Global unrestricted access' : 'No role assigned in this business'}
                      </span>
                    ) : (
                      u.assignments.map((a) => (
                        <div key={a.assignmentId} className="flex items-center justify-between gap-2 text-xs">
                          <span className="text-slate-700">
                            <span className="font-medium text-slate-900">{a.roleName}</span>
                            {' · '}
                            {a.branchName || 'All branches'}
                            {a.warehouseName ? ` / ${a.warehouseName}` : ''}
                            {a.departmentName ? ` / ${a.departmentName}` : ''}
                          </span>
                          {canManageRoles && (
                            <button
                              type="button"
                              onClick={() => setRevokeTarget({ assignmentId: a.assignmentId, label: `${a.roleName} from ${u.fullName}` })}
                              aria-label="Revoke role"
                              className="text-slate-400 hover:text-red-600 cursor-pointer"
                            >
                              <Trash2 className="h-3.5 w-3.5" />
                            </button>
                          )}
                        </div>
                      ))
                    )}
                  </td>
                  <td className="px-4 py-3 font-mono text-xs text-slate-500 tabular-nums">
                    {formatDateEAT(u.lastLoginAt)}
                  </td>
                  <td className="px-4 py-3">
                    <StatusText status={u.status} />
                  </td>
                  <td className="px-4 py-3 text-right">
                    <div className="inline-flex items-center gap-1">
                      {canManageRoles && (
                        <Button
                          size="sm"
                          variant="ghost"
                          onClick={() => {
                            setAssignTarget(u);
                            setAssignForm({ roleId: roles[0]?.id ?? '', branchId: '', warehouseId: '', departmentId: '' });
                          }}
                        >
                          <Shield className="h-3.5 w-3.5" />
                          Assign Role
                        </Button>
                      )}
                      {isSuperAdmin && (
                        <Button
                          size="sm"
                          variant="ghost"
                          onClick={() => {
                            setPasswordTarget(u);
                            setNewPassword('');
                          }}
                        >
                          <KeyRound className="h-3.5 w-3.5" />
                          Set Password
                        </Button>
                      )}
                      {canEdit && u.id !== currentUserId && !u.isSuperAdmin && (
                        <Button
                          size="sm"
                          variant="ghost"
                          onClick={() => handleStatusChange(u, u.status === 'ACTIVE' ? 'SUSPENDED' : 'ACTIVE')}
                        >
                          {u.status === 'ACTIVE' ? 'Suspend' : 'Activate'}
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

      <Modal open={inviteOpen} title="Invite User to Mutamark ERP" subtitle="Pre-registers the user's email and assigns scoped permissions immediately upon their first verified Google sign-in." onClose={() => setInviteOpen(false)}>
        <form onSubmit={handleInvite} className="space-y-4">
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
            <Field label="Full Name" required>
              <Input value={inviteForm.fullName} onChange={(e) => setInviteForm({ ...inviteForm, fullName: e.target.value })} required />
            </Field>
            <Field label="Email Address" required>
              <Input type="email" value={inviteForm.email} onChange={(e) => setInviteForm({ ...inviteForm, email: e.target.value })} placeholder="staff@mutamark.co.tz" required />
            </Field>
          </div>
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
            <Field label="Job Title">
              <Input value={inviteForm.jobTitle} onChange={(e) => setInviteForm({ ...inviteForm, jobTitle: e.target.value })} placeholder="Chief Accountant" />
            </Field>
            <Field label="Phone">
              <Input value={inviteForm.phone} onChange={(e) => setInviteForm({ ...inviteForm, phone: e.target.value })} placeholder="+255..." />
            </Field>
          </div>
          <Field label="Role" required>
            <Select value={inviteForm.roleId} onChange={(e) => setInviteForm({ ...inviteForm, roleId: e.target.value })} required>
              {roles.map((r) => (
                <option key={r.id} value={r.id}>{r.name}</option>
              ))}
            </Select>
          </Field>
          <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
            <Field label="Branch Scope">
              <Select value={inviteForm.branchId} onChange={(e) => setInviteForm({ ...inviteForm, branchId: e.target.value })}>
                <option value="">All Branches</option>
                {branches.map((b) => <option key={b.id} value={b.id}>{b.name}</option>)}
              </Select>
            </Field>
            <Field label="Warehouse Scope">
              <Select value={inviteForm.warehouseId} onChange={(e) => setInviteForm({ ...inviteForm, warehouseId: e.target.value })}>
                <option value="">All Warehouses</option>
                {warehouses.map((w) => <option key={w.id} value={w.id}>{w.name}</option>)}
              </Select>
            </Field>
            <Field label="Department Scope">
              <Select value={inviteForm.departmentId} onChange={(e) => setInviteForm({ ...inviteForm, departmentId: e.target.value })}>
                <option value="">All Departments</option>
                {departments.map((d) => <option key={d.id} value={d.id}>{d.name}</option>)}
              </Select>
            </Field>
          </div>
          <div className="flex justify-end gap-2 pt-3 border-t border-slate-200">
            <Button variant="secondary" onClick={() => setInviteOpen(false)}>Cancel</Button>
            <Button type="submit" disabled={saving}>{saving ? 'Inviting...' : 'Send Invite & Assign'}</Button>
          </div>
        </form>
      </Modal>

      <Modal open={Boolean(assignTarget)} title={`Assign Role — ${assignTarget?.fullName ?? ''}`} onClose={() => setAssignTarget(null)}>
        <form onSubmit={handleAssign} className="space-y-4">
          <Field label="Role" required>
            <Select value={assignForm.roleId} onChange={(e) => setAssignForm({ ...assignForm, roleId: e.target.value })} required>
              {roles.map((r) => <option key={r.id} value={r.id}>{r.name}</option>)}
            </Select>
          </Field>
          <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
            <Field label="Branch">
              <Select value={assignForm.branchId} onChange={(e) => setAssignForm({ ...assignForm, branchId: e.target.value })}>
                <option value="">All Branches</option>
                {branches.map((b) => <option key={b.id} value={b.id}>{b.name}</option>)}
              </Select>
            </Field>
            <Field label="Warehouse">
              <Select value={assignForm.warehouseId} onChange={(e) => setAssignForm({ ...assignForm, warehouseId: e.target.value })}>
                <option value="">All Warehouses</option>
                {warehouses.map((w) => <option key={w.id} value={w.id}>{w.name}</option>)}
              </Select>
            </Field>
            <Field label="Department">
              <Select value={assignForm.departmentId} onChange={(e) => setAssignForm({ ...assignForm, departmentId: e.target.value })}>
                <option value="">All Departments</option>
                {departments.map((d) => <option key={d.id} value={d.id}>{d.name}</option>)}
              </Select>
            </Field>
          </div>
          <div className="flex justify-end gap-2 pt-3 border-t border-slate-200">
            <Button variant="secondary" onClick={() => setAssignTarget(null)}>Cancel</Button>
            <Button type="submit" disabled={saving}>{saving ? 'Assigning...' : 'Assign Role'}</Button>
          </div>
        </form>
      </Modal>

      <Modal
        open={Boolean(passwordTarget)}
        title={`Set Sign-In Password — ${passwordTarget?.fullName ?? ''}`}
        subtitle={passwordTarget?.email}
        onClose={() => setPasswordTarget(null)}
        maxWidth="max-w-md"
      >
        <form onSubmit={handleSetPassword} className="space-y-4">
          <Field label="New Password (minimum 8 characters)" required>
            <Input
              type="password"
              autoComplete="new-password"
              value={newPassword}
              onChange={(e) => setNewPassword(e.target.value)}
              placeholder="Enter password"
              minLength={8}
              required
            />
          </Field>
          <div className="flex justify-end gap-2 pt-3 border-t border-slate-200">
            <Button variant="secondary" onClick={() => setPasswordTarget(null)}>Cancel</Button>
            <Button type="submit" disabled={saving}>{saving ? 'Saving...' : 'Save Password'}</Button>
          </div>
        </form>
      </Modal>

      <ConfirmDialog
        open={Boolean(revokeTarget)}
        title="Revoke role assignment?"
        message={`Remove ${revokeTarget?.label}? Effective permissions will update immediately on their next API request.`}
        confirmLabel="Revoke"
        danger
        loading={saving}
        onConfirm={handleRevoke}
        onCancel={() => setRevokeTarget(null)}
      />
    </div>
  );
}

// =============================================================================
// ROLES & 15-ACTION PERMISSION MATRIX VIEW
// =============================================================================
export function RolesView({
  businessId,
  isSuperAdmin,
  canManage,
  onNotify,
}: {
  businessId: string;
  isSuperAdmin: boolean;
  canManage: boolean;
  onNotify: (type: 'success' | 'error', message: string) => void;
}) {
  const [roles, setRoles] = useState<RoleItem[]>([]);
  const [perms, setPerms] = useState<PermissionItem[]>([]);
  const [selectedRoleId, setSelectedRoleId] = useState<string | null>(null);
  const [draftPerms, setDraftPerms] = useState<Set<string>>(new Set());
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [createOpen, setCreateOpen] = useState(false);
  const [newRole, setNewRole] = useState({ code: '', name: '', description: '' });
  const [roleAutoCode, setRoleAutoCode] = useState(true);

  const load = async (focusId?: string) => {
    setLoading(true);
    try {
      const [rRes, pRes] = await Promise.all([
        apiRequest<{ roles: RoleItem[] }>(`/api/v1/businesses/${businessId}/roles`),
        apiRequest<{ permissions: PermissionItem[] }>('/api/v1/permissions'),
      ]);
      setRoles(rRes.roles);
      setPerms(pRes.permissions);
      const target = focusId ? rRes.roles.find((r) => r.id === focusId) : rRes.roles[0];
      if (target) {
        setSelectedRoleId(target.id);
        setDraftPerms(new Set(target.permissionIds));
      }
    } catch (err) {
      onNotify('error', err instanceof Error ? err.message : 'Unable to load roles.');
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    load();
  }, [businessId]);

  const selectedRole = roles.find((r) => r.id === selectedRoleId) ?? null;
  const canEditSelected = Boolean(selectedRole && canManage && (!selectedRole.isSystemRole || isSuperAdmin));

  const grouped = useMemo(() => {
    const map = new Map<string, PermissionItem[]>();
    for (const p of perms) {
      const key = `${p.module}::${p.resource}`;
      const list = map.get(key) ?? [];
      list.push(p);
      map.set(key, list);
    }
    return [...map.entries()];
  }, [perms]);

  const togglePerm = (id: string) => {
    if (!canEditSelected) return;
    const next = new Set(draftPerms);
    if (next.has(id)) next.delete(id);
    else next.add(id);
    setDraftPerms(next);
  };

  const handleSaveMatrix = async () => {
    if (!selectedRole) return;
    setSaving(true);
    try {
      await apiRequest(`/api/v1/businesses/${businessId}/roles/${selectedRole.id}`, {
        method: 'PATCH',
        body: JSON.stringify({ permissionIds: [...draftPerms] }),
      });
      onNotify('success', `Saved permissions for ${selectedRole.name}.`);
      await load(selectedRole.id);
    } catch (err) {
      onNotify('error', err instanceof Error ? err.message : 'Unable to save permissions.');
    } finally {
      setSaving(false);
    }
  };

  const handleCreateRole = async (e: React.FormEvent) => {
    e.preventDefault();
    setSaving(true);
    try {
      const res = await apiRequest<{ role: RoleItem }>(`/api/v1/businesses/${businessId}/roles`, {
        method: 'POST',
        body: JSON.stringify({ ...newRole, code: roleAutoCode ? '' : newRole.code.trim(), permissionIds: [] }),
      });
      onNotify('success', `Created custom role ${res.role.name} (${res.role.code}).`);
      setCreateOpen(false);
      setRoleAutoCode(true);
      setNewRole({ code: '', name: '', description: '' });
      await load(res.role.id);
    } catch (err) {
      onNotify('error', err instanceof Error ? err.message : 'Unable to create custom role.');
    } finally {
      setSaving(false);
    }
  };

  return (
    <div className="space-y-6">
      <SectionHeader
        title="Roles & Permissions"
        subtitle="Configure the 11 standard SRS roles and custom business roles across all 15 granular permission actions."
        actions={
          canManage ? (
            <Button
              onClick={() => {
                setRoleAutoCode(true);
                setNewRole({ code: '', name: '', description: '' });
                setCreateOpen(true);
              }}
            >
              <Plus className="h-4 w-4" />
              Create Custom Role
            </Button>
          ) : undefined
        }
      />

      {loading ? (
        <SkeletonRows rows={6} cols={4} />
      ) : (
        <div className="grid grid-cols-1 lg:grid-cols-12 gap-6 items-start">
          {/* Role selector list */}
          <div className="lg:col-span-4 rounded-lg border border-slate-200 bg-white divide-y divide-slate-100 overflow-hidden">
            {roles.map((r) => {
              const active = r.id === selectedRoleId;
              return (
                <button
                  key={r.id}
                  type="button"
                  onClick={() => {
                    setSelectedRoleId(r.id);
                    setDraftPerms(new Set(r.permissionIds));
                  }}
                  className={`w-full px-4 py-3 text-left transition-colors cursor-pointer ${
                    active ? 'bg-[#eff6ff]' : 'hover:bg-slate-50'
                  }`}
                >
                  <div className="flex items-center justify-between gap-2">
                    <span className={`text-sm font-semibold ${active ? 'text-[#112240]' : 'text-slate-900'}`}>
                      {r.name}
                    </span>
                    <span className="font-mono text-xs text-slate-400 tabular-nums">{r.permissionIds.length}</span>
                  </div>
                  <p className="text-xs text-slate-500 mt-0.5 line-clamp-1">
                    {r.isSystemRole ? 'System role' : 'Custom role'} · {r.code}
                  </p>
                </button>
              );
            })}
          </div>

          {/* Permission Matrix */}
          <div className="lg:col-span-8 space-y-4">
            {selectedRole && (
              <>
                <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-3 rounded-lg border border-slate-200 bg-white px-5 py-4">
                  <div>
                    <h2 className="text-base font-semibold text-slate-900">{selectedRole.name}</h2>
                    <p className="text-xs text-slate-500 mt-0.5">{stripHtmlToText(selectedRole.description) || 'Custom business-scoped role.'}</p>
                  </div>
                  {canEditSelected && (
                    <Button size="sm" onClick={handleSaveMatrix} disabled={saving}>
                      {saving ? 'Saving...' : 'Save Permissions'}
                    </Button>
                  )}
                </div>

                <div className="rounded-lg border border-slate-200 bg-white divide-y divide-slate-100 overflow-hidden">
                  {grouped.map(([key, items]) => {
                    const [mod, res] = key.split('::');
                    const allChecked = items.every((i) => draftPerms.has(i.id));
                    return (
                      <div key={key} className="p-4 space-y-2.5">
                        <div className="flex items-center justify-between gap-2">
                          <div>
                            <span className="text-sm font-medium text-slate-900 capitalize">
                              {mod.replace(/_/g, ' ')} — {res.replace(/_/g, ' ')}
                            </span>
                          </div>
                          {canEditSelected && (
                            <button
                              type="button"
                              onClick={() => {
                                const next = new Set(draftPerms);
                                for (const item of items) {
                                  if (allChecked) next.delete(item.id);
                                  else next.add(item.id);
                                }
                                setDraftPerms(next);
                              }}
                              className="text-xs font-medium text-[#1d63b8] hover:underline cursor-pointer"
                            >
                              {allChecked ? 'Clear row' : 'Select all'}
                            </button>
                          )}
                        </div>
                        <div className="flex flex-wrap gap-x-5 gap-y-2">
                          {items.map((item) => (
                            <label
                              key={item.id}
                              className={`inline-flex items-center gap-1.5 text-xs ${
                                canEditSelected ? 'cursor-pointer text-slate-700' : 'text-slate-500'
                              }`}
                            >
                              <input
                                type="checkbox"
                                checked={draftPerms.has(item.id)}
                                disabled={!canEditSelected}
                                onChange={() => togglePerm(item.id)}
                                className="rounded border-slate-300"
                              />
                              <span className="font-medium capitalize">{item.action.replace(/_/g, ' ').toLowerCase()}</span>
                            </label>
                          ))}
                        </div>
                      </div>
                    );
                  })}
                </div>
              </>
            )}
          </div>
        </div>
      )}

      <Modal open={createOpen} title="Create Custom Role" onClose={() => setCreateOpen(false)}>
        <form onSubmit={handleCreateRole} className="space-y-4">
          <div className="grid grid-cols-1 sm:grid-cols-3 gap-4">
            <Field label="Role Code" hint={roleAutoCode ? 'Auto from name' : 'Custom code'}>
              <div className="flex gap-1.5">
                <Input
                  value={newRole.code}
                  onChange={(e) => {
                    setRoleAutoCode(false);
                    setNewRole({ ...newRole, code: e.target.value.toUpperCase() });
                  }}
                  placeholder="BRANCH_AUDIT"
                />
                <Button
                  type="button"
                  size="sm"
                  variant="secondary"
                  onClick={() => {
                    setRoleAutoCode(true);
                    setNewRole((prev) => ({
                      ...prev,
                      code: prev.name.trim()
                        ? generateUpperSnakeCode(prev.name, roles.map((r) => r.code))
                        : '',
                    }));
                  }}
                >
                  <RefreshCw className="h-3.5 w-3.5" />
                </Button>
              </div>
            </Field>
            <div className="sm:col-span-2">
              <Field label="Role Name" required>
                <Input
                  value={newRole.name}
                  onChange={(e) => {
                    const name = e.target.value;
                    setNewRole((prev) => ({
                      ...prev,
                      name,
                      code:
                        roleAutoCode && name.trim().length >= 2
                          ? generateUpperSnakeCode(name, roles.map((r) => r.code))
                          : roleAutoCode
                            ? ''
                            : prev.code,
                    }));
                  }}
                  placeholder="Regional Internal Auditor"
                  required
                />
              </Field>
            </div>
          </div>
          <Field label="Description">
            <RichTextEditor
              compact
              value={newRole.description}
              onChange={(html) => setNewRole({ ...newRole, description: html })}
              placeholder="Role responsibilities, approval authority, and segregation-of-duties notes..."
            />
          </Field>
          <div className="flex justify-end gap-2 pt-3 border-t border-slate-200">
            <Button variant="secondary" onClick={() => setCreateOpen(false)}>Cancel</Button>
            <Button type="submit" disabled={saving}>{saving ? 'Creating...' : 'Create Role'}</Button>
          </div>
        </form>
      </Modal>
    </div>
  );
}
