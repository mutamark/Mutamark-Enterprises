import { useCallback, useEffect, useState } from 'react';
import { Calculator, Check, Download, Eye, Folder, Plus } from 'lucide-react';
import { apiRequest, exportToCsv, formatMoney } from '../../lib/api.ts';
import {
  Button,
  EmptyState,
  Input,
  SectionHeader,
  Select,
  SkeletonRows,
  StatusText,
} from '../ui/Primitives.tsx';
import {
  AssetDetailModal,
  DepreciationRunModal,
  NewAssetModal,
  NewProjectModal,
  NewRepoDocumentModal,
  NewTaskModal,
  NewWarrantyClaimModal,
  NewWarrantyModal,
  ProjectDetailModal,
  RepoDocumentViewerModal,
  TaskDetailModal,
} from './ops/OpsModals.tsx';
import type {
  AssetCategoryItem,
  DocumentFolderItem,
  FixedAssetItem,
  GlAccountOption,
  MaintenanceLogItem,
  OpsSummary,
  ProjectItem,
  RepositoryDocumentItem,
  SimpleOption,
  TaskItem,
  WarrantyClaimItem,
  WarrantyRecordItem,
} from './ops/OpsTypes.ts';

type OpsTab = 'assets' | 'maintenance' | 'projects' | 'tasks' | 'warranties' | 'documents';

