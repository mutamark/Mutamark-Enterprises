import { useEffect, useState } from 'react';
import { Download, Eye, Search } from 'lucide-react';
import { apiRequest, exportToCsv, formatDateEAT } from '../../lib/api.ts';
import type { AuditLogEntry, LoginEvent } from '../../types/erp.ts';
import {
  Button,
  EmptyState,
  Input,
  Modal,
  SectionHeader,
  Select,
  SkeletonRows,
  StatusText,
} from '../ui/Primitives.tsx';

export function AuditLogsView({
  businessId,
  isSuperAdmin,
  onNotify,
}: {
  businessId: string;
  isSuperAdmin: boolean;
  onNotify: (type: 'success' | 'error', message: string) => void;
}) {
  const [tab, setTab] = useState<'audit' | 'logins'>('audit');
  const [logs, setLogs] = useState<AuditLogEntry[]>([]);
  const [loginEvents, setLoginEvents] = useState<LoginEvent[]>([]);
  const [total, setTotal] = useState(0);
  const [loading, setLoading] = useState(true);
  const [search, setSearch] = useState('');
  const [moduleFilter, setModuleFilter] = useState('ALL');
  const [offset, setOffset] = useState(0);
  const [inspect, setInspect] = useState<AuditLogEntry | null>(null);
  const limit = 25;

  const loadLogs = async () => {
    setLoading(true);
    try {
      const qs = new URLSearchParams({
        limit: String(limit),
        offset: String(offset),
        module: moduleFilter,
      });
      if (search.trim()) qs.set('q', search.trim());
      const res = await apiRequest<{ logs: AuditLogEntry[]; total: number }>(
        `/api/v1/businesses/${businessId}/audit-logs?${qs.toString()}`,
      );
      setLogs(res.logs);
      setTotal(res.total);
    } catch (err) {
      onNotify('error', err instanceof Error ? err.message : 'Unable to load audit logs.');
    } finally {
      setLoading(false);
    }
  };

  const loadLogins = async () => {
    setLoading(true);
    try {
      const res = await apiRequest<{ events: LoginEvent[] }>('/api/v1/security/login-history');
      setLoginEvents(res.events);
    } catch (err) {
      onNotify('error', err instanceof Error ? err.message : 'Unable to load login history.');
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    if (tab === 'audit') loadLogs();
    else if (isSuperAdmin) loadLogins();
  }, [businessId, tab, offset, moduleFilter]);

  const handleSearchSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    setOffset(0);
    loadLogs();
  };

  return (
    <div className="space-y-6">
      <SectionHeader
        title="Audit Trail & Security Logs"
        subtitle="Append-only record of administrative actions, permission changes, period locks, and authentication events."
        actions={
          tab === 'audit' ? (
            <Button
              variant="secondary"
              onClick={() =>
                exportToCsv(
                  'mutamark-audit-logs.csv',
                  ['Timestamp (EAT)', 'User', 'Module', 'Action', 'Summary', 'Entity Type', 'Entity ID'],
                  logs.map((l) => [formatDateEAT(l.createdAt), l.userEmail, l.module, l.action, l.summary, l.entityType, l.entityId]),
                )
              }
            >
              <Download className="h-4 w-4" />
              Export Page CSV
            </Button>
          ) : undefined
        }
      />

      {isSuperAdmin && (
        <div className="inline-flex items-center gap-1 p-1 rounded-lg bg-slate-100">
          <button
            type="button"
            onClick={() => setTab('audit')}
            className={`px-3 py-1.5 text-xs font-medium rounded-md transition-colors cursor-pointer ${
              tab === 'audit' ? 'bg-white text-slate-900 shadow-sm' : 'text-slate-600 hover:text-slate-900'
            }`}
          >
            Activity Audit Log
          </button>
          <button
            type="button"
            onClick={() => setTab('logins')}
            className={`px-3 py-1.5 text-xs font-medium rounded-md transition-colors cursor-pointer ${
              tab === 'logins' ? 'bg-white text-slate-900 shadow-sm' : 'text-slate-600 hover:text-slate-900'
            }`}
          >
            Login History
          </button>
        </div>
      )}

      {tab === 'audit' ? (
        <>
          <form onSubmit={handleSearchSubmit} className="flex flex-wrap items-center gap-3">
            <div className="relative flex-1 min-w-[220px] max-w-sm">
              <Search className="h-4 w-4 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2" />
              <Input className="pl-9" value={search} onChange={(e) => setSearch(e.target.value)} placeholder="Search summary, user, or action..." />
            </div>
            <div className="w-44">
              <Select
                value={moduleFilter}
                onChange={(e) => {
                  setOffset(0);
                  setModuleFilter(e.target.value);
                }}
              >
                <option value="ALL">All Modules</option>
                <option value="foundation">Foundation</option>
                <option value="branches">Branches</option>
                <option value="warehouses">Warehouses</option>
                <option value="departments">Departments</option>
                <option value="users">Users</option>
                <option value="roles">Roles</option>
                <option value="tax">Tax Codes</option>
                <option value="fiscal">Fiscal Periods</option>
                <option value="sequences">Sequences</option>
                <option value="settings">Settings</option>
                <option value="security">Security</option>
              </Select>
            </div>
            <Button type="submit" variant="secondary">Apply</Button>
            <span className="text-xs text-slate-500 tabular-nums ml-auto">{total} total entries</span>
          </form>

          {loading ? (
            <SkeletonRows rows={6} cols={5} />
          ) : logs.length === 0 ? (
            <EmptyState title="No audit events match your filters" description="All changes made in Mutamark ERP are recorded automatically." />
          ) : (
            <div className="space-y-3">
              <div className="overflow-x-auto rounded-lg border border-slate-200 bg-white">
                <table className="w-full text-left text-sm">
                  <thead className="bg-slate-50 border-b border-slate-200 text-xs font-semibold text-slate-600">
                    <tr>
                      <th className="px-4 py-3">Timestamp (EAT)</th>
                      <th className="px-4 py-3">User</th>
                      <th className="px-4 py-3">Module</th>
                      <th className="px-4 py-3">Action</th>
                      <th className="px-4 py-3">Summary</th>
                      <th className="px-4 py-3 text-right">Details</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-100">
                    {logs.map((l) => (
                      <tr key={l.id} className="hover:bg-slate-50/70">
                        <td className="px-4 py-3 font-mono text-xs text-slate-500 tabular-nums whitespace-nowrap">{formatDateEAT(l.createdAt)}</td>
                        <td className="px-4 py-3 text-xs text-slate-700">{l.userEmail || 'System'}</td>
                        <td className="px-4 py-3 text-xs text-slate-600 capitalize">{l.module}</td>
                        <td className="px-4 py-3"><StatusText status={l.action} /></td>
                        <td className="px-4 py-3 text-xs text-slate-900 max-w-md truncate">{l.summary}</td>
                        <td className="px-4 py-3 text-right">
                          <Button size="sm" variant="ghost" onClick={() => setInspect(l)}>
                            <Eye className="h-3.5 w-3.5" />
                            Inspect
                          </Button>
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>

              <div className="flex items-center justify-between text-xs text-slate-600">
                <span className="tabular-nums">
                  Showing {offset + 1}–{Math.min(offset + limit, total)} of {total}
                </span>
                <div className="flex gap-2">
                  <Button size="sm" variant="secondary" disabled={offset === 0} onClick={() => setOffset(Math.max(0, offset - limit))}>
                    Previous
                  </Button>
                  <Button size="sm" variant="secondary" disabled={offset + limit >= total} onClick={() => setOffset(offset + limit)}>
                    Next
                  </Button>
                </div>
              </div>
            </div>
          )}
        </>
      ) : loading ? (
        <SkeletonRows rows={6} cols={4} />
      ) : (
        <div className="overflow-x-auto rounded-lg border border-slate-200 bg-white">
          <table className="w-full text-left text-sm">
            <thead className="bg-slate-50 border-b border-slate-200 text-xs font-semibold text-slate-600">
              <tr>
                <th className="px-4 py-3">Timestamp (EAT)</th>
                <th className="px-4 py-3">Email</th>
                <th className="px-4 py-3">Event</th>
                <th className="px-4 py-3">IP Address</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100">
              {loginEvents.map((e) => (
                <tr key={e.id} className="hover:bg-slate-50/70">
                  <td className="px-4 py-3 font-mono text-xs text-slate-500 tabular-nums">{formatDateEAT(e.createdAt)}</td>
                  <td className="px-4 py-3 text-xs text-slate-800">{e.email || '—'}</td>
                  <td className="px-4 py-3"><StatusText status={e.eventType} /></td>
                  <td className="px-4 py-3 font-mono text-xs text-slate-500">{e.ipAddress || '—'}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}

      <Modal open={Boolean(inspect)} title="Audit Event Details" subtitle={inspect ? `${inspect.module} · ${inspect.action} · ${formatDateEAT(inspect.createdAt)}` : ''} onClose={() => setInspect(null)} maxWidth="max-w-2xl">
        {inspect && (
          <div className="space-y-4 text-xs">
            <div className="grid grid-cols-2 gap-4">
              <div><span className="text-slate-500 block">Actor</span><span className="font-medium text-slate-900">{inspect.userEmail || 'System'}</span></div>
              <div><span className="text-slate-500 block">Entity</span><span className="font-mono text-slate-900">{inspect.entityType} {inspect.entityId ? `(${inspect.entityId.slice(0, 8)}…)` : ''}</span></div>
            </div>
            <div>
              <span className="text-slate-500 block mb-1">Summary</span>
              <p className="text-sm text-slate-900">{inspect.summary}</p>
            </div>
            {inspect.beforeData && (
              <div>
                <span className="text-slate-500 block mb-1">Before Snapshot</span>
                <pre className="rounded-lg bg-slate-50 border border-slate-200 p-3 overflow-x-auto font-mono text-[11px] text-slate-700">{JSON.stringify(inspect.beforeData, null, 2)}</pre>
              </div>
            )}
            {inspect.afterData && (
              <div>
                <span className="text-slate-500 block mb-1">After Snapshot</span>
                <pre className="rounded-lg bg-slate-50 border border-slate-200 p-3 overflow-x-auto font-mono text-[11px] text-slate-700">{JSON.stringify(inspect.afterData, null, 2)}</pre>
              </div>
            )}
          </div>
        )}
      </Modal>
    </div>
  );
}
