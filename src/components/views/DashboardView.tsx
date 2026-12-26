import { useEffect, useState } from 'react';
import { ArrowRight, Plus } from 'lucide-react';
import { apiRequest, formatDateEAT } from '../../lib/api.ts';
import type { AuditLogEntry, Business, FiscalYear, NavView } from '../../types/erp.ts';
import { Button, SectionHeader, StatusText } from '../ui/Primitives.tsx';

interface DashboardPayload {
  stats: {
    branches: number;
    warehouses: number;
    departments: number;
    users: number;
    roles: number;
    activeTaxCodes: number;
    openPeriods: number;
  };
  currentFiscalYear: FiscalYear | null;
  recentActivity: AuditLogEntry[];
}

export function DashboardView({
  business,
  isSuperAdmin,
  canCreateBranch,
  onNavigate,
  onOpenNewBusiness,
}: {
  business: Business | null;
  isSuperAdmin: boolean;
  canCreateBranch: boolean;
  onNavigate: (view: NavView) => void;
  onOpenNewBusiness: () => void;
}) {
  const [data, setData] = useState<DashboardPayload | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (!business) {
      setData(null);
      return;
    }
    let active = true;
    setLoading(true);
    setError(null);
    apiRequest<DashboardPayload>(`/api/v1/businesses/${business.id}/dashboard`)
      .then((res) => {
        if (active) setData(res);
      })
      .catch((err) => {
        if (active) setError(err instanceof Error ? err.message : 'Unable to load dashboard.');
      })
      .finally(() => {
        if (active) setLoading(false);
      });
    return () => {
      active = false;
    };
  }, [business?.id]);

  if (!business) {
    return (
      <div className="space-y-8">
        <SectionHeader
          title="Welcome to Mutamark ERP"
          subtitle="Register your first business entity to initialize branches, warehouses, Tanzania tax rules, fiscal periods, and document numbering."
          actions={
            isSuperAdmin ? (
              <Button onClick={onOpenNewBusiness}>
                <Plus className="h-4 w-4" />
                Register Business
              </Button>
            ) : undefined
          }
        />

        <div className="grid grid-cols-1 md:grid-cols-3 gap-6">
          <div className="rounded-lg border border-slate-200 bg-white p-6 space-y-2">
            <h3 className="text-sm font-semibold text-slate-900">1. Business Setup</h3>
            <p className="text-sm text-slate-600 leading-relaxed">
              Capture legal name, TIN, VRN, BRELA registration, TZS base currency, 18% VAT default, and FIFO costing method.
            </p>
          </div>
          <div className="rounded-lg border border-slate-200 bg-white p-6 space-y-2">
            <h3 className="text-sm font-semibold text-slate-900">2. Organizational Structure</h3>
            <p className="text-sm text-slate-600 leading-relaxed">
              Auto-provision Head Office, Main Warehouse, and core departments—ready for additional branches and retail stores.
            </p>
          </div>
          <div className="rounded-lg border border-slate-200 bg-white p-6 space-y-2">
            <h3 className="text-sm font-semibold text-slate-900">3. Access Governance</h3>
            <p className="text-sm text-slate-600 leading-relaxed">
              Invite team members and assign branch, warehouse, or department-scoped permissions across all 11 standard ERP roles.
            </p>
          </div>
        </div>
      </div>
    );
  }

  const metrics: Array<{ label: string; value: number | string; view: NavView; note: string }> = [
    { label: 'Active Branches', value: data?.stats.branches ?? '—', view: 'branches', note: 'Operating locations' },
    { label: 'Warehouses', value: data?.stats.warehouses ?? '—', view: 'warehouses', note: 'Stock custody sites' },
    { label: 'Departments', value: data?.stats.departments ?? '—', view: 'departments', note: 'Cost & approval units' },
    { label: 'Assigned Users', value: data?.stats.users ?? '—', view: 'users', note: 'Scoped access accounts' },
  ];

  const configMetrics: Array<{ label: string; value: number | string; view: NavView; note: string }> = [
    { label: 'Roles Available', value: data?.stats.roles ?? '—', view: 'roles', note: 'System & custom RBAC' },
    { label: 'Active Tax Rules', value: data?.stats.activeTaxCodes ?? '—', view: 'tax', note: `Default ${Number(business.defaultTaxRate).toFixed(0)}% VAT` },
    { label: 'Open Periods', value: data?.stats.openPeriods ?? '—', view: 'fiscal', note: data?.currentFiscalYear?.name ?? 'Current fiscal year' },
    { label: 'Costing Method', value: business.inventoryValuationMethod === 'FIFO' ? 'FIFO' : 'WAC', view: 'settings', note: `${business.baseCurrency} · ${business.timezone}` },
  ];

  const phaseRoadmap = [
    { phase: 'Phase 1', scope: 'Foundation, Multi-Business, RBAC, Tax, Fiscal Periods & Audit', status: 'Active' },
    { phase: 'Phase 2', scope: 'Customers, Suppliers, Products, Variations & Inventory Engine', status: 'Active' },
    { phase: 'Phase 3', scope: 'Procurement, RFQs, POs, GRNs, 3-Way Match & Supplier Payments', status: 'Active' },
    { phase: 'Phase 4', scope: 'Sales, Quotations, Invoices, POS & Cash Registers', status: 'Active' },
    { phase: 'Phase 5', scope: 'Double-Entry Accounting, GL, AR/AP, Bank & Financial Statements', status: 'Active' },
    { phase: 'Phase 6–10', scope: 'HRM/Payroll, Assets, Projects, Approvals, Portals, E-Commerce & BI', status: 'Active' },
  ];

  return (
    <div className="space-y-8">
      <SectionHeader
        title={business.tradingName}
        subtitle={`${business.legalName} · ${business.country} · ${business.baseCurrency} · ${business.timezone}${business.tinNumber ? ` · TIN ${business.tinNumber}` : ''}`}
        actions={
          <>
            <Button variant="secondary" onClick={() => onNavigate('bi')}>
              Executive BI & Readiness
            </Button>
            {canCreateBranch && (
              <Button variant="secondary" onClick={() => onNavigate('branches')}>
                Manage Branches
              </Button>
            )}
            <Button onClick={() => onNavigate('audit')}>
              View Audit Trail
            </Button>
          </>
        }
      />

      {error && (
        <div className="rounded-lg border border-red-200 bg-red-50 px-4 py-3 text-sm text-red-800">{error}</div>
      )}

      {/* Primary KPI Grid */}
      <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-px bg-slate-200 border border-slate-200 rounded-lg overflow-hidden">
        {metrics.map((m) => (
          <button
            key={m.label}
            type="button"
            onClick={() => onNavigate(m.view)}
            className="bg-white p-5 text-left hover:bg-slate-50 transition-colors cursor-pointer group"
          >
            <div className="flex items-center justify-between">
              <span className="text-xs font-medium text-slate-500">{m.label}</span>
              <ArrowRight className="h-3.5 w-3.5 text-slate-300 group-hover:text-slate-600 transition-colors" />
            </div>
            <p className="mt-2 text-3xl font-semibold text-slate-900 tabular-nums">
              {loading ? '—' : m.value}
            </p>
            <p className="mt-1 text-xs text-slate-500">{m.note}</p>
          </button>
        ))}
      </div>

      {/* Secondary Configuration Strip */}
      <div className="grid grid-cols-2 lg:grid-cols-4 gap-6 border-b border-slate-200 pb-6">
        {configMetrics.map((m) => (
          <button
            key={m.label}
            type="button"
            onClick={() => onNavigate(m.view)}
            className="text-left group cursor-pointer"
          >
            <p className="text-xs text-slate-500">{m.label}</p>
            <p className="mt-1 text-lg font-semibold text-slate-900 tabular-nums group-hover:text-[#1d63b8] transition-colors">
              {loading ? '—' : m.value}
            </p>
            <p className="text-xs text-slate-500 mt-0.5 truncate">{m.note}</p>
          </button>
        ))}
      </div>

      {/* Lower Split: Recent Immutable Audit Activity + Implementation Roadmap */}
      <div className="grid grid-cols-1 lg:grid-cols-12 gap-8 items-start">
        <div className="lg:col-span-7 space-y-3">
          <div className="flex items-center justify-between">
            <h2 className="text-base font-semibold text-slate-900">Recent Audit Activity</h2>
            <button
              type="button"
              onClick={() => onNavigate('audit')}
              className="text-xs font-medium text-[#1d63b8] hover:underline cursor-pointer"
            >
              Open full audit log
            </button>
          </div>
          <div className="overflow-hidden rounded-lg border border-slate-200 bg-white">
            {loading ? (
              <div className="p-6 text-sm text-slate-500">Loading recent activity...</div>
            ) : !data || data.recentActivity.length === 0 ? (
              <div className="p-6 text-sm text-slate-500">
                No audit events recorded for this business yet. All administrative actions will appear here automatically.
              </div>
            ) : (
              <div className="divide-y divide-slate-100">
                {data.recentActivity.map((log) => (
                  <div key={log.id} className="px-4 py-3 flex items-start justify-between gap-4 hover:bg-slate-50/70">
                    <div className="min-w-0">
                      <p className="text-sm text-slate-900 truncate">{log.summary}</p>
                      <p className="text-xs text-slate-500 mt-0.5">
                        {log.userEmail || 'System'} · {log.module} · <StatusText status={log.action} />
                      </p>
                    </div>
                    <span className="text-xs font-mono text-slate-400 tabular-nums shrink-0">
                      {formatDateEAT(log.createdAt)}
                    </span>
                  </div>
                ))}
              </div>
            )}
          </div>
        </div>

        <div className="lg:col-span-5 space-y-3">
          <h2 className="text-base font-semibold text-slate-900">SRS Rollout Status</h2>
          <div className="overflow-hidden rounded-lg border border-slate-200 bg-white divide-y divide-slate-100">
            {phaseRoadmap.map((item) => (
              <div key={item.phase} className="px-4 py-3 flex items-start justify-between gap-3">
                <div className="min-w-0">
                  <p className="text-sm font-medium text-slate-900">{item.phase}</p>
                  <p className="text-xs text-slate-500 mt-0.5 leading-snug">{item.scope}</p>
                </div>
                <span
                  className={`text-xs font-semibold shrink-0 ${
                    item.status === 'Active' ? 'text-emerald-700' : 'text-slate-400'
                  }`}
                >
                  {item.status}
                </span>
              </div>
            ))}
          </div>
        </div>
      </div>
    </div>
  );
}
