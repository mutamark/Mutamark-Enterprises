import React, { useEffect, useState } from 'react';
import { Eye, Plus, RefreshCw, RotateCcw, Trash2 } from 'lucide-react';
import { apiRequest, formatDateEAT, formatMoney } from '../../lib/api.ts';
import { suggestNextAccountCode } from '../../lib/sku-barcode.ts';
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

interface AccountRow {
  id: string;
  code: string;
  name: string;
  accountType: string;
  subType: string;
  normalBalance: string;
  isControlAccount: boolean;
  isSystemAccount: boolean;
  totalDebit: string;
  totalCredit: string;
  balance: string;
}

interface PostingRule {
  id: string;
  eventKey: string;
  label: string;
  debitAccountId: string;
  creditAccountId: string;
  description: string | null;
}

interface JournalRow {
  id: string;
  entryNumber: string;
  entryDate: string;
  sourceModule: string;
  reference: string | null;
  description: string;
  status: string;
  totalDebit: string;
  totalCredit: string;
  postedAt: string;
}

interface JournalLineDetail {
  id: string;
  lineNumber: number;
  accountCode: string;
  accountName: string;
  description: string;
  debit: string;
  credit: string;
}

interface Reconciliation {
  inventorySubledgerValue: string;
  generalLedgerInventoryValue: string;
  variance: string;
  isReconciled: boolean;
}

