import { useCallback, useEffect, useState, type ChangeEvent } from 'react';
import {
  Activity,
  BarChart3,
  Bookmark,
  CheckCircle2,
  DatabaseBackup,
  Download,
  FileCheck2,
  Play,
  RefreshCw,
  ShieldAlert,
  ShieldCheck,
  Trash2,
  Upload,
} from 'lucide-react';
import { apiRequest, exportToCsv, formatDateEAT, formatMoney, formatQty } from '../../lib/api.ts';
import { authFetch } from '../../lib/firebase.ts';
import type { Branch } from '../../types/erp.ts';
import { Button, EmptyState, Field, Input, Modal, SectionHeader, Select, Textarea } from '../ui/Primitives.tsx';
import type {
  BackupVerificationRow,
  BiSavedViewRow,
  ExecutiveBiReport,
  MonthlyBiPoint,
  PerformanceBenchmarkRow,
  ProductionReadinessPayload,
  RestoreVerificationResult,
  SecurityAuditRunRow,
} from './phase10/Phase10Types.ts';

type TabId = 'bi' | 'security' | 'performance' | 'backup' | 'readiness';

function StatusLabel({ status }: { status: string }) {
  const norm = status.toUpperCase();
  let cls = 'text-slate-600';
  if (['PASS', 'READY', 'VERIFIED', 'RESTORE_TEST_PASSED'].includes(norm)) {
    cls = 'text-emerald-700';
  } else if (['WARN', 'ATTENTION', 'ACTION_NEEDED'].includes(norm)) {
    cls = 'text-amber-700';
  } else if (['FAIL', 'FAILED'].includes(norm)) {
    cls = 'text-red-700';
  }
  return <span className={`text-xs font-semibold tracking-tight font-mono ${cls}`}>{norm.replace(/_/g, ' ')}</span>;
}

