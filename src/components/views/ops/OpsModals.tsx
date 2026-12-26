import { useEffect, useState } from 'react';
import { Check, Printer } from 'lucide-react';
import { apiRequest, formatMoney } from '../../../lib/api.ts';
import { Button, Field, Input, Modal, Select, StatusText } from '../../ui/Primitives.tsx';
import { RichTextEditor, RichTextPreview } from '../../ui/RichTextEditor.tsx';
import type {
  AssetCategoryItem,
  DocumentFolderItem,
  DocumentVersionItem,
  FixedAssetItem,
  GlAccountOption,
  ProjectItem,
  RepositoryDocumentItem,
  SimpleOption,
  TaskItem,
  WarrantyRecordItem,
} from './OpsTypes.ts';

const todayStr = () => new Date().toISOString().slice(0, 10);

export function NewAssetModal({
  open,
  businessId,
  categories,
  branches,
  departments,
  employees,
  glAccounts,
  onClose,
  onSaved,
  onNotify,
}: {
  open: boolean;
  businessId: string;
  categories: AssetCategoryItem[];
  branches: SimpleOption[];
  departments: SimpleOption[];
  employees: SimpleOption[];
  glAccounts: GlAccountOption[];
  onClose: () => void;
  onSaved: () => void;
  onNotify: (t: 'success' | 'error', m: string) => void;
}) {
  const [name, setName] = useState('');
  const [categoryId, setCategoryId] = useState('');
  const [branchId, setBranchId] = useState('');
  const [departmentId, setDepartmentId] = useState('');
  const [custodianEmployeeId, setCustodianEmployeeId] = useState('');
  const [serialNumber, setSerialNumber] = useState('');
  const [location, setLocation] = useState('');
  const [purchaseDate, setPurchaseDate] = useState(todayStr());
  const [inServiceDate, setInServiceDate] = useState(todayStr());
  const [purchaseCost, setPurchaseCost] = useState('');
  const [salvageValue, setSalvageValue] = useState('');
  const [warrantyExpiryDate, setWarrantyExpiryDate] = useState('');
  const [creditGlAccountId, setCreditGlAccountId] = useState('');
  const [description, setDescription] = useState('');
  const [saving, setSaving] = useState(false);

  useEffect(() => {
    if (open && categories.length > 0 && !categoryId) setCategoryId(categories[0].id);
  }, [open, categories, categoryId]);

  const submit = async (e: React.FormEvent) => {
    e.preventDefault();
    setSaving(true);
    try {
      await apiRequest(`/api/v1/businesses/${businessId}/assets`, {
        method: 'POST',
        body: JSON.stringify({
          name,
          categoryId,
          branchId: branchId || null,
          departmentId: departmentId || null,
          custodianEmployeeId: custodianEmployeeId || null,
          serialNumber: serialNumber || null,
          location: location || null,
          purchaseDate,
          inServiceDate,
          purchaseCost,
          ...(salvageValue !== '' ? { salvageValue } : {}),
          warrantyExpiryDate: warrantyExpiryDate || null,
          creditGlAccountId: creditGlAccountId || null,
          description: description || null,
        }),
      });
      onNotify('success', `Fixed asset "${name}" registered.`);
      setName('');
      setSerialNumber('');
      setLocation('');
      setPurchaseCost('');
      setSalvageValue('');
      setDescription('');
      onSaved();
      onClose();
    } catch (err) {
      onNotify('error', err instanceof Error ? err.message : 'Unable to register fixed asset.');
    } finally {
      setSaving(false);
    }
  };

  const fundingAccounts = glAccounts.filter((a) => ['ASSET', 'LIABILITY'].includes(a.accountType));

  return (
    <Modal open={open} title="Register Fixed Asset" subtitle="Auto-generates asset code AST-YYYY-XXXX and optionally posts the acquisition journal entry." onClose={onClose} maxWidth="max-w-3xl">
      <form onSubmit={submit} className="space-y-4">
        <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
          <Field label="Asset Name" required><Input value={name} onChange={(e) => setName(e.target.value)} placeholder="e.g. Toyota Hilux Double Cab" required /></Field>
          <Field label="Category" required>
            <Select value={categoryId} onChange={(e) => setCategoryId(e.target.value)} required>
              {categories.map((c) => <option key={c.id} value={c.id}>{c.name} ({c.depreciationMethod === 'DECLINING_BALANCE' ? `${Number(c.annualRatePercent)}% DB` : `${c.usefulLifeMonths}m SL`})</option>)}
            </Select>
          </Field>
        </div>
        <div className="grid grid-cols-1 sm:grid-cols-3 gap-4">
          <Field label="Purchase Date" required><Input type="date" value={purchaseDate} onChange={(e) => setPurchaseDate(e.target.value)} required /></Field>
          <Field label="In-Service Date" required><Input type="date" value={inServiceDate} onChange={(e) => setInServiceDate(e.target.value)} required /></Field>
          <Field label="Warranty Expiry"><Input type="date" value={warrantyExpiryDate} onChange={(e) => setWarrantyExpiryDate(e.target.value)} /></Field>
        </div>
        <div className="grid grid-cols-1 sm:grid-cols-3 gap-4">
          <Field label="Purchase Cost" required><Input type="number" step="0.01" min="0.01" value={purchaseCost} onChange={(e) => setPurchaseCost(e.target.value)} required /></Field>
          <Field label="Salvage Value (optional)"><Input type="number" step="0.01" min="0" value={salvageValue} onChange={(e) => setSalvageValue(e.target.value)} placeholder="Category default %" /></Field>
          <Field label="Post GL Acquisition (Credit Acct)">
            <Select value={creditGlAccountId} onChange={(e) => setCreditGlAccountId(e.target.value)}>
              <option value="">Register only (opening/existing)</option>
              {fundingAccounts.map((a) => <option key={a.id} value={a.id}>{a.code} — {a.name}</option>)}
            </Select>
          </Field>
        </div>
        <div className="grid grid-cols-1 sm:grid-cols-3 gap-4">
          <Field label="Branch"><Select value={branchId} onChange={(e) => setBranchId(e.target.value)}><option value="">Select...</option>{branches.map((b) => <option key={b.id} value={b.id}>{b.label}</option>)}</Select></Field>
          <Field label="Department"><Select value={departmentId} onChange={(e) => setDepartmentId(e.target.value)}><option value="">Select...</option>{departments.map((d) => <option key={d.id} value={d.id}>{d.label}</option>)}</Select></Field>
          <Field label="Custodian"><Select value={custodianEmployeeId} onChange={(e) => setCustodianEmployeeId(e.target.value)}><option value="">Unassigned</option>{employees.map((emp) => <option key={emp.id} value={emp.id}>{emp.label}</option>)}</Select></Field>
        </div>
        <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
          <Field label="Serial / Chassis Number"><Input value={serialNumber} onChange={(e) => setSerialNumber(e.target.value)} /></Field>
          <Field label="Physical Location"><Input value={location} onChange={(e) => setLocation(e.target.value)} placeholder="e.g. HQ Yard / Server Room" /></Field>
        </div>
        <Field label="Description / Specifications"><RichTextEditor value={description} onChange={setDescription} compact /></Field>
        <div className="flex justify-end gap-2 pt-2 border-t border-slate-200">
          <Button variant="secondary" onClick={onClose}>Cancel</Button>
          <Button type="submit" disabled={saving}>{saving ? 'Saving...' : 'Register Asset'}</Button>
        </div>
      </form>
    </Modal>
  );
}