export function AccountingCoreView({
  businessId,
  currency,
  canCreateJournal,
  canReverse,
  canManage,
  onNotify,
}: {
  businessId: string;
  currency: string;
  canCreateJournal: boolean;
  canReverse: boolean;
  canManage: boolean;
  onNotify: (type: 'success' | 'error', message: string) => void;
}) {
  const [tab, setTab] = useState<'coa' | 'journals' | 'rules'>('coa');
  const [loading, setLoading] = useState(true);
  const [accounts, setAccounts] = useState<AccountRow[]>([]);
  const [rules, setRules] = useState<PostingRule[]>([]);
  const [tb, setTb] = useState({ totalDebit: '0', totalCredit: '0', isBalanced: true });
  const [recon, setRecon] = useState<Reconciliation | null>(null);
  const [journals, setJournals] = useState<JournalRow[]>([]);

  const [inspectJournal, setInspectJournal] = useState<{ journal: JournalRow; lines: JournalLineDetail[] } | null>(null);
  const [reverseTarget, setReverseTarget] = useState<JournalRow | null>(null);
  const [accountModal, setAccountModal] = useState(false);
  const [journalModal, setJournalModal] = useState(false);
  const [saving, setSaving] = useState(false);
  const [accAutoCode, setAccAutoCode] = useState(true);

  const [newAcc, setNewAcc] = useState({ code: '', name: '', accountType: 'EXPENSE', subType: 'OPERATING_EXPENSE', normalBalance: 'DEBIT', description: '' });
  const [jForm, setJForm] = useState({
    entryDate: new Date().toISOString().slice(0, 10),
    reference: '',
    description: '',
    lines: [
      { accountId: '', description: '', debit: '0', credit: '0' },
      { accountId: '', description: '', debit: '0', credit: '0' },
    ],
  });

  const load = async () => {
    setLoading(true);
    try {
      const [accRes, jRes, rRes] = await Promise.all([
        apiRequest<{ accounts: AccountRow[]; postingRules: PostingRule[]; trialBalance: typeof tb }>(`/api/v1/businesses/${businessId}/accounting/accounts`),
        apiRequest<{ journals: JournalRow[] }>(`/api/v1/businesses/${businessId}/accounting/journals`),
        apiRequest<Reconciliation>(`/api/v1/businesses/${businessId}/accounting/reconcile-inventory`),
      ]);
      setAccounts(accRes.accounts);
      setRules(accRes.postingRules);
      setTb(accRes.trialBalance);
      setJournals(jRes.journals);
      setRecon(rRes);
    } catch (err) {
      onNotify('error', err instanceof Error ? err.message : 'Unable to load accounting core.');
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    load();
  }, [businessId]);

  const accountNameById = new Map(accounts.map((a) => [a.id, `${a.code} — ${a.name}`]));

  const openInspect = async (j: JournalRow) => {
    try {
      const res = await apiRequest<{ journal: JournalRow; lines: JournalLineDetail[] }>(
        `/api/v1/businesses/${businessId}/accounting/journals/${j.id}`,
      );
      setInspectJournal(res);
    } catch (err) {
      onNotify('error', err instanceof Error ? err.message : 'Unable to load journal entry lines.');
    }
  };

  const handleCreateAccount = async (e: React.FormEvent) => {
    e.preventDefault();
    setSaving(true);
    try {
      const res = await apiRequest<{ account: AccountRow }>(`/api/v1/businesses/${businessId}/accounting/accounts`, {
        method: 'POST',
        body: JSON.stringify({ ...newAcc, code: accAutoCode ? '' : newAcc.code.trim() }),
      });
      onNotify('success', `Added account ${res.account.code} — ${res.account.name}.`);
      setAccountModal(false);
      await load();
    } catch (err) {
      onNotify('error', err instanceof Error ? err.message : 'Unable to create account.');
    } finally {
      setSaving(false);
    }
  };

  const totalDraftDebit = jForm.lines.reduce((s, l) => s + Number(l.debit || 0), 0);
  const totalDraftCredit = jForm.lines.reduce((s, l) => s + Number(l.credit || 0), 0);
  const draftBalanced = totalDraftDebit > 0 && Math.abs(totalDraftDebit - totalDraftCredit) < 0.0001;

  const handlePostJournal = async (e: React.FormEvent) => {
    e.preventDefault();
    setSaving(true);
    try {
      await apiRequest(`/api/v1/businesses/${businessId}/accounting/journals`, {
        method: 'POST',
        body: JSON.stringify({
          entryDate: jForm.entryDate,
          reference: jForm.reference,
          description: jForm.description,
          lines: jForm.lines.map((l) => ({ ...l, debit: Number(l.debit || 0), credit: Number(l.credit || 0) })),
        }),
      });
      onNotify('success', 'Balanced journal entry posted to General Ledger.');
      setJournalModal(false);
      await load();
    } catch (err) {
      onNotify('error', err instanceof Error ? err.message : 'Unable to post journal entry.');
    } finally {
      setSaving(false);
    }
  };

  const handleReverse = async () => {
    if (!reverseTarget) return;
    setSaving(true);
    try {
      await apiRequest(`/api/v1/businesses/${businessId}/accounting/journals/${reverseTarget.id}/reverse`, {
        method: 'POST',
        body: JSON.stringify({ reason: `Controlled reversal of ${reverseTarget.entryNumber}` }),
      });
      onNotify('success', `Reversed ${reverseTarget.entryNumber} with a balanced mirror entry.`);
      setReverseTarget(null);
      await load();
    } catch (err) {
      onNotify('error', err instanceof Error ? err.message : 'Unable to reverse journal entry.');
    } finally {
      setSaving(false);
    }
  };

  return (
    <div className="space-y-6">
      <SectionHeader
        title="Accounting & General Ledger"
        subtitle="Shared double-entry posting engine backing Inventory, Procurement, Sales, POS, and Payroll. Posted entries are immutable and corrected only via reversals."
        actions={
          <>
            {canManage && (
              <Button
                variant="secondary"
                onClick={() => {
                  setAccAutoCode(true);
                  const suggested = suggestNextAccountCode('EXPENSE', accounts.map((a) => a.code));
                  setNewAcc({ code: suggested, name: '', accountType: 'EXPENSE', subType: 'OPERATING_EXPENSE', normalBalance: 'DEBIT', description: '' });
                  setAccountModal(true);
                }}
              >
                <Plus className="h-4 w-4" />
                Add Account
              </Button>
            )}
            {canCreateJournal && (
              <Button
                onClick={() => {
                  setJForm({
                    entryDate: new Date().toISOString().slice(0, 10),
                    reference: '',
                    description: '',
                    lines: [
                      { accountId: accounts[0]?.id ?? '', description: '', debit: '0', credit: '0' },
                      { accountId: accounts[1]?.id ?? '', description: '', debit: '0', credit: '0' },
                    ],
                  });
                  setJournalModal(true);
                }}
              >
                <Plus className="h-4 w-4" />
                New Journal Entry
              </Button>
            )}
          </>
        }
      />

      {/* Trial Balance & Inventory-GL Reconciliation Strip */}
      <div className="grid grid-cols-1 md:grid-cols-4 gap-px bg-slate-200 border border-slate-200 rounded-lg overflow-hidden">
        <div className="bg-white p-4">
          <p className="text-xs text-slate-500">Trial Balance Debits</p>
          <p className="mt-1 font-mono text-lg font-semibold text-slate-900 tabular-nums">{formatMoney(tb.totalDebit, currency, 2)}</p>
        </div>
        <div className="bg-white p-4">
          <p className="text-xs text-slate-500">Trial Balance Credits</p>
          <p className="mt-1 font-mono text-lg font-semibold text-slate-900 tabular-nums">{formatMoney(tb.totalCredit, currency, 2)}</p>
        </div>
        <div className="bg-white p-4">
          <p className="text-xs text-slate-500">Ledger Integrity</p>
          <p className={`mt-1 text-lg font-semibold ${tb.isBalanced ? 'text-emerald-700' : 'text-red-700'}`}>
            {tb.isBalanced ? 'Balanced' : 'Out of Balance'}
          </p>
        </div>
        <div className="bg-white p-4">
          <p className="text-xs text-slate-500">Inventory ↔ GL 1200</p>
          <p className={`mt-1 text-lg font-semibold ${recon?.isReconciled ? 'text-emerald-700' : 'text-amber-700'}`}>
            {recon?.isReconciled ? 'Reconciled' : `Variance ${formatMoney(recon?.variance, currency, 2)}`}
          </p>
        </div>
      </div>

      <div className="inline-flex items-center gap-1 p-1 rounded-lg bg-slate-100">
        {(
          [
            ['coa', 'Chart of Accounts'],
            ['journals', `Journal Entries (${journals.length})`],
            ['rules', 'Posting Rules'],
          ] as const
        ).map(([id, label]) => (
          <button
            key={id}
            type="button"
            onClick={() => setTab(id)}
            className={`px-3 py-1.5 text-xs font-medium rounded-md cursor-pointer transition-colors ${
              tab === id ? 'bg-white text-slate-900 shadow-sm' : 'text-slate-600 hover:text-slate-900'
            }`}
          >
            {label}
          </button>
        ))}
      </div>

      {loading ? (
        <SkeletonRows rows={6} cols={5} />
      ) : tab === 'coa' ? (
        <div className="overflow-x-auto rounded-lg border border-slate-200 bg-white">
          <table className="w-full text-left text-sm">
            <thead className="bg-slate-50 border-b border-slate-200 text-xs font-semibold text-slate-600">
              <tr>
                <th className="px-4 py-3">Code</th>
                <th className="px-4 py-3">Account Name</th>
                <th className="px-4 py-3">Type</th>
                <th className="px-4 py-3 text-right">Total Debit</th>
                <th className="px-4 py-3 text-right">Total Credit</th>
                <th className="px-4 py-3 text-right">Balance</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100">
              {accounts.map((a) => (
                <tr key={a.id} className="hover:bg-slate-50/70">
                  <td className="px-4 py-2.5 font-mono text-xs text-slate-700">{a.code}</td>
                  <td className="px-4 py-2.5 font-medium text-slate-900">
                    {a.name}
                    {a.isControlAccount && <span className="ml-2 text-xs font-normal text-slate-400">· Control</span>}
                  </td>
                  <td className="px-4 py-2.5 text-xs text-slate-600">{a.accountType}</td>
                  <td className="px-4 py-2.5 text-right font-mono text-xs text-slate-600 tabular-nums">{formatMoney(a.totalDebit, currency, 2)}</td>
                  <td className="px-4 py-2.5 text-right font-mono text-xs text-slate-600 tabular-nums">{formatMoney(a.totalCredit, currency, 2)}</td>
                  <td className="px-4 py-2.5 text-right font-mono text-xs font-semibold text-slate-900 tabular-nums">{formatMoney(a.balance, currency, 2)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      ) : tab === 'journals' ? (
        <div className="overflow-x-auto rounded-lg border border-slate-200 bg-white">
          <table className="w-full text-left text-sm">
            <thead className="bg-slate-50 border-b border-slate-200 text-xs font-semibold text-slate-600">
              <tr>
                <th className="px-4 py-3">Entry #</th>
                <th className="px-4 py-3">Date</th>
                <th className="px-4 py-3">Source</th>
                <th className="px-4 py-3">Description</th>
                <th className="px-4 py-3 text-right">Amount</th>
                <th className="px-4 py-3">Status</th>
                <th className="px-4 py-3 text-right">Actions</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100">
              {journals.length === 0 ? (
                <tr><td colSpan={7} className="px-4 py-8 text-center text-sm text-slate-500">No journal entries posted yet.</td></tr>
              ) : (
                journals.map((j) => (
                  <tr key={j.id} className="hover:bg-slate-50/70">
                    <td className="px-4 py-3 font-mono text-xs font-semibold text-slate-900">{j.entryNumber}</td>
                    <td className="px-4 py-3 font-mono text-xs text-slate-600 tabular-nums">{j.entryDate}</td>
                    <td className="px-4 py-3 text-xs text-slate-600">{j.sourceModule.replace('_', ' ')}</td>
                    <td className="px-4 py-3 text-xs text-slate-900 max-w-sm truncate">{j.description}</td>
                    <td className="px-4 py-3 text-right font-mono text-xs font-semibold text-slate-900 tabular-nums">{formatMoney(j.totalDebit, currency, 2)}</td>
                    <td className="px-4 py-3"><StatusText status={j.status} /></td>
                    <td className="px-4 py-3 text-right">
                      <div className="inline-flex items-center gap-1">
                        <Button size="sm" variant="ghost" onClick={() => openInspect(j)}>
                          <Eye className="h-3.5 w-3.5" />
                          Lines
                        </Button>
                        {canReverse && j.status === 'POSTED' && (
                          <Button size="sm" variant="ghost" onClick={() => setReverseTarget(j)} className="text-red-600 hover:bg-red-50">
                            <RotateCcw className="h-3.5 w-3.5" />
                            Reverse
                          </Button>
                        )}
                      </div>
                    </td>
                  </tr>
                ))
              )}
            </tbody>
          </table>
        </div>
      ) : (
        <div className="overflow-x-auto rounded-lg border border-slate-200 bg-white">
          <table className="w-full text-left text-sm">
            <thead className="bg-slate-50 border-b border-slate-200 text-xs font-semibold text-slate-600">
              <tr>
                <th className="px-4 py-3">Accounting Event</th>
                <th className="px-4 py-3">Debit Account</th>
                <th className="px-4 py-3">Credit Account</th>
                <th className="px-4 py-3">Rule Description</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100">
              {rules.map((r) => (
                <tr key={r.id} className="hover:bg-slate-50/70">
                  <td className="px-4 py-3">
                    <p className="font-medium text-slate-900">{r.label}</p>
                    <p className="font-mono text-xs text-slate-400">{r.eventKey}</p>
                  </td>
                  <td className="px-4 py-3 text-xs text-slate-800">{accountNameById.get(r.debitAccountId) ?? r.debitAccountId}</td>
                  <td className="px-4 py-3 text-xs text-slate-800">{accountNameById.get(r.creditAccountId) ?? r.creditAccountId}</td>
                  <td className="px-4 py-3 text-xs text-slate-500">{r.description || '—'}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}

      {/* Inspect Journal Modal */}
      <Modal
        open={Boolean(inspectJournal)}
        title={inspectJournal ? `${inspectJournal.journal.entryNumber} — Journal Lines` : ''}
        subtitle={inspectJournal ? `${inspectJournal.journal.description} · ${formatDateEAT(inspectJournal.journal.postedAt)}` : ''}
        onClose={() => setInspectJournal(null)}
        maxWidth="max-w-2xl"
      >
        {inspectJournal && (
          <table className="w-full text-left text-xs">
            <thead className="bg-slate-50 border-b border-slate-200 font-semibold text-slate-600">
              <tr>
                <th className="px-3 py-2">Account</th>
                <th className="px-3 py-2">Description</th>
                <th className="px-3 py-2 text-right">Debit</th>
                <th className="px-3 py-2 text-right">Credit</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100">
              {inspectJournal.lines.map((l) => (
                <tr key={l.id}>
                  <td className="px-3 py-2 font-mono text-slate-800">{l.accountCode} {l.accountName}</td>
                  <td className="px-3 py-2 text-slate-600">{l.description}</td>
                  <td className="px-3 py-2 text-right font-mono tabular-nums text-slate-900">{Number(l.debit) > 0 ? formatMoney(l.debit, currency, 2) : '—'}</td>
                  <td className="px-3 py-2 text-right font-mono tabular-nums text-slate-900">{Number(l.credit) > 0 ? formatMoney(l.credit, currency, 2) : '—'}</td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
      </Modal>

      {/* Add Account Modal */}
      <Modal open={accountModal} title="Add Ledger Account" onClose={() => setAccountModal(false)}>
        <form onSubmit={handleCreateAccount} className="space-y-4">
          <div className="grid grid-cols-1 sm:grid-cols-3 gap-4">
            <Field label="Account Code" hint={accAutoCode ? 'Auto from type series' : 'Custom code'}>
              <div className="flex gap-1.5">
                <Input
                  value={newAcc.code}
                  onChange={(e) => {
                    setAccAutoCode(false);
                    setNewAcc({ ...newAcc, code: e.target.value });
                  }}
                  placeholder="6300"
                />
                <Button
                  type="button"
                  size="sm"
                  variant="secondary"
                  onClick={() => {
                    setAccAutoCode(true);
                    setNewAcc((prev) => ({
                      ...prev,
                      code: suggestNextAccountCode(prev.accountType, accounts.map((a) => a.code)),
                    }));
                  }}
                >
                  <RefreshCw className="h-3.5 w-3.5" />
                </Button>
              </div>
            </Field>
            <div className="sm:col-span-2">
              <Field label="Account Name" required>
                <Input value={newAcc.name} onChange={(e) => setNewAcc({ ...newAcc, name: e.target.value })} placeholder="Office Rent Expense" required />
              </Field>
            </div>
          </div>
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
            <Field label="Account Type">
              <Select
                value={newAcc.accountType}
                onChange={(e) => {
                  const t = e.target.value;
                  setNewAcc((prev) => ({
                    ...prev,
                    accountType: t,
                    normalBalance: ['ASSET', 'COGS', 'EXPENSE'].includes(t) ? 'DEBIT' : 'CREDIT',
                    code: accAutoCode ? suggestNextAccountCode(t, accounts.map((a) => a.code)) : prev.code,
                  }));
                }}
              >
                <option value="ASSET">Asset</option>
                <option value="LIABILITY">Liability</option>
                <option value="EQUITY">Equity</option>
                <option value="REVENUE">Revenue</option>
                <option value="COGS">Cost of Sales</option>
                <option value="EXPENSE">Expense</option>
              </Select>
            </Field>
            <Field label="Normal Balance">
              <Select value={newAcc.normalBalance} onChange={(e) => setNewAcc({ ...newAcc, normalBalance: e.target.value })}>
                <option value="DEBIT">Debit</option>
                <option value="CREDIT">Credit</option>
              </Select>
            </Field>
          </div>
          <div className="flex justify-end gap-2 pt-3 border-t border-slate-200">
            <Button variant="secondary" onClick={() => setAccountModal(false)}>Cancel</Button>
            <Button type="submit" disabled={saving}>{saving ? 'Saving...' : 'Create Account'}</Button>
          </div>
        </form>
      </Modal>

      {/* Manual Journal Entry Modal */}
      <Modal open={journalModal} title="Post Manual Journal Entry" onClose={() => setJournalModal(false)} maxWidth="max-w-3xl">
        <form onSubmit={handlePostJournal} className="space-y-4">
          <div className="grid grid-cols-1 sm:grid-cols-3 gap-4">
            <Field label="Entry Date" required>
              <Input type="date" value={jForm.entryDate} onChange={(e) => setJForm({ ...jForm, entryDate: e.target.value })} required />
            </Field>
            <Field label="Reference">
              <Input value={jForm.reference} onChange={(e) => setJForm({ ...jForm, reference: e.target.value })} placeholder="ADJ-01" />
            </Field>
            <Field label="Description" required>
              <Input value={jForm.description} onChange={(e) => setJForm({ ...jForm, description: e.target.value })} required />
            </Field>
          </div>

          <div className="space-y-2">
            {jForm.lines.map((line, idx) => (
              <div key={idx} className="grid grid-cols-12 gap-2 items-center">
                <div className="col-span-4">
                  <Select
                    value={line.accountId}
                    onChange={(e) => {
                      const next = [...jForm.lines];
                      next[idx] = { ...line, accountId: e.target.value };
                      setJForm({ ...jForm, lines: next });
                    }}
                  >
                    {accounts.map((a) => <option key={a.id} value={a.id}>{a.code} — {a.name}</option>)}
                  </Select>
                </div>
                <div className="col-span-3">
                  <Input
                    placeholder="Line note"
                    value={line.description}
                    onChange={(e) => {
                      const next = [...jForm.lines];
                      next[idx] = { ...line, description: e.target.value };
                      setJForm({ ...jForm, lines: next });
                    }}
                    required
                  />
                </div>
                <div className="col-span-2">
                  <Input
                    type="number"
                    step="0.01"
                    min="0"
                    placeholder="Debit"
                    value={line.debit}
                    onChange={(e) => {
                      const next = [...jForm.lines];
                      next[idx] = { ...line, debit: e.target.value, credit: Number(e.target.value) > 0 ? '0' : line.credit };
                      setJForm({ ...jForm, lines: next });
                    }}
                  />
                </div>
                <div className="col-span-2">
                  <Input
                    type="number"
                    step="0.01"
                    min="0"
                    placeholder="Credit"
                    value={line.credit}
                    onChange={(e) => {
                      const next = [...jForm.lines];
                      next[idx] = { ...line, credit: e.target.value, debit: Number(e.target.value) > 0 ? '0' : line.debit };
                      setJForm({ ...jForm, lines: next });
                    }}
                  />
                </div>
                <div className="col-span-1 flex justify-end">
                  {jForm.lines.length > 2 && (
                    <Button type="button" size="sm" variant="ghost" onClick={() => setJForm({ ...jForm, lines: jForm.lines.filter((_, i) => i !== idx) })} className="text-red-600">
                      <Trash2 className="h-3.5 w-3.5" />
                    </Button>
                  )}
                </div>
              </div>
            ))}
          </div>

          <div className="flex items-center justify-between pt-2 border-t border-slate-200 text-xs">
            <Button
              type="button"
              size="sm"
              variant="secondary"
              onClick={() => setJForm({ ...jForm, lines: [...jForm.lines, { accountId: accounts[0]?.id ?? '', description: '', debit: '0', credit: '0' }] })}
            >
              + Add Line
            </Button>
            <div className="font-mono tabular-nums space-x-4">
              <span>DR: {formatMoney(totalDraftDebit, currency, 2)}</span>
              <span>CR: {formatMoney(totalDraftCredit, currency, 2)}</span>
              <span className={draftBalanced ? 'text-emerald-700 font-semibold' : 'text-red-600 font-semibold'}>
                {draftBalanced ? 'Balanced' : 'Unbalanced'}
              </span>
            </div>
          </div>

          <div className="flex justify-end gap-2">
            <Button variant="secondary" onClick={() => setJournalModal(false)}>Cancel</Button>
            <Button type="submit" disabled={saving || !draftBalanced}>{saving ? 'Posting...' : 'Post Journal Entry'}</Button>
          </div>
        </form>
      </Modal>

      <ConfirmDialog
        open={Boolean(reverseTarget)}
        title={`Reverse ${reverseTarget?.entryNumber}?`}
        message="This creates a new balanced mirror journal entry and marks the original entry as Reversed. Original ledger lines are never deleted."
        confirmLabel="Post Reversal"
        danger
        loading={saving}
        onConfirm={handleReverse}
        onCancel={() => setReverseTarget(null)}
      />
    </div>
  );
}