function formatBytes(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes <= 0) return '0 B';
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(2)} MB`;
}

function MonthlyComparisonChart({ series, currency }: { series: MonthlyBiPoint[]; currency: string }) {
  const [hoveredMonth, setHoveredMonth] = useState<MonthlyBiPoint | null>(null);

  if (series.length === 0) {
    return (
      <div className="rounded-lg border border-dashed border-slate-300 bg-slate-50/50 px-6 py-10 text-center text-sm text-slate-500">
        No monthly invoices or expenses fall within this horizon window yet.
      </div>
    );
  }

  const maxVal = Math.max(
    1,
    ...series.flatMap((m) => [m.revenue, m.cogs, m.expenses]),
  );

  const svgWidth = Math.max(560, series.length * 88 + 64);
  const svgHeight = 220;
  const chartBottom = 180;
  const chartTop = 20;
  const chartHeight = chartBottom - chartTop;
  const groupWidth = (svgWidth - 64) / series.length;
  const barWidth = Math.min(18, Math.max(8, (groupWidth - 16) / 3));

  return (
    <div className="space-y-3">
      <div className="flex flex-wrap items-center justify-between gap-2 text-xs text-slate-600">
        <div className="flex items-center gap-5">
          <span className="inline-flex items-center gap-1.5">
            <span className="inline-block h-2.5 w-2.5 bg-[#112240]" />
            Revenue
          </span>
          <span className="inline-flex items-center gap-1.5">
            <span className="inline-block h-2.5 w-2.5 bg-[#1d63b8]" />
            COGS
          </span>
          <span className="inline-flex items-center gap-1.5">
            <span className="inline-block h-2.5 w-2.5 bg-slate-400" />
            Operating Expenses
          </span>
        </div>
        {hoveredMonth && (
          <div className="font-mono text-xs text-slate-800 tabular-nums">
            {hoveredMonth.month}: Rev {formatMoney(hoveredMonth.revenue, currency, 0)} · COGS{' '}
            {formatMoney(hoveredMonth.cogs, currency, 0)} · Exp {formatMoney(hoveredMonth.expenses, currency, 0)}
          </div>
        )}
      </div>

      <div className="overflow-x-auto">
        <svg
          viewBox={`0 0 ${svgWidth} ${svgHeight}`}
          className="w-full min-w-[520px] h-56 select-none"
          role="img"
          aria-label="Monthly Revenue, COGS, and Operating Expenses Comparison"
        >
          {[0, 0.25, 0.5, 0.75, 1].map((pct) => {
            const y = chartBottom - chartHeight * pct;
            return (
              <line
                key={pct}
                x1={28}
                y1={y}
                x2={svgWidth - 16}
                y2={y}
                stroke="#e2e8f0"
                strokeWidth={1}
              />
            );
          })}

          {series.map((pt, idx) => {
            const groupX = 36 + idx * groupWidth;
            const totalBarsW = barWidth * 3 + 8;
            const startX = groupX + Math.max(0, (groupWidth - totalBarsW) / 2);

            const revH = Math.max(2, (pt.revenue / maxVal) * chartHeight);
            const cogsH = Math.max(2, (pt.cogs / maxVal) * chartHeight);
            const expH = Math.max(2, (pt.expenses / maxVal) * chartHeight);

            return (
              <g
                key={pt.month}
                onMouseEnter={() => setHoveredMonth(pt)}
                onMouseLeave={() => setHoveredMonth(null)}
                className="cursor-pointer"
              >
                <rect
                  x={startX}
                  y={chartBottom - revH}
                  width={barWidth}
                  height={pt.revenue > 0 ? revH : 0}
                  fill="#112240"
                  rx={2}
                />
                <rect
                  x={startX + barWidth + 4}
                  y={chartBottom - cogsH}
                  width={barWidth}
                  height={pt.cogs > 0 ? cogsH : 0}
                  fill="#1d63b8"
                  rx={2}
                />
                <rect
                  x={startX + (barWidth + 4) * 2}
                  y={chartBottom - expH}
                  width={barWidth}
                  height={pt.expenses > 0 ? expH : 0}
                  fill="#94a3b8"
                  rx={2}
                />
                <text
                  x={groupX + groupWidth / 2}
                  y={202}
                  textAnchor="middle"
                  className="fill-slate-500 text-[11px] font-mono"
                >
                  {pt.month}
                </text>
              </g>
            );
          })}
        </svg>
      </div>
    </div>
  );
}

export function BiReadinessView({
  businessId,
  currency,
  canManageSettings,
  isSuperAdmin = false,
  onNotify,
}: {
  businessId: string;
  currency: string;
  canManageSettings: boolean;
  isSuperAdmin?: boolean;
  onNotify: (type: 'success' | 'error', msg: string) => void;
}) {
  const [tab, setTab] = useState<TabId>('bi');
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState(false);

  // BI state
  const [days, setDays] = useState(90);
  const [branchId, setBranchId] = useState<string>('');
  const [branches, setBranches] = useState<Branch[]>([]);
  const [biReport, setBiReport] = useState<ExecutiveBiReport | null>(null);
  const [savedViews, setSavedViews] = useState<BiSavedViewRow[]>([]);
  const [saveViewOpen, setSaveViewOpen] = useState(false);
  const [viewForm, setViewForm] = useState({
    name: '',
    reportType: 'EXECUTIVE_SUMMARY' as BiSavedViewRow['reportType'],
  });

  // Security Audit state
  const [auditRuns, setAuditRuns] = useState<SecurityAuditRunRow[]>([]);
  const [selectedRunId, setSelectedRunId] = useState<string | null>(null);

  // Performance state
  const [perfSnapshots, setPerfSnapshots] = useState<PerformanceBenchmarkRow[]>([]);

  // Backup & Restore state
  const [backups, setBackups] = useState<BackupVerificationRow[]>([]);
  const [backupScope, setBackupScope] = useState<'BUSINESS_FULL' | 'ACCOUNTING_ONLY' | 'INVENTORY_MASTER'>(
    'BUSINESS_FULL',
  );
  const [backupNotes, setBackupNotes] = useState('');
  const [restoreJsonText, setRestoreJsonText] = useState('');
  const [restoreResult, setRestoreResult] = useState<RestoreVerificationResult | null>(null);

  // Production Readiness state
  const [readiness, setReadiness] = useState<ProductionReadinessPayload | null>(null);

  const loadBi = useCallback(async () => {
    const query = new URLSearchParams({ days: String(days) });
    if (branchId) query.set('branchId', branchId);
    const [repRes, viewsRes] = await Promise.all([
      apiRequest<ExecutiveBiReport>(`/api/v1/businesses/${businessId}/bi/executive?${query.toString()}`),
      apiRequest<{ savedViews: BiSavedViewRow[] }>(`/api/v1/businesses/${businessId}/bi/saved-views`),
    ]);
    setBiReport(repRes);
    setSavedViews(viewsRes.savedViews);
  }, [businessId, days, branchId]);

  const loadOperationsPanels = useCallback(async () => {
    const [brRes, audRes, perfRes, bkpRes, readyRes] = await Promise.all([
      apiRequest<{ branches: Branch[] }>(`/api/v1/businesses/${businessId}/branches`),
      apiRequest<{ runs: SecurityAuditRunRow[] }>(`/api/v1/businesses/${businessId}/security-audit/runs`),
      apiRequest<{ snapshots: PerformanceBenchmarkRow[] }>(
        `/api/v1/businesses/${businessId}/performance/snapshots`,
      ),
      apiRequest<{ backups: BackupVerificationRow[] }>(`/api/v1/businesses/${businessId}/backups`),
      apiRequest<ProductionReadinessPayload>(`/api/v1/businesses/${businessId}/production-readiness`),
    ]);
    setBranches(brRes.branches);
    setAuditRuns(audRes.runs);
    setSelectedRunId((prev) => prev || audRes.runs[0]?.id || null);
    setPerfSnapshots(perfRes.snapshots);
    setBackups(bkpRes.backups);
    setReadiness(readyRes);
  }, [businessId]);

  useEffect(() => {
    let active = true;
    setLoading(true);
    Promise.all([loadBi(), loadOperationsPanels()])
      .catch((err) => {
        if (active) onNotify('error', err instanceof Error ? err.message : 'Unable to load Phase 10 analytics.');
      })
      .finally(() => {
        if (active) setLoading(false);
      });
    return () => {
      active = false;
    };
  }, [loadBi, loadOperationsPanels, onNotify]);

  const handleSaveView = async () => {
    if (!viewForm.name.trim()) {
      onNotify('error', 'Enter a name for this BI view.');
      return;
    }
    setBusy(true);
    try {
      await apiRequest(`/api/v1/businesses/${businessId}/bi/saved-views`, {
        method: 'POST',
        body: JSON.stringify({
          name: viewForm.name.trim(),
          reportType: viewForm.reportType,
          dateRangeDays: days,
          branchId: branchId || null,
        }),
      });
      setSaveViewOpen(false);
      setViewForm({ name: '', reportType: 'EXECUTIVE_SUMMARY' });
      await loadBi();
      onNotify('success', 'Saved BI view configuration.');
    } catch (err) {
      onNotify('error', err instanceof Error ? err.message : 'Failed to save view.');
    } finally {
      setBusy(false);
    }
  };

  const handleDeleteSavedView = async (id: string) => {
    setBusy(true);
    try {
      await apiRequest(`/api/v1/businesses/${businessId}/bi/saved-views/${id}`, { method: 'DELETE' });
      await loadBi();
      onNotify('success', 'Removed saved BI view.');
    } catch (err) {
      onNotify('error', err instanceof Error ? err.message : 'Failed to remove saved view.');
    } finally {
      setBusy(false);
    }
  };

  const handleExportBiCsv = () => {
    if (!biReport) return;
    const headers = ['Month', 'Revenue', 'COGS', 'Operating Expenses', 'Purchases'];
    const rows = biReport.monthlySeries.map((m) => [m.month, m.revenue, m.cogs, m.expenses, m.purchases]);
    exportToCsv(`mutamark-bi-${days}d.csv`, headers, rows);
    onNotify('success', 'Downloaded Executive BI monthly CSV.');
  };

  const handleRunSecurityAudit = async () => {
    setBusy(true);
    try {
      const res = await apiRequest<{ run: SecurityAuditRunRow }>(
        `/api/v1/businesses/${businessId}/security-audit/run`,
        { method: 'POST' },
      );
      await loadOperationsPanels();
      setSelectedRunId(res.run.id);
      onNotify(
        res.run.checksFail > 0 ? 'error' : 'success',
        `Security audit ${res.run.auditNumber} completed: ${res.run.checksPassed}/${res.run.checksTotal} passed.`,
      );
    } catch (err) {
      onNotify('error', err instanceof Error ? err.message : 'Failed to run security audit.');
    } finally {
      setBusy(false);
    }
  };

  const handleMeasurePerformance = async () => {
    setBusy(true);
    try {
      const res = await apiRequest<{ snapshot: PerformanceBenchmarkRow }>(
        `/api/v1/businesses/${businessId}/performance/measure`,
        { method: 'POST' },
      );
      await loadOperationsPanels();
      onNotify(
        'success',
        `Measured DB latency ${res.snapshot.dbLatencyMs}ms (${res.snapshot.indexHitRatio}% cache hit ratio).`,
      );
    } catch (err) {
      onNotify('error', err instanceof Error ? err.message : 'Failed to measure PostgreSQL performance.');
    } finally {
      setBusy(false);
    }
  };

  const handleExportBackup = async () => {
    setBusy(true);
    try {
      const res = await apiRequest<{
        backup: BackupVerificationRow;
        archive: Record<string, unknown>;
      }>(`/api/v1/businesses/${businessId}/backups/export`, {
        method: 'POST',
        body: JSON.stringify({
          scope: backupScope,
          notes: backupNotes.trim() || null,
        }),
      });
      const blob = new Blob([JSON.stringify(res.archive, null, 2)], { type: 'application/json' });
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = `${res.backup.backupCode.toLowerCase()}.json`;
      document.body.appendChild(a);
      a.click();
      a.remove();
      URL.revokeObjectURL(url);

      setBackupNotes('');
      await loadOperationsPanels();
      onNotify(
        'success',
        `Exported verified backup ${res.backup.backupCode} (${res.backup.recordCount} records).`,
      );
    } catch (err) {
      onNotify('error', err instanceof Error ? err.message : 'Backup export failed.');
    } finally {
      setBusy(false);
    }
  };

  const handleVerifyStoredBackup = async (backupId: string) => {
    setBusy(true);
    try {
      const res = await apiRequest<{
        verification: RestoreVerificationResult;
        updatedRecord: BackupVerificationRow | null;
      }>(`/api/v1/businesses/${businessId}/backups/verify-restore`, {
        method: 'POST',
        body: JSON.stringify({ backupId }),
      });
      setRestoreResult(res.verification);
      await loadOperationsPanels();
      onNotify(
        res.verification.valid ? 'success' : 'error',
        res.verification.valid
          ? 'Dry-run restore integrity check passed.'
          : `Restore verification reported ${res.verification.issues.length} issue(s).`,
      );
    } catch (err) {
      onNotify('error', err instanceof Error ? err.message : 'Restore verification failed.');
    } finally {
      setBusy(false);
    }
  };

  const handleVerifyUploadedArchive = async () => {
    if (!restoreJsonText.trim()) {
      onNotify('error', 'Upload or paste a backup JSON archive first.');
      return;
    }
    let parsed: Record<string, unknown>;
    try {
      parsed = JSON.parse(restoreJsonText) as Record<string, unknown>;
    } catch {
      onNotify('error', 'Invalid JSON format in restore payload.');
      return;
    }
    setBusy(true);
    try {
      const res = await apiRequest<{
        verification: RestoreVerificationResult;
        updatedRecord: BackupVerificationRow | null;
      }>(`/api/v1/businesses/${businessId}/backups/verify-restore`, {
        method: 'POST',
        body: JSON.stringify({ archive: parsed }),
      });
      setRestoreResult(res.verification);
      await loadOperationsPanels();
      onNotify(
        res.verification.valid ? 'success' : 'error',
        res.verification.valid
          ? `Archive verified: SHA-256 matched across ${res.verification.recordCount} records.`
          : 'Archive verification failed checksum or schema check.',
      );
    } catch (err) {
      onNotify('error', err instanceof Error ? err.message : 'Archive verification failed.');
    } finally {
      setBusy(false);
    }
  };

  const handleBackupFileSelect = (e: ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;
    const reader = new FileReader();
    reader.onload = () => {
      if (typeof reader.result === 'string') {
        setRestoreJsonText(reader.result);
      }
    };
    reader.readAsText(file);
  };

  const handleDownloadCodeDbZip = async () => {
    setBusy(true);
    try {
      const res = await authFetch(`/api/v1/businesses/${businessId}/backups/code-db-package`);
      if (!res.ok) {
        const errData = (await res.json().catch(() => null)) as { error?: string } | null;
        throw new Error(errData?.error || `Failed to build Code + Database ZIP (${res.status}).`);
      }
      const disposition = res.headers.get('content-disposition') || '';
      const match = disposition.match(/filename="([^"]+)"/);
      const zipName = match?.[1] || 'mutamark-erp-code-and-db.zip';
      const blob = await res.blob();
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = zipName;
      document.body.appendChild(a);
      a.click();
      a.remove();
      URL.revokeObjectURL(url);
      onNotify('success', `Downloaded ${zipName} (${formatBytes(blob.size)}).`);
    } catch (err) {
      onNotify('error', err instanceof Error ? err.message : 'Unable to download Code + Database ZIP.');
    } finally {
      setBusy(false);
    }
  };

  const selectedRun = auditRuns.find((r) => r.id === selectedRunId) ?? auditRuns[0] ?? null;
  const latestPerf = perfSnapshots[0] ?? null;

  const tabs: Array<{ id: TabId; label: string; icon: typeof BarChart3 }> = [
    { id: 'bi', label: 'Executive BI', icon: BarChart3 },
    { id: 'security', label: 'Security Audit', icon: ShieldCheck },
    { id: 'performance', label: 'DB Performance', icon: Activity },
    { id: 'backup', label: 'Backup & Restore', icon: DatabaseBackup },
    { id: 'readiness', label: 'Production Readiness', icon: FileCheck2 },
  ];

  return (
    <div className="space-y-6">
      <SectionHeader
        title="BI, Security & Production Readiness"
        subtitle="Real-time cross-module profitability, automated internal control audits, PostgreSQL health telemetry, SHA-256 backup verification, and deployment readiness."
        actions={
          <Button
            variant="secondary"
            size="sm"
            disabled={loading || busy}
            onClick={() => {
              setLoading(true);
              Promise.all([loadBi(), loadOperationsPanels()]).finally(() => setLoading(false));
            }}
          >
            <RefreshCw className="h-3.5 w-3.5" />
            Refresh All
          </Button>
        }
      />

      {/* Tab Navigation */}
      <div className="flex flex-wrap gap-1 border-b border-slate-200">
        {tabs.map((t) => {
          const Icon = t.icon;
          const active = tab === t.id;
          return (
            <button
              key={t.id}
              type="button"
              onClick={() => setTab(t.id)}
              className={`inline-flex items-center gap-2 px-4 py-2.5 text-sm font-medium border-b-2 transition-colors cursor-pointer ${
                active
                  ? 'border-[#112240] text-[#112240]'
                  : 'border-transparent text-slate-500 hover:text-slate-800'
              }`}
            >
              <Icon className="h-4 w-4" />
              {t.label}
            </button>
          );
        })}
      </div>

      {/* TAB 1: EXECUTIVE BI */}
      {tab === 'bi' && (
        <div className="space-y-6">
          {/* Controls Bar */}
          <div className="rounded-lg border border-slate-200 bg-white p-4 flex flex-wrap items-end justify-between gap-4">
            <div className="flex flex-wrap items-end gap-3">
              <div className="w-40">
                <Field label="Reporting Window">
                  <Select value={days} onChange={(e) => setDays(Number(e.target.value))}>
                    <option value={30}>Last 30 days</option>
                    <option value={90}>Last 90 days</option>
                    <option value={180}>Last 180 days</option>
                    <option value={365}>Last 365 days</option>
                  </Select>
                </Field>
              </div>
              <div className="w-52">
                <Field label="Branch Scope">
                  <Select value={branchId} onChange={(e) => setBranchId(e.target.value)}>
                    <option value="">All Branches</option>
                    {branches.map((br) => (
                      <option key={br.id} value={br.id}>
                        {br.code} · {br.name}
                      </option>
                    ))}
                  </Select>
                </Field>
              </div>
            </div>

            <div className="flex flex-wrap items-center gap-2">
              <Button variant="secondary" size="sm" onClick={() => setSaveViewOpen(true)}>
                <Bookmark className="h-3.5 w-3.5" />
                Save View
              </Button>
              <Button variant="secondary" size="sm" disabled={!biReport} onClick={handleExportBiCsv}>
                <Download className="h-3.5 w-3.5" />
                Export BI CSV
              </Button>
            </div>
          </div>

          {/* Saved Views Strip */}
          {savedViews.length > 0 && (
            <div className="rounded-lg border border-slate-200 bg-white px-4 py-3 flex flex-wrap items-center gap-3">
              <span className="text-xs font-semibold text-slate-500">Saved Views:</span>
              {savedViews.map((sv) => (
                <div
                  key={sv.id}
                  className="inline-flex items-center gap-2 rounded border border-slate-200 bg-slate-50 px-2.5 py-1 text-xs"
                >
                  <button
                    type="button"
                    onClick={() => {
                      setDays(sv.dateRangeDays);
                      setBranchId(sv.branchId || '');
                    }}
                    className="font-medium text-slate-800 hover:text-[#1d63b8] cursor-pointer"
                  >
                    {sv.name} ({sv.dateRangeDays}d)
                  </button>
                  <button
                    type="button"
                    aria-label={`Delete saved view ${sv.name}`}
                    onClick={() => handleDeleteSavedView(sv.id)}
                    className="text-slate-400 hover:text-red-600 cursor-pointer"
                  >
                    <Trash2 className="h-3 w-3" />
                  </button>
                </div>
              ))}
            </div>
          )}

          {biReport && (
            <>
              {/* Primary Financial KPI Grid */}
              <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-px bg-slate-200 border border-slate-200 rounded-lg overflow-hidden">
                <div className="bg-white p-5">
                  <p className="text-xs font-medium text-slate-500">Total Revenue ({biReport.days}d)</p>
                  <p className="mt-2 text-2xl font-semibold text-slate-900 font-mono tabular-nums">
                    {formatMoney(biReport.kpis.totalRevenue, currency)}
                  </p>
                  <p className="mt-1 text-xs text-slate-500 font-mono tabular-nums">
                    POS {formatMoney(biReport.kpis.posRevenue, currency, 0)} · Web{' '}
                    {formatMoney(biReport.kpis.onlineRevenue, currency, 0)}
                  </p>
                </div>

                <div className="bg-white p-5">
                  <p className="text-xs font-medium text-slate-500">Gross Profit & Margin</p>
                  <p className="mt-2 text-2xl font-semibold text-slate-900 font-mono tabular-nums">
                    {formatMoney(biReport.kpis.grossProfit, currency)}
                  </p>
                  <p className="mt-1 text-xs text-emerald-700 font-mono tabular-nums font-medium">
                    Margin {biReport.kpis.grossMarginPct}% · COGS {formatMoney(biReport.kpis.cogsTotal, currency, 0)}
                  </p>
                </div>

                <div className="bg-white p-5">
                  <p className="text-xs font-medium text-slate-500">Operating Expenses & Payroll</p>
                  <p className="mt-2 text-2xl font-semibold text-slate-900 font-mono tabular-nums">
                    {formatMoney(
                      Number(biReport.kpis.expenseTotal) + Number(biReport.kpis.payrollGrossTotal),
                      currency,
                    )}
                  </p>
                  <p className="mt-1 text-xs text-slate-500 font-mono tabular-nums">
                    OpEx {formatMoney(biReport.kpis.expenseTotal, currency, 0)} · Payroll{' '}
                    {formatMoney(biReport.kpis.payrollGrossTotal, currency, 0)}
                  </p>
                </div>

                <div className="bg-white p-5">
                  <p className="text-xs font-medium text-slate-500">Net Operating Profit</p>
                  <p
                    className={`mt-2 text-2xl font-semibold font-mono tabular-nums ${
                      Number(biReport.kpis.netOperatingProfit) < 0 ? 'text-red-700' : 'text-slate-900'
                    }`}
                  >
                    {formatMoney(biReport.kpis.netOperatingProfit, currency)}
                  </p>
                  <p className="mt-1 text-xs text-slate-500 font-mono tabular-nums">
                    Output VAT {formatMoney(biReport.kpis.vatOutput, currency, 0)}
                  </p>
                </div>
              </div>

              {/* Working Capital & Operational Strip */}
              <div className="grid grid-cols-2 lg:grid-cols-4 gap-4">
                <div className="rounded-lg border border-slate-200 bg-white p-4">
                  <p className="text-xs text-slate-500">Accounts Receivable (Open)</p>
                  <p className="mt-1 text-lg font-semibold text-slate-900 font-mono tabular-nums">
                    {formatMoney(biReport.kpis.arBalance, currency)}
                  </p>
                  <p className="text-xs text-slate-500 mt-0.5 font-mono tabular-nums">
                    {biReport.kpis.overdueArCount} overdue customer invoice(s)
                  </p>
                </div>
                <div className="rounded-lg border border-slate-200 bg-white p-4">
                  <p className="text-xs text-slate-500">Accounts Payable (Open)</p>
                  <p className="mt-1 text-lg font-semibold text-slate-900 font-mono tabular-nums">
                    {formatMoney(biReport.kpis.apBalance, currency)}
                  </p>
                  <p className="text-xs text-slate-500 mt-0.5 font-mono tabular-nums">
                    {biReport.kpis.overdueApCount} overdue supplier bill(s)
                  </p>
                </div>
                <div className="rounded-lg border border-slate-200 bg-white p-4">
                  <p className="text-xs text-slate-500">Inventory Valuation</p>
                  <p className="mt-1 text-lg font-semibold text-slate-900 font-mono tabular-nums">
                    {formatMoney(biReport.kpis.inventoryValuation, currency)}
                  </p>
                  <p className="text-xs text-amber-700 mt-0.5 font-mono tabular-nums">
                    {biReport.kpis.lowStockCount} SKU(s) at or below reorder level
                  </p>
                </div>
                <div className="rounded-lg border border-slate-200 bg-white p-4">
                  <p className="text-xs text-slate-500">Assets NBV & Workforce</p>
                  <p className="mt-1 text-lg font-semibold text-slate-900 font-mono tabular-nums">
                    {formatMoney(biReport.kpis.assetsNetBookValue, currency)}
                  </p>
                  <p className="text-xs text-slate-500 mt-0.5 font-mono tabular-nums">
                    {biReport.kpis.activeEmployees} active staff · {biReport.kpis.activeProjects} projects ·{' '}
                    {biReport.kpis.pendingApprovals} pending approvals
                  </p>
                </div>
              </div>

              {/* Monthly Chart */}
              <div className="rounded-lg border border-slate-200 bg-white p-5 space-y-4">
                <div>
                  <h3 className="text-base font-semibold text-slate-900">Monthly Revenue, COGS & Expense Trend</h3>
                  <p className="text-xs text-slate-500">
                    Derived live from posted sales invoices, storefront orders, FIFO/WAC COGS, and approved expenses.
                  </p>
                </div>
                <MonthlyComparisonChart series={biReport.monthlySeries} currency={currency} />
              </div>

              {/* Branch Performance + Top Products + Low Stock */}
              <div className="grid grid-cols-1 lg:grid-cols-12 gap-6">
                <div className="lg:col-span-12 rounded-lg border border-slate-200 bg-white overflow-hidden">
                  <div className="px-5 py-3.5 border-b border-slate-200">
                    <h3 className="text-sm font-semibold text-slate-900">Branch Performance Breakdown</h3>
                  </div>
                  <div className="overflow-x-auto">
                    <table className="w-full text-left text-xs">
                      <thead className="bg-slate-50 text-slate-500 border-b border-slate-200">
                        <tr>
                          <th className="px-4 py-2.5 font-medium">Branch</th>
                          <th className="px-4 py-2.5 font-medium">Type</th>
                          <th className="px-4 py-2.5 font-medium text-right">Warehouses</th>
                          <th className="px-4 py-2.5 font-medium text-right">Invoices</th>
                          <th className="px-4 py-2.5 font-medium text-right">Revenue</th>
                          <th className="px-4 py-2.5 font-medium text-right">Expenses</th>
                          <th className="px-4 py-2.5 font-medium text-right">Net Contribution</th>
                        </tr>
                      </thead>
                      <tbody className="divide-y divide-slate-100">
                        {biReport.branchPerformance.map((br) => (
                          <tr key={br.branchId} className="hover:bg-slate-50">
                            <td className="px-4 py-2.5 font-medium text-slate-900">
                              <span className="font-mono text-slate-500 mr-1.5">{br.code}</span>
                              {br.name}
                            </td>
                            <td className="px-4 py-2.5 text-slate-600">{br.branchType.replace(/_/g, ' ')}</td>
                            <td className="px-4 py-2.5 text-right font-mono tabular-nums">{br.warehouses}</td>
                            <td className="px-4 py-2.5 text-right font-mono tabular-nums">{br.invoiceCount}</td>
                            <td className="px-4 py-2.5 text-right font-mono tabular-nums">
                              {formatMoney(br.revenue, currency)}
                            </td>
                            <td className="px-4 py-2.5 text-right font-mono tabular-nums">
                              {formatMoney(br.expenses, currency)}
                            </td>
                            <td className="px-4 py-2.5 text-right font-mono tabular-nums font-semibold text-slate-900">
                              {formatMoney(br.netContribution, currency)}
                            </td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                </div>

                <div className="lg:col-span-6 rounded-lg border border-slate-200 bg-white overflow-hidden">
                  <div className="px-5 py-3.5 border-b border-slate-200">
                    <h3 className="text-sm font-semibold text-slate-900">Top Selling Products</h3>
                  </div>
                  {biReport.topProducts.length === 0 ? (
                    <div className="p-6 text-xs text-slate-500">No invoiced product sales in this window.</div>
                  ) : (
                    <table className="w-full text-left text-xs">
                      <thead className="bg-slate-50 text-slate-500 border-b border-slate-200">
                        <tr>
                          <th className="px-4 py-2 font-medium">SKU / Product</th>
                          <th className="px-4 py-2 font-medium text-right">Qty Sold</th>
                          <th className="px-4 py-2 font-medium text-right">Revenue</th>
                        </tr>
                      </thead>
                      <tbody className="divide-y divide-slate-100">
                        {biReport.topProducts.map((p) => (
                          <tr key={p.sku}>
                            <td className="px-4 py-2.5">
                              <span className="font-mono text-slate-500 mr-1.5">{p.sku}</span>
                              <span className="font-medium text-slate-900">{p.name}</span>
                            </td>
                            <td className="px-4 py-2.5 text-right font-mono tabular-nums">{formatQty(p.qtySold)}</td>
                            <td className="px-4 py-2.5 text-right font-mono tabular-nums font-medium">
                              {formatMoney(p.revenue, currency)}
                            </td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  )}
                </div>

                <div className="lg:col-span-6 rounded-lg border border-slate-200 bg-white overflow-hidden">
                  <div className="px-5 py-3.5 border-b border-slate-200">
                    <h3 className="text-sm font-semibold text-slate-900">Low-Stock Reorder Watchlist</h3>
                  </div>
                  {biReport.lowStockItems.length === 0 ? (
                    <div className="p-6 text-xs text-slate-500">All tracked SKUs are currently above reorder thresholds.</div>
                  ) : (
                    <table className="w-full text-left text-xs">
                      <thead className="bg-slate-50 text-slate-500 border-b border-slate-200">
                        <tr>
                          <th className="px-4 py-2 font-medium">SKU / Item</th>
                          <th className="px-4 py-2 font-medium text-right">On Hand</th>
                          <th className="px-4 py-2 font-medium text-right">Reorder At</th>
                        </tr>
                      </thead>
                      <tbody className="divide-y divide-slate-100">
                        {biReport.lowStockItems.map((item) => (
                          <tr key={item.sku}>
                            <td className="px-4 py-2.5">
                              <span className="font-mono text-slate-500 mr-1.5">{item.sku}</span>
                              <span className="font-medium text-slate-900">{item.name}</span>
                            </td>
                            <td className="px-4 py-2.5 text-right font-mono tabular-nums text-red-700 font-semibold">
                              {item.qtyOnHand}
                            </td>
                            <td className="px-4 py-2.5 text-right font-mono tabular-nums text-slate-600">
                              {item.reorderLevel}
                            </td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  )}
                </div>
              </div>
            </>
          )}
        </div>
      )}

      {/* TAB 2: SECURITY AUDIT */}
      {tab === 'security' && (
        <div className="space-y-6">
          <div className="rounded-lg border border-slate-200 bg-white p-5 flex flex-wrap items-center justify-between gap-4">
            <div>
              <h3 className="text-base font-semibold text-slate-900">Automated Security & Ledger Integrity Suite</h3>
              <p className="text-xs text-slate-500 mt-0.5">
                Inspects 10 live controls: Maker-Checker, Negative Stock protection, Double-Entry GL balance, Open Fiscal Periods, 24h Denied Logins, RBAC scoping, HTTPS Webhooks, Environment Secrets, Digital Signatures, and Supplier Bank Dual-Control.
              </p>
            </div>
            <Button onClick={handleRunSecurityAudit} disabled={busy}>
              <Play className="h-4 w-4" />
              Run Security & Integrity Audit
            </Button>
          </div>

          {!selectedRun ? (
            <EmptyState
              title="No Security Audit Runs Yet"
              description="Execute your first automated 10-point internal control and cryptographic integrity verification."
              action={
                <Button onClick={handleRunSecurityAudit} disabled={busy}>
                  <ShieldCheck className="h-4 w-4" />
                  Run First Audit
                </Button>
              }
            />
          ) : (
            <div className="grid grid-cols-1 lg:grid-cols-12 gap-6 items-start">
              <div className="lg:col-span-8 rounded-lg border border-slate-200 bg-white overflow-hidden">
                <div className="px-5 py-4 border-b border-slate-200 flex flex-wrap items-center justify-between gap-3">
                  <div>
                    <p className="text-sm font-semibold text-slate-900 font-mono">
                      {selectedRun.auditNumber} · <StatusLabel status={selectedRun.overallStatus} />
                    </p>
                    <p className="text-xs text-slate-500 mt-0.5">
                      Run by {selectedRun.runByEmail || 'System'} on {formatDateEAT(selectedRun.createdAt)} ·{' '}
                      <span className="font-mono tabular-nums">{selectedRun.durationMs}ms</span>
                    </p>
                  </div>
                  <div className="flex items-center gap-4 text-xs font-mono tabular-nums">
                    <span className="text-emerald-700 font-semibold">{selectedRun.checksPassed} PASS</span>
                    <span className="text-amber-700 font-semibold">{selectedRun.checksWarn} WARN</span>
                    <span className="text-red-700 font-semibold">{selectedRun.checksFail} FAIL</span>
                  </div>
                </div>

                <div className="divide-y divide-slate-100">
                  {selectedRun.findingsJson.map((f) => (
                    <div key={f.key} className="px-5 py-3.5 space-y-1">
                      <div className="flex items-center justify-between gap-3">
                        <div className="flex items-center gap-2">
                          {f.status === 'PASS' ? (
                            <CheckCircle2 className="h-4 w-4 text-emerald-600 shrink-0" />
                          ) : (
                            <ShieldAlert
                              className={`h-4 w-4 shrink-0 ${
                                f.status === 'FAIL' ? 'text-red-600' : 'text-amber-600'
                              }`}
                            />
                          )}
                          <span className="text-sm font-medium text-slate-900">{f.title}</span>
                          <span className="text-xs text-slate-400">({f.category})</span>
                        </div>
                        <StatusLabel status={f.status} />
                      </div>
                      <p className="text-xs text-slate-600 pl-6">{f.detail}</p>
                      {f.status !== 'PASS' && (
                        <p className="text-xs text-amber-800 pl-6">Remediation: {f.remediation}</p>
                      )}
                    </div>
                  ))}
                </div>
              </div>

              <div className="lg:col-span-4 rounded-lg border border-slate-200 bg-white overflow-hidden">
                <div className="px-4 py-3 border-b border-slate-200">
                  <h4 className="text-sm font-semibold text-slate-900">Audit Run History</h4>
                </div>
                <div className="divide-y divide-slate-100 max-h-[540px] overflow-y-auto">
                  {auditRuns.map((run) => (
                    <button
                      key={run.id}
                      type="button"
                      onClick={() => setSelectedRunId(run.id)}
                      className={`w-full px-4 py-3 text-left flex items-center justify-between gap-3 hover:bg-slate-50 cursor-pointer ${
                        run.id === selectedRun.id ? 'bg-slate-50' : ''
                      }`}
                    >
                      <div className="min-w-0">
                        <p className="text-xs font-mono font-semibold text-slate-900">{run.auditNumber}</p>
                        <p className="text-[11px] text-slate-500 mt-0.5">{formatDateEAT(run.createdAt)}</p>
                      </div>
                      <div className="text-right shrink-0">
                        <StatusLabel status={run.overallStatus} />
                        <p className="text-[11px] font-mono text-slate-500 tabular-nums">
                          {run.checksPassed}/{run.checksTotal}
                        </p>
                      </div>
                    </button>
                  ))}
                </div>
              </div>
            </div>
          )}
        </div>
      )}

      {/* TAB 3: PERFORMANCE DIAGNOSTICS */}
      {tab === 'performance' && (
        <div className="space-y-6">
          <div className="rounded-lg border border-slate-200 bg-white p-5 flex flex-wrap items-center justify-between gap-4">
            <div>
              <h3 className="text-base font-semibold text-slate-900">PostgreSQL Performance & Index Telemetry</h3>
              <p className="text-xs text-slate-500 mt-0.5">
                Queries live <span className="font-mono">pg_stat_activity</span>, <span className="font-mono">pg_stat_user_tables</span>,{' '}
                <span className="font-mono">pg_statio_user_tables</span>, and <span className="font-mono">pg_database_size</span>.
              </p>
            </div>
            <Button onClick={handleMeasurePerformance} disabled={busy}>
              <Activity className="h-4 w-4" />
              Measure DB Performance
            </Button>
          </div>

          {!latestPerf ? (
            <EmptyState
              title="No Performance Snapshots Recorded"
              description="Capture a real-time PostgreSQL ping latency, cache hit ratio, and table scan diagnostic snapshot."
              action={
                <Button onClick={handleMeasurePerformance} disabled={busy}>
                  <Activity className="h-4 w-4" />
                  Run First Benchmark
                </Button>
              }
            />
          ) : (
            <>
              <div className="grid grid-cols-2 lg:grid-cols-5 gap-4">
                <div className="rounded-lg border border-slate-200 bg-white p-4">
                  <p className="text-xs text-slate-500">Query Ping Latency</p>
                  <p className="mt-1.5 text-2xl font-semibold font-mono tabular-nums text-slate-900">
                    {latestPerf.dbLatencyMs} ms
                  </p>
                </div>
                <div className="rounded-lg border border-slate-200 bg-white p-4">
                  <p className="text-xs text-slate-500">Buffer Cache Hit Ratio</p>
                  <p className="mt-1.5 text-2xl font-semibold font-mono tabular-nums text-emerald-700">
                    {latestPerf.indexHitRatio}%
                  </p>
                </div>
                <div className="rounded-lg border border-slate-200 bg-white p-4">
                  <p className="text-xs text-slate-500">Active Connections</p>
                  <p className="mt-1.5 text-2xl font-semibold font-mono tabular-nums text-slate-900">
                    {latestPerf.activeConnections}
                  </p>
                </div>
                <div className="rounded-lg border border-slate-200 bg-white p-4">
                  <p className="text-xs text-slate-500">Public Tables</p>
                  <p className="mt-1.5 text-2xl font-semibold font-mono tabular-nums text-slate-900">
                    {latestPerf.publicTableCount}
                  </p>
                </div>
                <div className="rounded-lg border border-slate-200 bg-white p-4">
                  <p className="text-xs text-slate-500">Database Size</p>
                  <p className="mt-1.5 text-2xl font-semibold font-mono tabular-nums text-slate-900">
                    {latestPerf.metricsJson.databaseSizeMb} MB
                  </p>
                </div>
              </div>

              <div className="grid grid-cols-1 lg:grid-cols-12 gap-6">
                <div className="lg:col-span-7 rounded-lg border border-slate-200 bg-white overflow-hidden">
                  <div className="px-5 py-3.5 border-b border-slate-200">
                    <h4 className="text-sm font-semibold text-slate-900">Top Populated PostgreSQL Tables</h4>
                  </div>
                  <table className="w-full text-left text-xs">
                    <thead className="bg-slate-50 text-slate-500 border-b border-slate-200">
                      <tr>
                        <th className="px-4 py-2 font-medium">Table</th>
                        <th className="px-4 py-2 font-medium text-right">Est. Rows</th>
                        <th className="px-4 py-2 font-medium text-right">Seq Scans</th>
                        <th className="px-4 py-2 font-medium text-right">Index Scans</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-slate-100">
                      {latestPerf.metricsJson.topTables.map((t) => (
                        <tr key={t.tableName}>
                          <td className="px-4 py-2.5 font-mono text-slate-900">{t.tableName}</td>
                          <td className="px-4 py-2.5 text-right font-mono tabular-nums">{t.rowEstimate}</td>
                          <td className="px-4 py-2.5 text-right font-mono tabular-nums text-slate-600">{t.seqScan}</td>
                          <td className="px-4 py-2.5 text-right font-mono tabular-nums text-emerald-700">
                            {t.idxScan}
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>

                <div className="lg:col-span-5 rounded-lg border border-slate-200 bg-white overflow-hidden">
                  <div className="px-5 py-3.5 border-b border-slate-200">
                    <h4 className="text-sm font-semibold text-slate-900">Benchmark Snapshot History</h4>
                  </div>
                  <table className="w-full text-left text-xs">
                    <thead className="bg-slate-50 text-slate-500 border-b border-slate-200">
                      <tr>
                        <th className="px-4 py-2 font-medium">Captured (EAT)</th>
                        <th className="px-4 py-2 font-medium text-right">Latency</th>
                        <th className="px-4 py-2 font-medium text-right">Hit %</th>
                        <th className="px-4 py-2 font-medium text-right">Rows</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-slate-100">
                      {perfSnapshots.map((s) => (
                        <tr key={s.id}>
                          <td className="px-4 py-2.5 font-mono text-slate-600">{formatDateEAT(s.createdAt)}</td>
                          <td className="px-4 py-2.5 text-right font-mono tabular-nums">{s.dbLatencyMs}ms</td>
                          <td className="px-4 py-2.5 text-right font-mono tabular-nums">{s.indexHitRatio}%</td>
                          <td className="px-4 py-2.5 text-right font-mono tabular-nums">{s.totalRowsEstimate}</td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              </div>
            </>
          )}
        </div>
      )}

      {/* TAB 4: BACKUP & RESTORE VERIFICATION */}
      {tab === 'backup' && (
        <div className="space-y-6">
          {isSuperAdmin && (
            <div className="rounded-lg border border-slate-200 bg-white p-5 flex flex-wrap items-center justify-between gap-4">
              <div className="max-w-2xl">
                <h3 className="text-base font-semibold text-slate-900">
                  Full Developer Package: Combined Source Code + PostgreSQL Database (.zip)
                </h3>
                <p className="text-xs text-slate-500 mt-0.5">
                  Packages the complete React, Express, and Drizzle source code (<span className="font-mono">code/</span>) alongside full PostgreSQL DDL (<span className="font-mono">database/schema.sql</span>), dependency-ordered SQL seed/data (<span className="font-mono">database/data.sql</span>), JSON snapshot, SHA-256 manifest, and restore instructions. Excludes <span className="font-mono">node_modules</span>, runtime <span className="font-mono">.env</span> secrets, and credential hashes.
                </p>
              </div>
              <Button onClick={handleDownloadCodeDbZip} disabled={busy}>
                <Download className="h-4 w-4" />
                Download Code + Database ZIP
              </Button>
            </div>
          )}

          <div className="grid grid-cols-1 lg:grid-cols-12 gap-6">
            {/* Export Verified Backup */}
            <div className="lg:col-span-6 rounded-lg border border-slate-200 bg-white p-5 space-y-4">
              <div>
                <h3 className="text-base font-semibold text-slate-900">Export SHA-256 Verified Business Backup</h3>
                <p className="text-xs text-slate-500 mt-0.5">
                  Generates a deterministic <span className="font-mono">MUTAMARK_ERP_BACKUP_V1</span> JSON archive signed with SHA-256. Never exports password hashes, API keys, or webhook secrets.
                </p>
              </div>
              <Field label="Archive Scope">
                <Select
                  value={backupScope}
                  onChange={(e) => setBackupScope(e.target.value as typeof backupScope)}
                  disabled={!canManageSettings}
                >
                  <option value="BUSINESS_FULL">Full Business Snapshot (Accounting, Master, Sales, Purchasing, HR, Assets)</option>
                  <option value="ACCOUNTING_ONLY">Accounting & Tax Snapshot (CoA, Fiscal Periods, Journals, Bank)</option>
                  <option value="INVENTORY_MASTER">Inventory & Master Data Snapshot (Branches, Warehouses, Products, Stock)</option>
                </Select>
              </Field>
              <Field label="Operator Note (optional)">
                <Input
                  value={backupNotes}
                  onChange={(e) => setBackupNotes(e.target.value)}
                  placeholder="e.g., Pre-deployment cut-over verification"
                  disabled={!canManageSettings}
                />
              </Field>
              <Button onClick={handleExportBackup} disabled={busy || !canManageSettings}>
                <Download className="h-4 w-4" />
                Export & Verify Backup
              </Button>
            </div>

            {/* Dry-Run Restore Verifier */}
            <div className="lg:col-span-6 rounded-lg border border-slate-200 bg-white p-5 space-y-4">
              <div>
                <h3 className="text-base font-semibold text-slate-900">Dry-Run Restore Integrity Verifier</h3>
                <p className="text-xs text-slate-500 mt-0.5">
                  Upload or paste a previously exported backup JSON file to recompute its canonical SHA-256 digest and confirm zero corruption before a restore.
                </p>
              </div>
              <div className="flex flex-wrap items-center gap-3">
                <label className="inline-flex items-center gap-2 rounded-lg border border-slate-200 bg-white px-3 py-2 text-xs font-medium text-slate-800 hover:bg-slate-50 cursor-pointer">
                  <Upload className="h-3.5 w-3.5" />
                  Load .json Backup File
                  <input type="file" accept=".json,application/json" onChange={handleBackupFileSelect} className="hidden" />
                </label>
                <Button variant="secondary" size="sm" onClick={handleVerifyUploadedArchive} disabled={busy || !canManageSettings}>
                  <FileCheck2 className="h-3.5 w-3.5" />
                  Verify Archive Checksum
                </Button>
              </div>
              <Textarea
                rows={4}
                value={restoreJsonText}
                onChange={(e) => setRestoreJsonText(e.target.value)}
                placeholder='{"format":"MUTAMARK_ERP_BACKUP_V1", ...}'
                className="font-mono text-xs"
              />
              {restoreResult && (
                <div
                  className={`rounded-lg border p-3 text-xs space-y-1 ${
                    restoreResult.valid
                      ? 'border-emerald-200 bg-emerald-50 text-emerald-900'
                      : 'border-red-200 bg-red-50 text-red-900'
                  }`}
                >
                  <p className="font-semibold">
                    {restoreResult.valid ? 'Checksum & Structure Verified' : 'Restore Verification Failed'} (
                    {restoreResult.tableCount} tables, {restoreResult.recordCount} records)
                  </p>
                  <p className="font-mono break-all">Computed SHA-256: {restoreResult.computedSha256 || '—'}</p>
                  {restoreResult.issues.map((iss) => (
                    <p key={iss}>• {iss}</p>
                  ))}
                </div>
              )}
            </div>
          </div>

          {/* Backup History */}
          <div className="rounded-lg border border-slate-200 bg-white overflow-hidden">
            <div className="px-5 py-3.5 border-b border-slate-200">
              <h4 className="text-sm font-semibold text-slate-900">Backup & Restore Verification Ledger</h4>
            </div>
            {backups.length === 0 ? (
              <div className="p-6 text-xs text-slate-500">
                No backup verifications recorded yet. Export a snapshot above to create your first verified archive.
              </div>
            ) : (
              <div className="overflow-x-auto">
                <table className="w-full text-left text-xs">
                  <thead className="bg-slate-50 text-slate-500 border-b border-slate-200">
                    <tr>
                      <th className="px-4 py-2.5 font-medium">Backup Code</th>
                      <th className="px-4 py-2.5 font-medium">Scope</th>
                      <th className="px-4 py-2.5 font-medium text-right">Tables / Records</th>
                      <th className="px-4 py-2.5 font-medium text-right">Size</th>
                      <th className="px-4 py-2.5 font-medium">SHA-256 Digest</th>
                      <th className="px-4 py-2.5 font-medium">Status</th>
                      <th className="px-4 py-2.5 font-medium">Verified (EAT)</th>
                      <th className="px-4 py-2.5 font-medium text-right">Action</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-100">
                    {backups.map((b) => (
                      <tr key={b.id} className="hover:bg-slate-50">
                        <td className="px-4 py-2.5 font-mono font-semibold text-slate-900">{b.backupCode}</td>
                        <td className="px-4 py-2.5 text-slate-600">{b.scope.replace(/_/g, ' ')}</td>
                        <td className="px-4 py-2.5 text-right font-mono tabular-nums">
                          {b.tableCount} / {b.recordCount}
                        </td>
                        <td className="px-4 py-2.5 text-right font-mono tabular-nums">{formatBytes(b.payloadBytes)}</td>
                        <td className="px-4 py-2.5 font-mono text-slate-500">{b.checksumSha256.slice(0, 16)}...</td>
                        <td className="px-4 py-2.5">
                          <StatusLabel status={b.status} />
                        </td>
                        <td className="px-4 py-2.5 font-mono text-slate-500">{formatDateEAT(b.verifiedAt)}</td>
                        <td className="px-4 py-2.5 text-right">
                          <Button
                            variant="secondary"
                            size="sm"
                            disabled={busy || !canManageSettings}
                            onClick={() => handleVerifyStoredBackup(b.id)}
                          >
                            Verify Restore
                          </Button>
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
          </div>
        </div>
      )}

      {/* TAB 5: PRODUCTION DEPLOYMENT READINESS */}
      {tab === 'readiness' && readiness && (
        <div className="space-y-6">
          <div className="rounded-lg border border-slate-200 bg-white p-5 flex flex-wrap items-center justify-between gap-4">
            <div>
              <h3 className="text-base font-semibold text-slate-900">
                Production Deployment Readiness — {readiness.businessName}
              </h3>
              <p className="text-xs text-slate-500 mt-0.5">
                Runtime environment: <span className="font-mono">{readiness.nodeEnv}</span> · Live verification across database, localization, RBAC, security audit, backup integrity, latency, and PWA assets.
              </p>
            </div>
            <div className="text-right">
              <p className="text-2xl font-semibold font-mono tabular-nums text-slate-900">
                {readiness.readyCount} / {readiness.totalCount} Ready
              </p>
            </div>
          </div>

          <div className="rounded-lg border border-slate-200 bg-white divide-y divide-slate-100">
            {readiness.items.map((item) => (
              <div key={item.key} className="px-5 py-4 flex flex-wrap items-start justify-between gap-4">
                <div className="space-y-1 max-w-2xl">
                  <div className="flex items-center gap-2">
                    {item.ready ? (
                      <CheckCircle2 className="h-4 w-4 text-emerald-600 shrink-0" />
                    ) : (
                      <ShieldAlert className="h-4 w-4 text-amber-600 shrink-0" />
                    )}
                    <span className="text-xs font-mono text-slate-500">{item.domain}</span>
                    <span className="text-sm font-semibold text-slate-900">{item.title}</span>
                  </div>
                  <p className="text-xs text-slate-600 pl-6">{item.detail}</p>
                </div>

                <div className="flex items-center gap-3 shrink-0">
                  <StatusLabel status={item.status} />
                  {!item.ready && item.key === 'SECURITY_AUDIT' && (
                    <Button size="sm" variant="secondary" onClick={() => setTab('security')}>
                      Open Security Audit
                    </Button>
                  )}
                  {!item.ready && item.key === 'BACKUP_RESTORE' && (
                    <Button size="sm" variant="secondary" onClick={() => setTab('backup')}>
                      Open Backups
                    </Button>
                  )}
                  {!item.ready && item.key === 'DB_PERFORMANCE' && (
                    <Button size="sm" variant="secondary" onClick={() => setTab('performance')}>
                      Measure Latency
                    </Button>
                  )}
                </div>
              </div>
            ))}
          </div>
        </div>
      )}

      {/* Save BI View Modal */}
      <Modal
        open={saveViewOpen}
        title="Save Executive BI View"
        subtitle="Persist the current date window and branch filter for quick executive reporting."
        onClose={() => setSaveViewOpen(false)}
        maxWidth="max-w-md"
      >
        <div className="space-y-4">
          <Field label="View Name" required>
            <Input
              value={viewForm.name}
              onChange={(e) => setViewForm((f) => ({ ...f, name: e.target.value }))}
              placeholder="e.g., Q1 Head Office Profitability"
            />
          </Field>
          <Field label="Report Focus">
            <Select
              value={viewForm.reportType}
              onChange={(e) =>
                setViewForm((f) => ({
                  ...f,
                  reportType: e.target.value as BiSavedViewRow['reportType'],
                }))
              }
            >
              <option value="EXECUTIVE_SUMMARY">Executive Summary</option>
              <option value="BRANCH_COMPARISON">Branch Comparison</option>
              <option value="INVENTORY_RISK">Inventory Risk</option>
              <option value="AR_AP_EXPOSURE">AR / AP Exposure</option>
            </Select>
          </Field>
          <div className="flex justify-end gap-2 pt-2">
            <Button variant="secondary" onClick={() => setSaveViewOpen(false)}>
              Cancel
            </Button>
            <Button onClick={handleSaveView} disabled={busy}>
              Save View
            </Button>
          </div>
        </div>
      </Modal>
    </div>
  );
}