export function DepreciationRunModal({
  open,
  businessId,
  onClose,
  onSaved,
  onNotify,
}: {
  open: boolean;
  businessId: string;
  onClose: () => void;
  onSaved: () => void;
  onNotify: (t: 'success' | 'error', m: string) => void;
}) {
  const now = new Date();
  const [periodYear, setPeriodYear] = useState(String(now.getUTCFullYear()));
  const [periodMonth, setPeriodMonth] = useState(String(now.getUTCMonth() + 1));
  const [depreciationDate, setDepreciationDate] = useState(todayStr());
  const [running, setRunning] = useState(false);

  const submit = async (e: React.FormEvent) => {
    e.preventDefault();
    setRunning(true);
    try {
      const res = await apiRequest<{ postedCount: number; totalDepreciation: string; periodTag: string }>(
        `/api/v1/businesses/${businessId}/assets/depreciation-run`,
        {
          method: 'POST',
          body: JSON.stringify({ periodYear: Number(periodYear), periodMonth: Number(periodMonth), depreciationDate }),
        },
      );
      if (res.postedCount === 0) {
        onNotify('success', `No eligible assets required depreciation for ${res.periodTag}.`);
      } else {
        onNotify('success', `Posted depreciation for ${res.postedCount} asset(s) totaling ${res.totalDepreciation} (${res.periodTag}).`);
      }
      onSaved();
      onClose();
    } catch (err) {
      onNotify('error', err instanceof Error ? err.message : 'Unable to post depreciation run.');
    } finally {
      setRunning(false);
    }
  };

  return (
    <Modal open={open} title="Run Monthly Depreciation" subtitle="Posts Dr 6300 Depreciation Expense / Cr 1510 Accumulated Depreciation idempotently per asset & month." onClose={onClose} maxWidth="max-w-md">
      <form onSubmit={submit} className="space-y-4">
        <div className="grid grid-cols-2 gap-4">
          <Field label="Year" required><Input type="number" min="2020" max="2100" value={periodYear} onChange={(e) => setPeriodYear(e.target.value)} required /></Field>
          <Field label="Month" required>
            <Select value={periodMonth} onChange={(e) => setPeriodMonth(e.target.value)}>
              {Array.from({ length: 12 }, (_, i) => i + 1).map((m) => <option key={m} value={String(m)}>{m}</option>)}
            </Select>
          </Field>
        </div>
        <Field label="Posting Date" required><Input type="date" value={depreciationDate} onChange={(e) => setDepreciationDate(e.target.value)} required /></Field>
        <div className="flex justify-end gap-2 pt-2 border-t border-slate-200">
          <Button variant="secondary" onClick={onClose}>Cancel</Button>
          <Button type="submit" disabled={running}>{running ? 'Posting...' : 'Post Depreciation'}</Button>
        </div>
      </form>
    </Modal>
  );
}