export function OperationsPhase7View({
  businessId,
  currency,
  canCreateAsset,
  canEditAsset,
  canApproveAsset,
  canViewDocs,
  canCreateDoc,
  canEditDoc,
  onNotify,
  initialTab = 'assets',
}: {
  businessId: string;
  currency: string;
  canCreateAsset: boolean;
  canEditAsset: boolean;
  canApproveAsset: boolean;
  canViewDocs: boolean;
  canCreateDoc: boolean;
  canEditDoc: boolean;
  onNotify: (t: 'success' | 'error', m: string) => void;
  initialTab?: OpsTab;
}) {
  const [tab, setTab] = useState<OpsTab>(initialTab);
  const [loading, setLoading] = useState(true);
  const [summary, setSummary] = useState<OpsSummary | null>(null);

  const [categories, setCategories] = useState<AssetCategoryItem[]>([]);
  const [assets, setAssets] = useState<FixedAssetItem[]>([]);
  const [maintenance, setMaintenance] = useState<MaintenanceLogItem[]>([]);
  const [projects, setProjects] = useState<ProjectItem[]>([]);
  const [tasks, setTasks] = useState<TaskItem[]>([]);
  const [warranties, setWarranties] = useState<WarrantyRecordItem[]>([]);
  const [claims, setClaims] = useState<WarrantyClaimItem[]>([]);
  const [folders, setFolders] = useState<DocumentFolderItem[]>([]);
  const [repoDocs, setRepoDocs] = useState<RepositoryDocumentItem[]>([]);
  const [selectedFolder, setSelectedFolder] = useState('');
  const [docSearch, setDocSearch] = useState('');

  // Reference pickers
  const [branches, setBranches] = useState<SimpleOption[]>([]);
  const [departments, setDepartments] = useState<SimpleOption[]>([]);
  const [employees, setEmployees] = useState<SimpleOption[]>([]);
  const [contacts, setContacts] = useState<SimpleOption[]>([]);
  const [glAccounts, setGlAccounts] = useState<GlAccountOption[]>([]);

  // Modals
  const [openNewAsset, setOpenNewAsset] = useState(false);
  const [openDepRun, setOpenDepRun] = useState(false);
  const [activeAsset, setActiveAsset] = useState<FixedAssetItem | null>(null);
  const [openNewProject, setOpenNewProject] = useState(false);
  const [activeProject, setActiveProject] = useState<ProjectItem | null>(null);
  const [openNewTask, setOpenNewTask] = useState(false);
  const [activeTask, setActiveTask] = useState<TaskItem | null>(null);
  const [openNewWarranty, setOpenNewWarranty] = useState(false);
  const [claimWarranty, setClaimWarranty] = useState<WarrantyRecordItem | null>(null);
  const [openNewDoc, setOpenNewDoc] = useState(false);
  const [activeDoc, setActiveDoc] = useState<RepositoryDocumentItem | null>(null);

  useEffect(() => {
    setTab(initialTab);
  }, [initialTab]);

  const loadCore = useCallback(async () => {
    setLoading(true);
    try {
      const [sumRes, catRes, assetRes, brRes, deptRes, empRes, conRes, coaRes] = await Promise.all([
        apiRequest<OpsSummary>(`/api/v1/businesses/${businessId}/ops/summary`),
        apiRequest<{ categories: AssetCategoryItem[] }>(`/api/v1/businesses/${businessId}/assets/categories`),
        apiRequest<{ assets: FixedAssetItem[] }>(`/api/v1/businesses/${businessId}/assets`),
        apiRequest<{ branches: Array<{ id: string; name: string }> }>(`/api/v1/businesses/${businessId}/branches`).catch(() => ({ branches: [] })),
        apiRequest<{ departments: Array<{ id: string; name: string }> }>(`/api/v1/businesses/${businessId}/departments`).catch(() => ({ departments: [] })),
        apiRequest<{ employees: Array<{ id: string; employeeCode: string; fullName: string }> }>(`/api/v1/businesses/${businessId}/hrm/employees`).catch(() => ({ employees: [] })),
        apiRequest<{ contacts: Array<{ id: string; name?: string; displayName?: string }> }>(`/api/v1/businesses/${businessId}/contacts`).catch(() => ({ contacts: [] })),
        apiRequest<{ accounts: GlAccountOption[] }>(`/api/v1/businesses/${businessId}/accounting/accounts`).catch(() => ({ accounts: [] })),
      ]);
      setSummary(sumRes);
      setCategories(catRes.categories);
      setAssets(assetRes.assets);
      setBranches(brRes.branches.map((b) => ({ id: b.id, label: b.name })));
      setDepartments(deptRes.departments.map((d) => ({ id: d.id, label: d.name })));
      setEmployees(empRes.employees.map((e) => ({ id: e.id, label: `${e.employeeCode} — ${e.fullName}` })));
      setContacts(conRes.contacts.map((c) => ({ id: c.id, label: c.name ?? c.displayName ?? c.id })));
      setGlAccounts(coaRes.accounts);
    } catch (err) {
      onNotify('error', err instanceof Error ? err.message : 'Unable to load operations data.');
    } finally {
      setLoading(false);
    }
  }, [businessId, onNotify]);

  const loadTab = useCallback(async () => {
    try {
      if (tab === 'maintenance') {
        const res = await apiRequest<{ logs: MaintenanceLogItem[] }>(`/api/v1/businesses/${businessId}/assets/maintenance`);
        setMaintenance(res.logs);
      } else if (tab === 'projects') {
        const res = await apiRequest<{ projects: ProjectItem[] }>(`/api/v1/businesses/${businessId}/projects`);
        setProjects(res.projects);
      } else if (tab === 'tasks') {
        const [tRes, pRes] = await Promise.all([
          apiRequest<{ tasks: TaskItem[] }>(`/api/v1/businesses/${businessId}/tasks`),
          apiRequest<{ projects: ProjectItem[] }>(`/api/v1/businesses/${businessId}/projects`),
        ]);
        setTasks(tRes.tasks);
        setProjects(pRes.projects);
      } else if (tab === 'warranties') {
        const res = await apiRequest<{ warranties: WarrantyRecordItem[]; claims: WarrantyClaimItem[] }>(
          `/api/v1/businesses/${businessId}/warranties`,
        );
        setWarranties(res.warranties);
        setClaims(res.claims);
      } else if (tab === 'documents' && canViewDocs) {
        const qs = new URLSearchParams();
        if (selectedFolder) qs.set('folderId', selectedFolder);
        if (docSearch.trim()) qs.set('q', docSearch.trim());
        const [fRes, dRes] = await Promise.all([
          apiRequest<{ folders: DocumentFolderItem[] }>(`/api/v1/businesses/${businessId}/documents/folders`),
          apiRequest<{ documents: RepositoryDocumentItem[] }>(`/api/v1/businesses/${businessId}/documents${qs.toString() ? `?${qs.toString()}` : ''}`),
        ]);
        setFolders(fRes.folders);
        setRepoDocs(dRes.documents);
      }
    } catch (err) {
      onNotify('error', err instanceof Error ? err.message : 'Unable to load tab records.');
    }
  }, [tab, businessId, selectedFolder, docSearch, canViewDocs, onNotify]);

  useEffect(() => {
    loadCore();
  }, [businessId]); // eslint-disable-line react-hooks/exhaustive-deps

  useEffect(() => {
    if (!loading) loadTab();
  }, [tab, selectedFolder, docSearch, loading, loadTab]);

  const refreshAll = async () => {
    await loadCore();
    await loadTab();
  };

  const resolveClaim = async (claimId: string, resolutionType: 'REPAIR' | 'REPLACE' | 'REJECTED') => {
    try {
      await apiRequest(`/api/v1/businesses/${businessId}/warranties/claims/${claimId}/resolve`, {
        method: 'POST',
        body: JSON.stringify({ resolutionType }),
      });
      onNotify('success', `Claim marked ${resolutionType}.`);
      await refreshAll();
    } catch (err) {
      onNotify('error', err instanceof Error ? err.message : 'Unable to resolve claim.');
    }
  };

  const TABS: Array<{ id: OpsTab; label: string }> = [
    { id: 'assets', label: 'Fixed Assets' },
    { id: 'maintenance', label: 'Maintenance' },
    { id: 'projects', label: 'Projects' },
    { id: 'tasks', label: 'Tasks' },
    { id: 'warranties', label: 'Warranties' },
    ...(canViewDocs ? [{ id: 'documents' as OpsTab, label: 'Document Vault' }] : []),
  ];

  return (
    <div className="space-y-6">
      <SectionHeader
        title="Assets, Projects, Warranties & Documents"
        subtitle="Capital asset register with automated GL depreciation, transfers & maintenance, project budgets & profitability, tasks, warranty claims, and version-controlled document vault."
        actions={
          <div className="flex flex-wrap items-center gap-2 no-print">
            {canApproveAsset && (
              <Button size="sm" variant="secondary" onClick={() => setOpenDepRun(true)}>
                <Calculator className="h-3.5 w-3.5" /> Run Depreciation
              </Button>
            )}
            {canCreateAsset && (
              <Button size="sm" onClick={() => setOpenNewAsset(true)}>
                <Plus className="h-3.5 w-3.5" /> Add Asset
              </Button>
            )}
          </div>
        }
      />

      {/* KPI Strip */}
      <div className="grid grid-cols-2 lg:grid-cols-6 gap-3">
        {[
          { label: 'Active Assets', value: String(summary?.activeAssets ?? 0), sub: 'Capital register' },
          { label: 'Net Book Value', value: formatMoney(summary?.totalNbv, currency), sub: 'Cost less accum. dep.' },
          { label: 'Open Maintenance', value: String(summary?.openMaintenance ?? 0), sub: 'Scheduled / active' },
          { label: 'Active Projects', value: String(summary?.activeProjects ?? 0), sub: 'Planning & active' },
          { label: 'Open Tasks', value: String(summary?.openTasks ?? 0), sub: 'Pending completion' },
          { label: 'Vault Documents', value: String(summary?.activeDocuments ?? 0), sub: `${summary?.openWarrantyClaims ?? 0} warranty claims` },
        ].map((k) => (
          <div key={k.label} className="rounded-lg border border-slate-200 bg-white px-4 py-3">
            <p className="text-[11px] font-medium text-slate-500">{k.label}</p>
            <p className="mt-1 text-sm font-semibold font-mono tabular-nums text-slate-900 truncate">{k.value}</p>
            <p className="mt-0.5 text-[11px] text-slate-400">{k.sub}</p>
          </div>
        ))}
      </div>

      {/* Tabs */}
      <div className="border-b border-slate-200 flex items-center gap-1 overflow-x-auto no-print">
        {TABS.map((t) => (
          <button
            key={t.id}
            type="button"
            onClick={() => setTab(t.id)}
            className={`px-3.5 py-2.5 text-sm font-medium border-b-2 whitespace-nowrap cursor-pointer transition-colors ${
              tab === t.id ? 'border-[#112240] text-[#112240]' : 'border-transparent text-slate-500 hover:text-slate-900'
            }`}
          >
            {t.label}
          </button>
        ))}
      </div>

      {loading ? (
        <SkeletonRows rows={6} cols={5} />
      ) : (
        <>
          {/* FIXED ASSETS */}
          {tab === 'assets' && (
            assets.length === 0 ? (
              <EmptyState
                title="No fixed assets registered yet"
                description="Track buildings, vehicles, plant & machinery, IT equipment, and furniture with automated Straight-Line or Declining-Balance depreciation linked to the General Ledger."
                action={canCreateAsset ? <Button onClick={() => setOpenNewAsset(true)}><Plus className="h-4 w-4" /> Register First Asset</Button> : undefined}
              />
            ) : (
              <div className="rounded-lg border border-slate-200 bg-white overflow-x-auto">
                <div className="px-4 py-3 border-b border-slate-200 flex justify-end">
                  <Button
                    size="sm"
                    variant="secondary"
                    onClick={() =>
                      exportToCsv(
                        'fixed-assets-register.csv',
                        ['Code', 'Name', 'Category', 'Location', 'Custodian', 'Purchase Date', 'Cost', 'Accum. Dep.', 'NBV', 'Status'],
                        assets.map((a) => [a.assetCode, a.name, a.categoryName, a.location ?? '', a.custodianName ?? '', a.purchaseDate, a.purchaseCost, a.accumulatedDepreciation, a.netBookValue, a.status]),
                      )
                    }
                  >
                    <Download className="h-3.5 w-3.5" /> CSV
                  </Button>
                </div>
                <table className="w-full text-sm">
                  <thead className="bg-slate-50 border-b border-slate-200 text-xs text-slate-600">
                    <tr>
                      <th className="px-4 py-2.5 text-left">Code</th>
                      <th className="px-4 py-2.5 text-left">Asset</th>
                      <th className="px-4 py-2.5 text-left">Category</th>
                      <th className="px-4 py-2.5 text-left">Location / Custodian</th>
                      <th className="px-4 py-2.5 text-right">Purchase Cost</th>
                      <th className="px-4 py-2.5 text-right">Net Book Value</th>
                      <th className="px-4 py-2.5 text-left">Status</th>
                      <th className="px-4 py-2.5 text-right">Action</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-100 text-xs">
                    {assets.map((a) => (
                      <tr key={a.id} className="hover:bg-slate-50/60">
                        <td className="px-4 py-2.5 font-mono text-slate-600">{a.assetCode}</td>
                        <td className="px-4 py-2.5 font-medium text-slate-900">{a.name}</td>
                        <td className="px-4 py-2.5 text-slate-600">{a.categoryName}</td>
                        <td className="px-4 py-2.5 text-slate-600">{a.location || '—'}{a.custodianName ? ` · ${a.custodianName}` : ''}</td>
                        <td className="px-4 py-2.5 text-right font-mono tabular-nums">{formatMoney(a.purchaseCost, currency)}</td>
                        <td className="px-4 py-2.5 text-right font-mono font-semibold tabular-nums">{formatMoney(a.netBookValue, currency)}</td>
                        <td className="px-4 py-2.5"><StatusText status={a.status} /></td>
                        <td className="px-4 py-2.5 text-right">
                          <Button size="sm" variant="ghost" onClick={() => setActiveAsset(a)}><Eye className="h-3.5 w-3.5" /> Manage</Button>
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )
          )}

          {/* MAINTENANCE */}
          {tab === 'maintenance' && (
            maintenance.length === 0 ? (
              <EmptyState title="No maintenance logs yet" description="Open any fixed asset under Fixed Assets → Manage to schedule preventive maintenance, inspections, or repairs." />
            ) : (
              <div className="rounded-lg border border-slate-200 bg-white overflow-x-auto">
                <table className="w-full text-xs">
                  <thead className="bg-slate-50 border-b border-slate-200 text-slate-600">
                    <tr>
                      <th className="px-4 py-2.5 text-left">Asset</th>
                      <th className="px-4 py-2.5 text-left">Type</th>
                      <th className="px-4 py-2.5 text-left">Scheduled</th>
                      <th className="px-4 py-2.5 text-left">Vendor</th>
                      <th className="px-4 py-2.5 text-right">Cost</th>
                      <th className="px-4 py-2.5 text-left">Status</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-100">
                    {maintenance.map((m) => (
                      <tr key={m.id}>
                        <td className="px-4 py-2.5 font-medium text-slate-900">{m.assetCode} — {m.assetName}</td>
                        <td className="px-4 py-2.5 text-slate-600">{m.maintenanceType}</td>
                        <td className="px-4 py-2.5 font-mono">{m.scheduledDate}</td>
                        <td className="px-4 py-2.5 text-slate-600">{m.vendorName || '—'}</td>
                        <td className="px-4 py-2.5 text-right font-mono tabular-nums">{formatMoney(m.cost, currency)}</td>
                        <td className="px-4 py-2.5"><StatusText status={m.status} /></td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )
          )}

          {/* PROJECTS */}
          {tab === 'projects' && (
            <div className="space-y-4">
              {canCreateAsset && (
                <div className="flex justify-end">
                  <Button size="sm" onClick={() => setOpenNewProject(true)}><Plus className="h-3.5 w-3.5" /> New Project</Button>
                </div>
              )}
              {projects.length === 0 ? (
                <EmptyState title="No projects yet" description="Create client or internal projects to manage budgets, milestones, revenue, expenses, and live profitability." />
              ) : (
                <div className="rounded-lg border border-slate-200 bg-white overflow-x-auto">
                  <table className="w-full text-xs">
                    <thead className="bg-slate-50 border-b border-slate-200 text-slate-600">
                      <tr>
                        <th className="px-4 py-2.5 text-left">Code</th>
                        <th className="px-4 py-2.5 text-left">Project</th>
                        <th className="px-4 py-2.5 text-left">Client / Manager</th>
                        <th className="px-4 py-2.5 text-right">Budget</th>
                        <th className="px-4 py-2.5 text-right">Actual Cost</th>
                        <th className="px-4 py-2.5 text-right">Revenue</th>
                        <th className="px-4 py-2.5 text-right">Profit</th>
                        <th className="px-4 py-2.5 text-left">Status</th>
                        <th className="px-4 py-2.5 text-right">Open</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-slate-100">
                      {projects.map((p) => (
                        <tr key={p.id}>
                          <td className="px-4 py-2.5 font-mono text-slate-600">{p.projectCode}</td>
                          <td className="px-4 py-2.5 font-medium text-slate-900">{p.name}</td>
                          <td className="px-4 py-2.5 text-slate-600">{p.clientName || 'Internal'}{p.managerName ? ` · ${p.managerName}` : ''}</td>
                          <td className="px-4 py-2.5 text-right font-mono tabular-nums">{formatMoney(p.budgetAmount, currency)}</td>
                          <td className="px-4 py-2.5 text-right font-mono tabular-nums">{formatMoney(p.actualCost, currency)}</td>
                          <td className="px-4 py-2.5 text-right font-mono tabular-nums">{formatMoney(p.recognizedRevenue, currency)}</td>
                          <td className={`px-4 py-2.5 text-right font-mono font-semibold tabular-nums ${Number(p.profit) < 0 ? 'text-red-700' : 'text-emerald-700'}`}>{formatMoney(p.profit, currency)}</td>
                          <td className="px-4 py-2.5"><StatusText status={p.status} /></td>
                          <td className="px-4 py-2.5 text-right"><Button size="sm" variant="ghost" onClick={() => setActiveProject(p)}>Details</Button></td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              )}
            </div>
          )}

          {/* TASKS */}
          {tab === 'tasks' && (
            <div className="space-y-4">
              {canCreateAsset && (
                <div className="flex justify-end">
                  <Button size="sm" onClick={() => setOpenNewTask(true)}><Plus className="h-3.5 w-3.5" /> New Task</Button>
                </div>
              )}
              {tasks.length === 0 ? (
                <EmptyState title="No tasks assigned yet" description="Create project or operational tasks with priorities, dependencies, checklists, and comment threads." />
              ) : (
                <div className="rounded-lg border border-slate-200 bg-white overflow-x-auto">
                  <table className="w-full text-xs">
                    <thead className="bg-slate-50 border-b border-slate-200 text-slate-600">
                      <tr>
                        <th className="px-4 py-2.5 text-left">Task #</th>
                        <th className="px-4 py-2.5 text-left">Title</th>
                        <th className="px-4 py-2.5 text-left">Project</th>
                        <th className="px-4 py-2.5 text-left">Assignee</th>
                        <th className="px-4 py-2.5 text-left">Priority</th>
                        <th className="px-4 py-2.5 text-left">Due</th>
                        <th className="px-4 py-2.5 text-left">Status</th>
                        <th className="px-4 py-2.5 text-right">Open</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-slate-100">
                      {tasks.map((t) => (
                        <tr key={t.id}>
                          <td className="px-4 py-2.5 font-mono text-slate-600">{t.taskNumber}</td>
                          <td className="px-4 py-2.5 font-medium text-slate-900">{t.title}</td>
                          <td className="px-4 py-2.5 text-slate-600">{t.projectName || 'General'}</td>
                          <td className="px-4 py-2.5 text-slate-600">{t.assigneeName || 'Unassigned'}</td>
                          <td className="px-4 py-2.5 font-medium text-slate-700">{t.priority}</td>
                          <td className="px-4 py-2.5 font-mono">{t.dueDate || '—'}</td>
                          <td className="px-4 py-2.5"><StatusText status={t.status} /></td>
                          <td className="px-4 py-2.5 text-right"><Button size="sm" variant="ghost" onClick={() => setActiveTask(t)}>Open</Button></td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              )}
            </div>
          )}

          {/* WARRANTIES */}
          {tab === 'warranties' && (
            <div className="space-y-6">
              {canCreateAsset && (
                <div className="flex justify-end">
                  <Button size="sm" onClick={() => setOpenNewWarranty(true)}><Plus className="h-3.5 w-3.5" /> Register Warranty</Button>
                </div>
              )}
              <div className="rounded-lg border border-slate-200 bg-white overflow-x-auto">
                <div className="px-4 py-3 border-b border-slate-200"><h3 className="text-sm font-semibold text-slate-900">Warranty Certificates</h3></div>
                <table className="w-full text-xs">
                  <thead className="bg-slate-50 border-b border-slate-200 text-slate-600">
                    <tr>
                      <th className="px-4 py-2.5 text-left">Warranty #</th>
                      <th className="px-4 py-2.5 text-left">Item</th>
                      <th className="px-4 py-2.5 text-left">Serial #</th>
                      <th className="px-4 py-2.5 text-left">Period</th>
                      <th className="px-4 py-2.5 text-left">Status</th>
                      <th className="px-4 py-2.5 text-right">Claim</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-100">
                    {warranties.length === 0 ? (
                      <tr><td colSpan={6} className="px-4 py-6 text-center text-slate-400">No warranty certificates registered.</td></tr>
                    ) : warranties.map((w) => (
                      <tr key={w.id}>
                        <td className="px-4 py-2.5 font-mono text-slate-600">{w.warrantyNumber}</td>
                        <td className="px-4 py-2.5 font-medium text-slate-900">{w.itemName}</td>
                        <td className="px-4 py-2.5 font-mono">{w.serialNumber || '—'}</td>
                        <td className="px-4 py-2.5 font-mono">{w.startDate} → {w.endDate}</td>
                        <td className="px-4 py-2.5"><StatusText status={w.status} /></td>
                        <td className="px-4 py-2.5 text-right">
                          {canCreateAsset && <Button size="sm" variant="secondary" onClick={() => setClaimWarranty(w)}>Log Claim</Button>}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>

              {claims.length > 0 && (
                <div className="rounded-lg border border-slate-200 bg-white overflow-x-auto">
                  <div className="px-4 py-3 border-b border-slate-200"><h3 className="text-sm font-semibold text-slate-900">Service &amp; Warranty Claims</h3></div>
                  <table className="w-full text-xs">
                    <thead className="bg-slate-50 border-b border-slate-200 text-slate-600">
                      <tr>
                        <th className="px-4 py-2.5 text-left">Claim #</th>
                        <th className="px-4 py-2.5 text-left">Warranty / Item</th>
                        <th className="px-4 py-2.5 text-left">Date</th>
                        <th className="px-4 py-2.5 text-right">Service Cost</th>
                        <th className="px-4 py-2.5 text-left">Status</th>
                        <th className="px-4 py-2.5 text-right">Resolve</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-slate-100">
                      {claims.map((c) => (
                        <tr key={c.id}>
                          <td className="px-4 py-2.5 font-mono text-slate-600">{c.claimNumber}</td>
                          <td className="px-4 py-2.5">{c.warrantyNumber} — {c.itemName}</td>
                          <td className="px-4 py-2.5 font-mono">{c.claimDate}</td>
                          <td className="px-4 py-2.5 text-right font-mono tabular-nums">{formatMoney(c.serviceCost, currency)}</td>
                          <td className="px-4 py-2.5"><StatusText status={c.status} /></td>
                          <td className="px-4 py-2.5 text-right">
                            {canApproveAsset && c.status === 'OPEN' && (
                              <div className="inline-flex gap-1">
                                <Button size="sm" variant="secondary" onClick={() => resolveClaim(c.id, 'REPAIR')}><Check className="h-3 w-3" /> Repair</Button>
                                <Button size="sm" variant="ghost" onClick={() => resolveClaim(c.id, 'REJECTED')}>Reject</Button>
                              </div>
                            )}
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              )}
            </div>
          )}

          {/* CENTRAL DOCUMENT VAULT */}
          {tab === 'documents' && canViewDocs && (
            <div className="space-y-4">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div className="flex flex-wrap items-center gap-2">
                  <Select value={selectedFolder} onChange={(e) => setSelectedFolder(e.target.value)} className="w-52">
                    <option value="">All Folders</option>
                    {folders.map((f) => <option key={f.id} value={f.id}>{f.name}</option>)}
                  </Select>
                  <Input value={docSearch} onChange={(e) => setDocSearch(e.target.value)} placeholder="Search title, #, tags..." className="w-52" />
                </div>
                {canCreateDoc && (
                  <Button size="sm" onClick={() => setOpenNewDoc(true)}><Plus className="h-3.5 w-3.5" /> Add Document</Button>
                )}
              </div>

              <div className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-6 gap-2">
                {folders.map((f) => (
                  <button
                    key={f.id}
                    type="button"
                    onClick={() => setSelectedFolder(selectedFolder === f.id ? '' : f.id)}
                    className={`flex items-center gap-2 rounded-lg border px-3 py-2 text-left text-xs cursor-pointer transition-colors ${
                      selectedFolder === f.id ? 'border-[#112240] bg-slate-100 text-[#112240]' : 'border-slate-200 bg-white text-slate-700 hover:bg-slate-50'
                    }`}
                  >
                    <Folder className="h-3.5 w-3.5 shrink-0" />
                    <span className="truncate font-medium">{f.name}</span>
                  </button>
                ))}
              </div>

              {repoDocs.length === 0 ? (
                <EmptyState title="No documents stored yet" description="Store version-controlled company policies, contracts, tax receipts, title deeds, and project specifications with retention policies." />
              ) : (
                <div className="rounded-lg border border-slate-200 bg-white overflow-x-auto">
                  <table className="w-full text-xs">
                    <thead className="bg-slate-50 border-b border-slate-200 text-slate-600">
                      <tr>
                        <th className="px-4 py-2.5 text-left">Doc #</th>
                        <th className="px-4 py-2.5 text-left">Title</th>
                        <th className="px-4 py-2.5 text-left">Folder</th>
                        <th className="px-4 py-2.5 text-left">Version</th>
                        <th className="px-4 py-2.5 text-left">Access</th>
                        <th className="px-4 py-2.5 text-left">Retention</th>
                        <th className="px-4 py-2.5 text-right">Open</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-slate-100">
                      {repoDocs.map((d) => (
                        <tr key={d.id}>
                          <td className="px-4 py-2.5 font-mono text-slate-600">{d.documentNumber}</td>
                          <td className="px-4 py-2.5 font-medium text-slate-900">{d.title}</td>
                          <td className="px-4 py-2.5 text-slate-600">{d.folderName || 'Root'}</td>
                          <td className="px-4 py-2.5 font-mono">v{d.currentVersion}</td>
                          <td className="px-4 py-2.5 text-slate-600">{d.accessLevel}</td>
                          <td className="px-4 py-2.5 font-mono text-slate-500">{d.retentionUntil || '—'}</td>
                          <td className="px-4 py-2.5 text-right"><Button size="sm" variant="ghost" onClick={() => setActiveDoc(d)}><Eye className="h-3.5 w-3.5" /> View</Button></td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              )}
            </div>
          )}
        </>
      )}

      {/* Modals */}
      <NewAssetModal open={openNewAsset} businessId={businessId} categories={categories} branches={branches} departments={departments} employees={employees} glAccounts={glAccounts} onClose={() => setOpenNewAsset(false)} onSaved={refreshAll} onNotify={onNotify} />
      <DepreciationRunModal open={openDepRun} businessId={businessId} onClose={() => setOpenDepRun(false)} onSaved={refreshAll} onNotify={onNotify} />
      <AssetDetailModal asset={activeAsset} businessId={businessId} currency={currency} branches={branches} departments={departments} employees={employees} glAccounts={glAccounts} canCreate={canCreateAsset} canEdit={canEditAsset} canApprove={canApproveAsset} onClose={() => setActiveAsset(null)} onChanged={refreshAll} onNotify={onNotify} />
      <NewProjectModal open={openNewProject} businessId={businessId} contacts={contacts} employees={employees} onClose={() => setOpenNewProject(false)} onSaved={refreshAll} onNotify={onNotify} />
      <ProjectDetailModal project={activeProject} businessId={businessId} currency={currency} canCreate={canCreateAsset} canEdit={canEditAsset} onClose={() => setActiveProject(null)} onChanged={refreshAll} onNotify={onNotify} />
      <NewTaskModal open={openNewTask} businessId={businessId} projects={projects} employees={employees} existingTasks={tasks} onClose={() => setOpenNewTask(false)} onSaved={refreshAll} onNotify={onNotify} />
      <TaskDetailModal task={activeTask} businessId={businessId} canEdit={canEditAsset} onClose={() => setActiveTask(null)} onChanged={refreshAll} onNotify={onNotify} />
      <NewWarrantyModal open={openNewWarranty} businessId={businessId} contacts={contacts} onClose={() => setOpenNewWarranty(false)} onSaved={refreshAll} onNotify={onNotify} />
      <NewWarrantyClaimModal warranty={claimWarranty} businessId={businessId} onClose={() => setClaimWarranty(null)} onSaved={refreshAll} onNotify={onNotify} />
      <NewRepoDocumentModal open={openNewDoc} businessId={businessId} folders={folders} onClose={() => setOpenNewDoc(false)} onSaved={refreshAll} onNotify={onNotify} />
      <RepoDocumentViewerModal document={activeDoc} businessId={businessId} canEdit={canEditDoc} onClose={() => setActiveDoc(null)} onChanged={refreshAll} onNotify={onNotify} />
    </div>
  );
}