export function AssetDetailModal({
  asset,
  businessId,
  currency,
  branches,
  departments,
  employees,
  glAccounts,
  canCreate,
  canEdit,
  canApprove,
  onClose,
  onChanged,
  onNotify,
}: {
  asset: FixedAssetItem | null;
  businessId: string;
  currency: string;
  branches: SimpleOption[];
  departments: SimpleOption[];
  employees: SimpleOption[];
  glAccounts: GlAccountOption[];
  canCreate: boolean;
  canEdit: boolean;
  canApprove: boolean;
  onClose: () => void;
  onChanged: () => void;
  onNotify: (t: 'success' | 'error', m: string) => void;
}) {
  const [detail, setDetail] = useState<{
    depreciation: Array<{ id: string; periodYear: number; periodMonth: number; depreciationDate: string; amount: string; nbvAfter: string }>;
    transfers: Array<{ id: string; transferDate: string; fromLocation: string | null; toLocation: string | null }>;
    maintenance: Array<{ id: string; maintenanceType: string; scheduledDate: string; vendorName: string | null; cost: string; status: string }>;
  } | null>(null);
  const [toLocation, setToLocation] = useState('');
  const [toCustodianId, setToCustodianId] = useState('');
  const [maintType, setMaintType] = useState('PREVENTIVE');
  const [maintDate, setMaintDate] = useState(todayStr());
  const [maintVendor, setMaintVendor] = useState('');
  const [maintCost, setMaintCost] = useState('0');
  const [dispProceeds, setDispProceeds] = useState('0');
  const [dispGl, setDispGl] = useState('');

  const load = async () => {
    if (!asset) return;
    try {
      const res = await apiRequest<NonNullable<typeof detail>>(`/api/v1/businesses/${businessId}/assets/${asset.id}/detail`);
      setDetail(res);
    } catch (err) {
      onNotify('error', err instanceof Error ? err.message : 'Unable to load asset history.');
    }
  };

  useEffect(() => {
    if (asset) {
      load();
      setToLocation(asset.location ?? '');
    }
  }, [asset?.id]); // eslint-disable-line react-hooks/exhaustive-deps

  if (!asset) return null;

  const verify = async () => {
    try {
      await apiRequest(`/api/v1/businesses/${businessId}/assets/${asset.id}/verify`, { method: 'POST' });
      onNotify('success', `Asset ${asset.assetCode} physically verified.`);
      onChanged();
      onClose();
    } catch (err) {
      onNotify('error', err instanceof Error ? err.message : 'Unable to verify asset.');
    }
  };

  const transfer = async (e: React.FormEvent) => {
    e.preventDefault();
    try {
      await apiRequest(`/api/v1/businesses/${businessId}/assets/${asset.id}/transfer`, {
        method: 'POST',
        body: JSON.stringify({ transferDate: todayStr(), toLocation, toCustodianId: toCustodianId || null }),
      });
      onNotify('success', 'Asset transfer recorded.');
      await load();
      onChanged();
    } catch (err) {
      onNotify('error', err instanceof Error ? err.message : 'Unable to transfer asset.');
    }
  };

  const logMaint = async (e: React.FormEvent) => {
    e.preventDefault();
    try {
      await apiRequest(`/api/v1/businesses/${businessId}/assets/${asset.id}/maintenance`, {
        method: 'POST',
        body: JSON.stringify({ maintenanceType: maintType, scheduledDate: maintDate, vendorName: maintVendor || null, cost: maintCost, status: 'SCHEDULED' }),
      });
      onNotify('success', 'Maintenance scheduled.');
      setMaintVendor('');
      setMaintCost('0');
      await load();
      onChanged();
    } catch (err) {
      onNotify('error', err instanceof Error ? err.message : 'Unable to log maintenance.');
    }
  };

  const dispose = async (status: 'DISPOSED' | 'WRITTEN_OFF') => {
    try {
      const res = await apiRequest<{ gainOrLoss: string }>(`/api/v1/businesses/${businessId}/assets/${asset.id}/dispose`, {
        method: 'POST',
        body: JSON.stringify({ disposalDate: todayStr(), proceeds: dispProceeds, depositGlAccountId: dispGl || null, status }),
      });
      onNotify('success', `Asset ${asset.assetCode} ${status} (Gain/Loss: ${formatMoney(res.gainOrLoss, currency)}).`);
      onChanged();
      onClose();
    } catch (err) {
      onNotify('error', err instanceof Error ? err.message : 'Unable to dispose asset.');
    }
  };

  const cashBankAccounts = glAccounts.filter((a) => a.accountType === 'ASSET');
  void branches;
  void departments;

  return (
    <Modal open={Boolean(asset)} title={`${asset.assetCode} — ${asset.name}`} subtitle={`${asset.categoryName} · Cost ${formatMoney(asset.purchaseCost, currency)} · NBV ${formatMoney(asset.netBookValue, currency)}`} onClose={onClose} maxWidth="max-w-3xl">
      <div className="space-y-5 text-xs">
        <div className="grid grid-cols-2 sm:grid-cols-4 gap-3 bg-slate-50 border border-slate-200 rounded-lg p-3">
          <div><span className="text-slate-500 block">Status</span><StatusText status={asset.status} /></div>
          <div><span className="text-slate-500 block">Accum. Dep.</span><span className="font-mono">{formatMoney(asset.accumulatedDepreciation, currency)}</span></div>
          <div><span className="text-slate-500 block">Location</span><span>{asset.location || '—'}</span></div>
          <div><span className="text-slate-500 block">Last Verified</span><span className="font-mono">{asset.lastVerifiedDate || 'Never'}</span></div>
        </div>

        {canEdit && asset.status === 'ACTIVE' && (
          <div className="flex flex-wrap gap-2 items-end justify-between border border-slate-200 rounded-lg p-3">
            <form onSubmit={transfer} className="flex flex-wrap gap-2 items-end">
              <Field label="Transfer Location"><Input value={toLocation} onChange={(e) => setToLocation(e.target.value)} className="w-40" /></Field>
              <Field label="New Custodian"><Select value={toCustodianId} onChange={(e) => setToCustodianId(e.target.value)} className="w-40"><option value="">Keep current</option>{employees.map((e) => <option key={e.id} value={e.id}>{e.label}</option>)}</Select></Field>
              <Button size="sm" variant="secondary" type="submit">Transfer</Button>
            </form>
            <Button size="sm" variant="secondary" onClick={verify}><Check className="h-3.5 w-3.5" /> Mark Verified</Button>
          </div>
        )}

        <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
          <div className="space-y-2">
            <h4 className="font-semibold text-slate-900">Depreciation History</h4>
            <div className="max-h-36 overflow-y-auto divide-y divide-slate-100 border border-slate-200 rounded-lg">
              {detail?.depreciation.length ? detail.depreciation.map((d) => (
                <div key={d.id} className="px-3 py-2 flex justify-between font-mono">
                  <span>{d.periodYear}-{String(d.periodMonth).padStart(2, '0')}</span>
                  <span>{formatMoney(d.amount, currency)}</span>
                </div>
              )) : <p className="p-3 text-slate-400">No depreciation posted yet.</p>}
            </div>
          </div>

          <div className="space-y-2">
            <h4 className="font-semibold text-slate-900">Maintenance Schedule</h4>
            <div className="max-h-28 overflow-y-auto divide-y divide-slate-100 border border-slate-200 rounded-lg">
              {detail?.maintenance.length ? detail.maintenance.map((m) => (
                <div key={m.id} className="px-3 py-2 flex justify-between">
                  <span>{m.maintenanceType} · {m.scheduledDate}</span>
                  <span className="font-mono">{formatMoney(m.cost, currency)}</span>
                </div>
              )) : <p className="p-3 text-slate-400">No maintenance logged.</p>}
            </div>
            {canCreate && asset.status === 'ACTIVE' && (
              <form onSubmit={logMaint} className="flex flex-wrap gap-1.5">
                <Select value={maintType} onChange={(e) => setMaintType(e.target.value)} className="w-28">
                  <option value="PREVENTIVE">Preventive</option>
                  <option value="CORRECTIVE">Corrective</option>
                  <option value="INSPECTION">Inspection</option>
                </Select>
                <Input type="date" value={maintDate} onChange={(e) => setMaintDate(e.target.value)} className="w-32" />
                <Input value={maintVendor} onChange={(e) => setMaintVendor(e.target.value)} placeholder="Vendor" className="w-28" />
                <Input type="number" step="0.01" value={maintCost} onChange={(e) => setMaintCost(e.target.value)} className="w-24" />
                <Button size="sm" variant="secondary" type="submit">Log</Button>
              </form>
            )}
          </div>
        </div>

        {canApprove && asset.status === 'ACTIVE' && (
          <div className="border-t border-slate-200 pt-3 flex flex-wrap items-end justify-between gap-2">
            <div className="flex flex-wrap items-end gap-2">
              <Field label="Disposal Proceeds"><Input type="number" step="0.01" min="0" value={dispProceeds} onChange={(e) => setDispProceeds(e.target.value)} className="w-32" /></Field>
              <Field label="Deposit GL Account">
                <Select value={dispGl} onChange={(e) => setDispGl(e.target.value)} className="w-48">
                  <option value="">None (zero proceeds)</option>
                  {cashBankAccounts.map((a) => <option key={a.id} value={a.id}>{a.code} — {a.name}</option>)}
                </Select>
              </Field>
            </div>
            <div className="flex gap-2">
              <Button size="sm" variant="secondary" onClick={() => dispose('WRITTEN_OFF')}>Write Off</Button>
              <Button size="sm" onClick={() => dispose('DISPOSED')}>Dispose Asset</Button>
            </div>
          </div>
        )}
      </div>
    </Modal>
  );
}

export function NewProjectModal({
  open,
  businessId,
  contacts,
  employees,
  onClose,
  onSaved,
  onNotify,
}: {
  open: boolean;
  businessId: string;
  contacts: SimpleOption[];
  employees: SimpleOption[];
  onClose: () => void;
  onSaved: () => void;
  onNotify: (t: 'success' | 'error', m: string) => void;
}) {
  const [name, setName] = useState('');
  const [clientContactId, setClientContactId] = useState('');
  const [managerEmployeeId, setManagerEmployeeId] = useState('');
  const [startDate, setStartDate] = useState(todayStr());
  const [endDate, setEndDate] = useState('');
  const [budgetAmount, setBudgetAmount] = useState('');
  const [description, setDescription] = useState('');
  const [saving, setSaving] = useState(false);

  const submit = async (e: React.FormEvent) => {
    e.preventDefault();
    setSaving(true);
    try {
      await apiRequest(`/api/v1/businesses/${businessId}/projects`, {
        method: 'POST',
        body: JSON.stringify({
          name,
          clientContactId: clientContactId || null,
          managerEmployeeId: managerEmployeeId || null,
          startDate,
          endDate: endDate || null,
          budgetAmount: budgetAmount || '0',
          description: description || null,
        }),
      });
      onNotify('success', `Project "${name}" created.`);
      setName('');
      setBudgetAmount('');
      setDescription('');
      onSaved();
      onClose();
    } catch (err) {
      onNotify('error', err instanceof Error ? err.message : 'Unable to create project.');
    } finally {
      setSaving(false);
    }
  };

  return (
    <Modal open={open} title="New Project" onClose={onClose} maxWidth="max-w-2xl">
      <form onSubmit={submit} className="space-y-4">
        <Field label="Project Name" required><Input value={name} onChange={(e) => setName(e.target.value)} required /></Field>
        <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
          <Field label="Client"><Select value={clientContactId} onChange={(e) => setClientContactId(e.target.value)}><option value="">Internal</option>{contacts.map((c) => <option key={c.id} value={c.id}>{c.label}</option>)}</Select></Field>
          <Field label="Project Manager"><Select value={managerEmployeeId} onChange={(e) => setManagerEmployeeId(e.target.value)}><option value="">Unassigned</option>{employees.map((e) => <option key={e.id} value={e.id}>{e.label}</option>)}</Select></Field>
        </div>
        <div className="grid grid-cols-1 sm:grid-cols-3 gap-4">
          <Field label="Start Date" required><Input type="date" value={startDate} onChange={(e) => setStartDate(e.target.value)} required /></Field>
          <Field label="Target End Date"><Input type="date" value={endDate} onChange={(e) => setEndDate(e.target.value)} /></Field>
          <Field label="Budget Amount"><Input type="number" step="0.01" min="0" value={budgetAmount} onChange={(e) => setBudgetAmount(e.target.value)} /></Field>
        </div>
        <Field label="Scope & Description"><RichTextEditor value={description} onChange={setDescription} compact /></Field>
        <div className="flex justify-end gap-2 pt-2 border-t border-slate-200">
          <Button variant="secondary" onClick={onClose}>Cancel</Button>
          <Button type="submit" disabled={saving}>{saving ? 'Saving...' : 'Create Project'}</Button>
        </div>
      </form>
    </Modal>
  );
}

export function ProjectDetailModal({
  project,
  businessId,
  currency,
  canCreate,
  canEdit,
  onClose,
  onChanged,
  onNotify,
}: {
  project: ProjectItem | null;
  businessId: string;
  currency: string;
  canCreate: boolean;
  canEdit: boolean;
  onClose: () => void;
  onChanged: () => void;
  onNotify: (t: 'success' | 'error', m: string) => void;
}) {
  const [detail, setDetail] = useState<{
    project: ProjectItem;
    milestones: Array<{ id: string; title: string; dueDate: string; targetAmount: string; status: string }>;
    financials: Array<{ id: string; entryType: string; entryDate: string; description: string; amount: string }>;
    tasks: Array<{ id: string; taskNumber: string; title: string; status: string; priority: string }>;
  } | null>(null);
  const [msTitle, setMsTitle] = useState('');
  const [msDate, setMsDate] = useState(todayStr());
  const [finType, setFinType] = useState<'EXPENSE' | 'REVENUE'>('EXPENSE');
  const [finDesc, setFinDesc] = useState('');
  const [finAmt, setFinAmt] = useState('');

  const load = async () => {
    if (!project) return;
    try {
      const res = await apiRequest<NonNullable<typeof detail>>(`/api/v1/businesses/${businessId}/projects/${project.id}/detail`);
      setDetail(res);
    } catch (err) {
      onNotify('error', err instanceof Error ? err.message : 'Unable to load project.');
    }
  };

  useEffect(() => {
    if (project) load();
  }, [project?.id]); // eslint-disable-line react-hooks/exhaustive-deps

  if (!project) return null;

  const p = detail?.project ?? project;

  const addMilestone = async (e: React.FormEvent) => {
    e.preventDefault();
    try {
      await apiRequest(`/api/v1/businesses/${businessId}/projects/${project.id}/milestones`, {
        method: 'POST',
        body: JSON.stringify({ title: msTitle, dueDate: msDate }),
      });
      setMsTitle('');
      await load();
    } catch (err) {
      onNotify('error', err instanceof Error ? err.message : 'Unable to add milestone.');
    }
  };

  const completeMs = async (id: string) => {
    try {
      await apiRequest(`/api/v1/businesses/${businessId}/projects/milestones/${id}/complete`, { method: 'POST' });
      await load();
    } catch (err) {
      onNotify('error', err instanceof Error ? err.message : 'Unable to complete milestone.');
    }
  };

  const addFinancial = async (e: React.FormEvent) => {
    e.preventDefault();
    try {
      await apiRequest(`/api/v1/businesses/${businessId}/projects/${project.id}/financials`, {
        method: 'POST',
        body: JSON.stringify({ entryType: finType, entryDate: todayStr(), description: finDesc, amount: finAmt }),
      });
      setFinDesc('');
      setFinAmt('');
      await load();
      onChanged();
    } catch (err) {
      onNotify('error', err instanceof Error ? err.message : 'Unable to record financial entry.');
    }
  };

  return (
    <Modal open={Boolean(project)} title={`${p.projectCode} — ${p.name}`} subtitle={`Budget ${formatMoney(p.budgetAmount, currency)} · Revenue ${formatMoney(p.recognizedRevenue, currency)} · Cost ${formatMoney(p.actualCost, currency)} · Profit ${formatMoney(p.profit, currency)}`} onClose={onClose} maxWidth="max-w-3xl">
      <div className="space-y-4 text-xs">
        <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
          <div className="space-y-2">
            <h4 className="font-semibold text-slate-900">Milestones</h4>
            <div className="divide-y divide-slate-100 border border-slate-200 rounded-lg max-h-40 overflow-y-auto">
              {detail?.milestones.length ? detail.milestones.map((m) => (
                <div key={m.id} className="px-3 py-2 flex items-center justify-between gap-2">
                  <div>
                    <span className="font-medium text-slate-900">{m.title}</span>
                    <span className="block font-mono text-[10px] text-slate-400">{m.dueDate} · {m.status}</span>
                  </div>
                  {canEdit && m.status !== 'COMPLETED' && <Button size="sm" variant="ghost" onClick={() => completeMs(m.id)}><Check className="h-3.5 w-3.5" /></Button>}
                </div>
              )) : <p className="p-3 text-slate-400">No milestones yet.</p>}
            </div>
            {canCreate && (
              <form onSubmit={addMilestone} className="flex gap-1.5">
                <Input value={msTitle} onChange={(e) => setMsTitle(e.target.value)} placeholder="Milestone title" required />
                <Input type="date" value={msDate} onChange={(e) => setMsDate(e.target.value)} className="w-32" />
                <Button size="sm" variant="secondary" type="submit">Add</Button>
              </form>
            )}
          </div>

          <div className="space-y-2">
            <h4 className="font-semibold text-slate-900">Project Revenue &amp; Costs</h4>
            <div className="divide-y divide-slate-100 border border-slate-200 rounded-lg max-h-40 overflow-y-auto">
              {detail?.financials.length ? detail.financials.map((f) => (
                <div key={f.id} className="px-3 py-2 flex justify-between">
                  <span>{f.entryType}: {f.description}</span>
                  <span className="font-mono">{formatMoney(f.amount, currency)}</span>
                </div>
              )) : <p className="p-3 text-slate-400">No cost/revenue entries yet.</p>}
            </div>
            {canCreate && (
              <form onSubmit={addFinancial} className="flex flex-wrap gap-1.5">
                <Select value={finType} onChange={(e) => setFinType(e.target.value as 'EXPENSE' | 'REVENUE')} className="w-28">
                  <option value="EXPENSE">Expense</option>
                  <option value="REVENUE">Revenue</option>
                </Select>
                <Input value={finDesc} onChange={(e) => setFinDesc(e.target.value)} placeholder="Description" required className="flex-1 min-w-[120px]" />
                <Input type="number" step="0.01" min="0.01" value={finAmt} onChange={(e) => setFinAmt(e.target.value)} placeholder="Amount" required className="w-28" />
                <Button size="sm" variant="secondary" type="submit">Post</Button>
              </form>
            )}
          </div>
        </div>
      </div>
    </Modal>
  );
}

export function NewTaskModal({
  open,
  businessId,
  projects,
  employees,
  existingTasks,
  onClose,
  onSaved,
  onNotify,
}: {
  open: boolean;
  businessId: string;
  projects: ProjectItem[];
  employees: SimpleOption[];
  existingTasks: TaskItem[];
  onClose: () => void;
  onSaved: () => void;
  onNotify: (t: 'success' | 'error', m: string) => void;
}) {
  const [title, setTitle] = useState('');
  const [projectId, setProjectId] = useState('');
  const [assigneeEmployeeId, setAssigneeEmployeeId] = useState('');
  const [dependsOnTaskId, setDependsOnTaskId] = useState('');
  const [priority, setPriority] = useState('MEDIUM');
  const [dueDate, setDueDate] = useState('');
  const [estimatedHours, setEstimatedHours] = useState('0');
  const [description, setDescription] = useState('');
  const [saving, setSaving] = useState(false);

  const submit = async (e: React.FormEvent) => {
    e.preventDefault();
    setSaving(true);
    try {
      await apiRequest(`/api/v1/businesses/${businessId}/tasks`, {
        method: 'POST',
        body: JSON.stringify({
          title,
          projectId: projectId || null,
          assigneeEmployeeId: assigneeEmployeeId || null,
          dependsOnTaskId: dependsOnTaskId || null,
          priority,
          dueDate: dueDate || null,
          estimatedHours,
          description: description || null,
        }),
      });
      onNotify('success', 'Task created.');
      setTitle('');
      setDescription('');
      onSaved();
      onClose();
    } catch (err) {
      onNotify('error', err instanceof Error ? err.message : 'Unable to create task.');
    } finally {
      setSaving(false);
    }
  };

  return (
    <Modal open={open} title="Create Task" onClose={onClose} maxWidth="max-w-2xl">
      <form onSubmit={submit} className="space-y-4">
        <Field label="Task Title" required><Input value={title} onChange={(e) => setTitle(e.target.value)} required /></Field>
        <div className="grid grid-cols-1 sm:grid-cols-3 gap-4">
          <Field label="Project"><Select value={projectId} onChange={(e) => setProjectId(e.target.value)}><option value="">General</option>{projects.map((p) => <option key={p.id} value={p.id}>{p.projectCode} — {p.name}</option>)}</Select></Field>
          <Field label="Assignee"><Select value={assigneeEmployeeId} onChange={(e) => setAssigneeEmployeeId(e.target.value)}><option value="">Unassigned</option>{employees.map((e) => <option key={e.id} value={e.id}>{e.label}</option>)}</Select></Field>
          <Field label="Priority"><Select value={priority} onChange={(e) => setPriority(e.target.value)}><option value="LOW">Low</option><option value="MEDIUM">Medium</option><option value="HIGH">High</option><option value="URGENT">Urgent</option></Select></Field>
        </div>
        <div className="grid grid-cols-1 sm:grid-cols-3 gap-4">
          <Field label="Due Date"><Input type="date" value={dueDate} onChange={(e) => setDueDate(e.target.value)} /></Field>
          <Field label="Est. Hours"><Input type="number" step="0.5" min="0" value={estimatedHours} onChange={(e) => setEstimatedHours(e.target.value)} /></Field>
          <Field label="Depends On Task"><Select value={dependsOnTaskId} onChange={(e) => setDependsOnTaskId(e.target.value)}><option value="">None</option>{existingTasks.map((t) => <option key={t.id} value={t.id}>{t.taskNumber} — {t.title}</option>)}</Select></Field>
        </div>
        <Field label="Details"><RichTextEditor value={description} onChange={setDescription} compact /></Field>
        <div className="flex justify-end gap-2 pt-2 border-t border-slate-200">
          <Button variant="secondary" onClick={onClose}>Cancel</Button>
          <Button type="submit" disabled={saving}>{saving ? 'Saving...' : 'Create Task'}</Button>
        </div>
      </form>
    </Modal>
  );
}

export function TaskDetailModal({
  task,
  businessId,
  canEdit,
  onClose,
  onChanged,
  onNotify,
}: {
  task: TaskItem | null;
  businessId: string;
  canEdit: boolean;
  onClose: () => void;
  onChanged: () => void;
  onNotify: (t: 'success' | 'error', m: string) => void;
}) {
  const [detail, setDetail] = useState<{
    checklists: Array<{ id: string; title: string; isCompleted: boolean }>;
    comments: Array<{ id: string; authorName: string; body: string; createdAt: string }>;
  } | null>(null);
  const [chkTitle, setChkTitle] = useState('');
  const [cmtBody, setCmtBody] = useState('');

  const load = async () => {
    if (!task) return;
    try {
      const res = await apiRequest<NonNullable<typeof detail>>(`/api/v1/businesses/${businessId}/tasks/${task.id}/detail`);
      setDetail(res);
    } catch (err) {
      onNotify('error', err instanceof Error ? err.message : 'Unable to load task details.');
    }
  };

  useEffect(() => {
    if (task) load();
  }, [task?.id]); // eslint-disable-line react-hooks/exhaustive-deps

  if (!task) return null;

  const setStatus = async (status: string) => {
    await apiRequest(`/api/v1/businesses/${businessId}/tasks/${task.id}/status`, {
      method: 'PATCH',
      body: JSON.stringify({ status }),
    });
    onChanged();
    onClose();
  };

  const addChecklist = async (e: React.FormEvent) => {
    e.preventDefault();
    await apiRequest(`/api/v1/businesses/${businessId}/tasks/${task.id}/checklists`, { method: 'POST', body: JSON.stringify({ title: chkTitle }) });
    setChkTitle('');
    await load();
  };

  const toggleChk = async (id: string, isCompleted: boolean) => {
    await apiRequest(`/api/v1/businesses/${businessId}/tasks/checklists/${id}`, { method: 'PATCH', body: JSON.stringify({ isCompleted }) });
    await load();
  };

  const addComment = async (e: React.FormEvent) => {
    e.preventDefault();
    await apiRequest(`/api/v1/businesses/${businessId}/tasks/${task.id}/comments`, { method: 'POST', body: JSON.stringify({ body: cmtBody }) });
    setCmtBody('');
    await load();
  };

  return (
    <Modal open={Boolean(task)} title={`${task.taskNumber} — ${task.title}`} subtitle={`${task.projectName || 'General'} · Priority ${task.priority} · Due ${task.dueDate || '—'}`} onClose={onClose} maxWidth="max-w-2xl">
      <div className="space-y-4 text-xs">
        {canEdit && (
          <div className="flex items-center gap-2">
            <span className="text-slate-500">Status:</span>
            <Select value={task.status} onChange={(e) => setStatus(e.target.value)} className="w-40">
              {['TODO', 'IN_PROGRESS', 'REVIEW', 'DONE', 'BLOCKED'].map((s) => <option key={s} value={s}>{s}</option>)}
            </Select>
          </div>
        )}
        <div className="space-y-2">
          <h4 className="font-semibold text-slate-900">Checklist</h4>
          <div className="divide-y divide-slate-100 border border-slate-200 rounded-lg">
            {detail?.checklists.map((c) => (
              <label key={c.id} className="px-3 py-2 flex items-center gap-2 cursor-pointer">
                <input type="checkbox" checked={c.isCompleted} onChange={(e) => toggleChk(c.id, e.target.checked)} disabled={!canEdit} />
                <span className={c.isCompleted ? 'line-through text-slate-400' : 'text-slate-800'}>{c.title}</span>
              </label>
            ))}
          </div>
          {canEdit && (
            <form onSubmit={addChecklist} className="flex gap-2">
              <Input value={chkTitle} onChange={(e) => setChkTitle(e.target.value)} placeholder="Add checklist step..." required />
              <Button size="sm" variant="secondary" type="submit">Add</Button>
            </form>
          )}
        </div>
        <div className="space-y-2">
          <h4 className="font-semibold text-slate-900">Comments</h4>
          <div className="max-h-36 overflow-y-auto divide-y divide-slate-100 border border-slate-200 rounded-lg">
            {detail?.comments.map((cm) => (
              <div key={cm.id} className="px-3 py-2">
                <span className="font-semibold text-slate-900">{cm.authorName}</span>
                <p className="text-slate-700 mt-0.5">{cm.body}</p>
              </div>
            ))}
          </div>
          <form onSubmit={addComment} className="flex gap-2">
            <Input value={cmtBody} onChange={(e) => setCmtBody(e.target.value)} placeholder="Add a comment..." required />
            <Button size="sm" variant="secondary" type="submit">Post</Button>
          </form>
        </div>
      </div>
    </Modal>
  );
}

export function NewWarrantyModal({
  open,
  businessId,
  contacts,
  onClose,
  onSaved,
  onNotify,
}: {
  open: boolean;
  businessId: string;
  contacts: SimpleOption[];
  onClose: () => void;
  onSaved: () => void;
  onNotify: (t: 'success' | 'error', m: string) => void;
}) {
  const [itemName, setItemName] = useState('');
  const [contactId, setContactId] = useState('');
  const [serialNumber, setSerialNumber] = useState('');
  const [invoiceRef, setInvoiceRef] = useState('');
  const [startDate, setStartDate] = useState(todayStr());
  const [endDate, setEndDate] = useState('');
  const [coverageTerms, setCoverageTerms] = useState('');
  const [saving, setSaving] = useState(false);

  const submit = async (e: React.FormEvent) => {
    e.preventDefault();
    setSaving(true);
    try {
      await apiRequest(`/api/v1/businesses/${businessId}/warranties`, {
        method: 'POST',
        body: JSON.stringify({
          itemName,
          contactId: contactId || null,
          serialNumber: serialNumber || null,
          invoiceRef: invoiceRef || null,
          startDate,
          endDate,
          coverageTerms: coverageTerms || null,
        }),
      });
      onNotify('success', 'Warranty record registered.');
      setItemName('');
      setSerialNumber('');
      setInvoiceRef('');
      setCoverageTerms('');
      onSaved();
      onClose();
    } catch (err) {
      onNotify('error', err instanceof Error ? err.message : 'Unable to register warranty.');
    } finally {
      setSaving(false);
    }
  };

  return (
    <Modal open={open} title="Register Warranty Certificate" onClose={onClose} maxWidth="max-w-xl">
      <form onSubmit={submit} className="space-y-4">
        <Field label="Item / Equipment Name" required><Input value={itemName} onChange={(e) => setItemName(e.target.value)} required /></Field>
        <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
          <Field label="Customer / Contact"><Select value={contactId} onChange={(e) => setContactId(e.target.value)}><option value="">Select...</option>{contacts.map((c) => <option key={c.id} value={c.id}>{c.label}</option>)}</Select></Field>
          <Field label="Serial Number"><Input value={serialNumber} onChange={(e) => setSerialNumber(e.target.value)} /></Field>
        </div>
        <div className="grid grid-cols-1 sm:grid-cols-3 gap-4">
          <Field label="Invoice Ref"><Input value={invoiceRef} onChange={(e) => setInvoiceRef(e.target.value)} /></Field>
          <Field label="Start Date" required><Input type="date" value={startDate} onChange={(e) => setStartDate(e.target.value)} required /></Field>
          <Field label="End Date" required><Input type="date" value={endDate} onChange={(e) => setEndDate(e.target.value)} required /></Field>
        </div>
        <Field label="Coverage Terms"><RichTextEditor value={coverageTerms} onChange={setCoverageTerms} compact /></Field>
        <div className="flex justify-end gap-2 pt-2 border-t border-slate-200">
          <Button variant="secondary" onClick={onClose}>Cancel</Button>
          <Button type="submit" disabled={saving}>{saving ? 'Saving...' : 'Save Warranty'}</Button>
        </div>
      </form>
    </Modal>
  );
}

export function NewWarrantyClaimModal({
  warranty,
  businessId,
  onClose,
  onSaved,
  onNotify,
}: {
  warranty: WarrantyRecordItem | null;
  businessId: string;
  onClose: () => void;
  onSaved: () => void;
  onNotify: (t: 'success' | 'error', m: string) => void;
}) {
  const [issueDescription, setIssueDescription] = useState('');
  const [serviceCost, setServiceCost] = useState('0');
  const [saving, setSaving] = useState(false);

  if (!warranty) return null;

  const submit = async (e: React.FormEvent) => {
    e.preventDefault();
    setSaving(true);
    try {
      await apiRequest(`/api/v1/businesses/${businessId}/warranties/${warranty.id}/claims`, {
        method: 'POST',
        body: JSON.stringify({ claimDate: todayStr(), issueDescription, serviceCost }),
      });
      onNotify('success', `Warranty claim logged for ${warranty.warrantyNumber}.`);
      setIssueDescription('');
      onSaved();
      onClose();
    } catch (err) {
      onNotify('error', err instanceof Error ? err.message : 'Unable to log warranty claim.');
    } finally {
      setSaving(false);
    }
  };

  return (
    <Modal open={Boolean(warranty)} title={`Log Warranty Claim — ${warranty.warrantyNumber}`} onClose={onClose} maxWidth="max-w-lg">
      <form onSubmit={submit} className="space-y-4">
        <Field label="Issue Description" required><RichTextEditor value={issueDescription} onChange={setIssueDescription} compact /></Field>
        <Field label="Estimated Service Cost"><Input type="number" step="0.01" min="0" value={serviceCost} onChange={(e) => setServiceCost(e.target.value)} /></Field>
        <div className="flex justify-end gap-2 pt-2 border-t border-slate-200">
          <Button variant="secondary" onClick={onClose}>Cancel</Button>
          <Button type="submit" disabled={saving}>{saving ? 'Submitting...' : 'Open Claim'}</Button>
        </div>
      </form>
    </Modal>
  );
}

export function NewRepoDocumentModal({
  open,
  businessId,
  folders,
  onClose,
  onSaved,
  onNotify,
}: {
  open: boolean;
  businessId: string;
  folders: DocumentFolderItem[];
  onClose: () => void;
  onSaved: () => void;
  onNotify: (t: 'success' | 'error', m: string) => void;
}) {
  const [title, setTitle] = useState('');
  const [folderId, setFolderId] = useState('');
  const [category, setCategory] = useState('GENERAL');
  const [accessLevel, setAccessLevel] = useState('STANDARD');
  const [retentionYears, setRetentionYears] = useState('7');
  const [tags, setTags] = useState('');
  const [fileReference, setFileReference] = useState('');
  const [contentHtml, setContentHtml] = useState('');
  const [saving, setSaving] = useState(false);

  useEffect(() => {
    if (open && folders.length > 0 && !folderId) setFolderId(folders[0].id);
  }, [open, folders, folderId]);

  const submit = async (e: React.FormEvent) => {
    e.preventDefault();
    setSaving(true);
    try {
      await apiRequest(`/api/v1/businesses/${businessId}/documents`, {
        method: 'POST',
        body: JSON.stringify({
          title,
          folderId: folderId || null,
          category,
          accessLevel,
          retentionYears: Number(retentionYears) || 7,
          tags: tags || null,
          fileReference: fileReference || null,
          contentHtml,
        }),
      });
      onNotify('success', `Document "${title}" stored (v1).`);
      setTitle('');
      setTags('');
      setFileReference('');
      setContentHtml('');
      onSaved();
      onClose();
    } catch (err) {
      onNotify('error', err instanceof Error ? err.message : 'Unable to save document.');
    } finally {
      setSaving(false);
    }
  };

  return (
    <Modal open={open} title="Add Document to Central Vault" subtitle="Version-controlled repository with retention tracking and access classification." onClose={onClose} maxWidth="max-w-3xl">
      <form onSubmit={submit} className="space-y-4">
        <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
          <Field label="Title" required><Input value={title} onChange={(e) => setTitle(e.target.value)} required /></Field>
          <Field label="Folder"><Select value={folderId} onChange={(e) => setFolderId(e.target.value)}><option value="">Root</option>{folders.map((f) => <option key={f.id} value={f.id}>{f.name}</option>)}</Select></Field>
        </div>
        <div className="grid grid-cols-1 sm:grid-cols-3 gap-4">
          <Field label="Category"><Select value={category} onChange={(e) => setCategory(e.target.value)}>{['GENERAL', 'CONTRACT', 'POLICY', 'TAX_FILING', 'ASSET_DEED', 'PROJECT_SPEC', 'WARRANTY', 'INVOICE_COPY'].map((c) => <option key={c} value={c}>{c}</option>)}</Select></Field>
          <Field label="Access Level"><Select value={accessLevel} onChange={(e) => setAccessLevel(e.target.value)}><option value="STANDARD">Standard</option><option value="CONFIDENTIAL">Confidential</option><option value="RESTRICTED">Restricted</option></Select></Field>
          <Field label="Retention (Years)"><Input type="number" min="1" max="50" value={retentionYears} onChange={(e) => setRetentionYears(e.target.value)} /></Field>
        </div>
        <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
          <Field label="Tags (comma-separated)"><Input value={tags} onChange={(e) => setTags(e.target.value)} placeholder="e.g. lease, hq, 2026" /></Field>
          <Field label="File / Cabinet Reference"><Input value={fileReference} onChange={(e) => setFileReference(e.target.value)} placeholder="e.g. Binder B-04 / External URL" /></Field>
        </div>
        <Field label="Document Content" required><RichTextEditor value={contentHtml} onChange={setContentHtml} minHeightClass="min-h-[200px]" /></Field>
        <div className="flex justify-end gap-2 pt-2 border-t border-slate-200">
          <Button variant="secondary" onClick={onClose}>Cancel</Button>
          <Button type="submit" disabled={saving}>{saving ? 'Saving...' : 'Save Document v1'}</Button>
        </div>
      </form>
    </Modal>
  );
}

export function RepoDocumentViewerModal({
  document: doc,
  businessId,
  canEdit,
  onClose,
  onChanged,
  onNotify,
}: {
  document: RepositoryDocumentItem | null;
  businessId: string;
  canEdit: boolean;
  onClose: () => void;
  onChanged: () => void;
  onNotify: (t: 'success' | 'error', m: string) => void;
}) {
  const [versions, setVersions] = useState<DocumentVersionItem[]>([]);
  const [publishing, setPublishing] = useState(false);
  const [newContent, setNewContent] = useState('');
  const [summary, setSummary] = useState('');

  useEffect(() => {
    if (!doc) return;
    setPublishing(false);
    setNewContent(doc.contentHtml);
    setSummary('');
    apiRequest<{ versions: DocumentVersionItem[] }>(`/api/v1/businesses/${businessId}/documents/${doc.id}/versions`)
      .then((res) => setVersions(res.versions))
      .catch(() => setVersions([]));
  }, [doc, businessId]);

  if (!doc) return null;

  const publishVersion = async (e: React.FormEvent) => {
    e.preventDefault();
    try {
      await apiRequest(`/api/v1/businesses/${businessId}/documents/${doc.id}/versions`, {
        method: 'POST',
        body: JSON.stringify({ contentHtml: newContent, changeSummary: summary }),
      });
      onNotify('success', `Published v${doc.currentVersion + 1} for ${doc.documentNumber}.`);
      onChanged();
      onClose();
    } catch (err) {
      onNotify('error', err instanceof Error ? err.message : 'Unable to publish new version.');
    }
  };

  return (
    <Modal open={Boolean(doc)} title={doc.title} subtitle={`${doc.documentNumber} · v${doc.currentVersion} · ${doc.accessLevel} · Retain until ${doc.retentionUntil || '—'}`} onClose={onClose} maxWidth="max-w-4xl">
      <div className="space-y-4">
        <div className="flex justify-between items-center text-xs text-slate-500 border-b border-slate-200 pb-2 no-print">
          <span>Folder: <strong className="text-slate-800">{doc.folderName || 'Root'}</strong></span>
          <div className="flex gap-2">
            <Button size="sm" variant="secondary" onClick={() => window.print()}><Printer className="h-3.5 w-3.5" /> Print</Button>
            {canEdit && !publishing && <Button size="sm" variant="secondary" onClick={() => setPublishing(true)}>Publish New Version</Button>}
          </div>
        </div>
        {publishing ? (
          <form onSubmit={publishVersion} className="space-y-3">
            <Field label="Change Summary" required><Input value={summary} onChange={(e) => setSummary(e.target.value)} placeholder="What changed in this version?" required /></Field>
            <RichTextEditor value={newContent} onChange={setNewContent} minHeightClass="min-h-[220px]" />
            <div className="flex justify-end gap-2">
              <Button variant="secondary" onClick={() => setPublishing(false)}>Cancel</Button>
              <Button type="submit">Publish v{doc.currentVersion + 1}</Button>
            </div>
          </form>
        ) : (
          <div className="rounded-lg border border-slate-200 bg-white p-5 print:border-0 print:p-0">
            <RichTextPreview html={doc.contentHtml} />
          </div>
        )}
        <div className="border-t border-slate-200 pt-3 no-print">
          <h4 className="text-xs font-semibold text-slate-900 mb-2">Version History ({versions.length})</h4>
          <div className="divide-y divide-slate-100 border border-slate-200 rounded-lg text-xs max-h-36 overflow-y-auto">
            {versions.map((v) => (
              <div key={v.id} className="px-3 py-2 flex justify-between">
                <span><strong className="font-mono">v{v.versionNumber}</strong> — {v.changeSummary || 'Saved'}</span>
                <span className="font-mono text-slate-400">{v.createdAt.slice(0, 10)}</span>
              </div>
            ))}
          </div>
        </div>
      </div>
    </Modal>
  );
}
