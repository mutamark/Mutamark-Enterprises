import React, { useEffect, useRef, useState } from 'react';
import { AlertTriangle, CheckCircle2, KeyRound, Plus, ShieldCheck, Trash2 } from 'lucide-react';
import { apiRequest, formatMoney } from '../../../lib/api.ts';
import { generateUpperSnakeCode } from '../../../lib/sku-barcode.ts';
import { Button, Field, Input, Modal, Select, StatusText } from '../../ui/Primitives.tsx';
import { RichTextEditor, RichTextPreview } from '../../ui/RichTextEditor.tsx';
import {
  ENTITY_TYPES,
  formatVerificationClass,
  ROLE_CODE_OPTIONS,
  SIGNATURE_KIND_META,
  type ApprovalActionItem,
  type ApprovalRequestItem,
  type ApprovalWorkflowItem,
  type ApprovalWorkflowStepItem,
  type DocumentSignatureItem,
  type PortalRequestItem,
  type SignatureKind,
  type SignatureProfileItem,
  type SignatureVerificationResult,
  type SimpleContactOption,
  type SimpleUserOption,
} from './Phase8Types.ts';

// -----------------------------------------------------------------------------
// Browser Web Crypto helpers (ECDSA P-256 keygen + SPKI PEM export + signing)
// Private keys stay strictly in browser custody and are NEVER sent to the server.
// -----------------------------------------------------------------------------
function arrayBufferToBase64(buffer: ArrayBuffer): string {
  const bytes = new Uint8Array(buffer);
  let binary = '';
  for (let i = 0; i < bytes.byteLength; i += 1) {
    binary += String.fromCharCode(bytes[i]);
  }
  return window.btoa(binary);
}

function wrapPem(base64: string, label: string): string {
  const lines = base64.match(/.{1,64}/g) ?? [];
  return `-----BEGIN ${label}-----\n${lines.join('\n')}\n-----END ${label}-----`;
}

async function generateBrowserEcdsaKeypair(): Promise<{ publicKeyPem: string; privateKeyJwk: string }> {
  const keyPair = await window.crypto.subtle.generateKey(
    { name: 'ECDSA', namedCurve: 'P-256' },
    true,
    ['sign', 'verify'],
  );
  const spki = await window.crypto.subtle.exportKey('spki', keyPair.publicKey);
  const privateJwk = await window.crypto.subtle.exportKey('jwk', keyPair.privateKey);
  return {
    publicKeyPem: wrapPem(arrayBufferToBase64(spki), 'PUBLIC KEY'),
    privateKeyJwk: JSON.stringify(privateJwk),
  };
}

async function signDigestWithBrowserKey(privateKeyJwkText: string, contentSha256: string): Promise<string> {
  const jwk = JSON.parse(privateKeyJwkText) as JsonWebKey;
  const privateKey = await window.crypto.subtle.importKey(
    'jwk',
    jwk,
    { name: 'ECDSA', namedCurve: 'P-256' },
    false,
    ['sign'],
  );
  const data = new TextEncoder().encode(contentSha256);
  const signature = await window.crypto.subtle.sign(
    { name: 'ECDSA', hash: { name: 'SHA-256' } },
    privateKey,
    data,
  );
  return arrayBufferToBase64(signature);
}

// -----------------------------------------------------------------------------
// 1. NEW / EDIT APPROVAL WORKFLOW MODAL
// -----------------------------------------------------------------------------
export function WorkflowEditorModal({
  open,
  businessId,
  editing,
  users,
  onClose,
  onSaved,
  onNotify,
}: {
  open: boolean;
  businessId: string;
  editing: ApprovalWorkflowItem | null;
  users: SimpleUserOption[];
  onClose: () => void;
  onSaved: () => void;
  onNotify: (t: 'success' | 'error', m: string) => void;
}) {
  const [code, setCode] = useState('');
  const [name, setName] = useState('');
  const [entityType, setEntityType] = useState<string>('PURCHASE_ORDER');
  const [minAmount, setMinAmount] = useState('0');
  const [escalationHours, setEscalationHours] = useState('48');
  const [description, setDescription] = useState('');
  const [steps, setSteps] = useState<ApprovalWorkflowStepItem[]>([
    {
      stepOrder: 1,
      stepName: 'Level 1 Review',
      approverRoleCode: 'BRANCH_MANAGER',
      approverUserId: null,
      escalationRoleCode: 'BUSINESS_ADMIN',
      escalationUserId: null,
      minAmount: '0',
      slaHours: 24,
      canDelegate: true,
      requireSignature: false,
    },
  ]);
  const [autoCode, setAutoCode] = useState(true);
  const [saving, setSaving] = useState(false);

  useEffect(() => {
    if (!open) return;
    if (editing) {
      setAutoCode(false);
      setCode(editing.code);
      setName(editing.name);
      setEntityType(editing.entityType);
      setMinAmount(editing.minAmount);
      setEscalationHours(String(editing.escalationHours));
      setDescription(editing.description ?? '');
      setSteps(
        editing.steps.length > 0
          ? editing.steps.map((s) => ({ ...s }))
          : [
              {
                stepOrder: 1,
                stepName: 'Level 1 Review',
                approverRoleCode: 'BRANCH_MANAGER',
                approverUserId: null,
                escalationRoleCode: 'BUSINESS_ADMIN',
                escalationUserId: null,
                minAmount: '0',
                slaHours: 24,
                canDelegate: true,
                requireSignature: false,
              },
            ],
      );
    } else {
      setAutoCode(true);
      setCode('');
      setName('');
      setEntityType('PURCHASE_ORDER');
      setMinAmount('0');
      setEscalationHours('48');
      setDescription('');
      setSteps([
        {
          stepOrder: 1,
          stepName: 'Level 1 Review',
          approverRoleCode: 'BRANCH_MANAGER',
          approverUserId: null,
          escalationRoleCode: 'BUSINESS_ADMIN',
          escalationUserId: null,
          minAmount: '0',
          slaHours: 24,
          canDelegate: true,
          requireSignature: false,
        },
      ]);
    }
  }, [open, editing]);

  const addStep = () => {
    setSteps((prev) => [
      ...prev,
      {
        stepOrder: prev.length + 1,
        stepName: `Level ${prev.length + 1} Approval`,
        approverRoleCode: 'BUSINESS_ADMIN',
        approverUserId: null,
        escalationRoleCode: 'SUPER_ADMIN',
        escalationUserId: null,
        minAmount: '0',
        slaHours: 48,
        canDelegate: true,
        requireSignature: false,
      },
    ]);
  };

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setSaving(true);
    try {
      const payload = {
        code,
        name,
        entityType,
        minAmount,
        escalationHours: Number(escalationHours) || 48,
        description,
        isActive: true,
        steps: steps.map((s, idx) => ({ ...s, stepOrder: idx + 1, slaHours: Number(s.slaHours) || 24 })),
      };
      if (editing) {
        await apiRequest(`/api/v1/businesses/${businessId}/approvals/workflows/${editing.id}`, {
          method: 'PUT',
          body: JSON.stringify(payload),
        });
        onNotify('success', `Updated approval workflow ${editing.code}.`);
      } else {
        const res = await apiRequest<{ workflow?: { code?: string } }>(`/api/v1/businesses/${businessId}/approvals/workflows`, {
          method: 'POST',
          body: JSON.stringify(payload),
        });
        onNotify('success', `Created approval workflow ${res?.workflow?.code || code.toUpperCase() || name}.`);
      }
      onSaved();
      onClose();
    } catch (err) {
      onNotify('error', err instanceof Error ? err.message : 'Unable to save workflow.');
    } finally {
      setSaving(false);
    }
  };

  return (
    <Modal
      open={open}
      onClose={onClose}
      title={editing ? `Edit Workflow · ${editing.code}` : 'New Approval Workflow'}
      subtitle="Configure multi-level authorization chains, SLA escalation rules, and signature gates."
      maxWidth="max-w-3xl"
    >
      <form onSubmit={handleSubmit} className="space-y-4">
        <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
          <Field label="Workflow Code" hint={editing ? 'Immutable code' : autoCode ? 'Auto from name' : 'Custom code'}>
            <Input
              value={code}
              onChange={(e) => {
                setAutoCode(false);
                setCode(e.target.value.toUpperCase());
              }}
              disabled={Boolean(editing)}
              placeholder="Auto-generated if blank"
            />
          </Field>
          <Field label="Workflow Name" required>
            <Input
              value={name}
              onChange={(e) => {
                const nextName = e.target.value;
                setName(nextName);
                if (!editing && autoCode) {
                  setCode(nextName.trim() ? generateUpperSnakeCode(nextName, [], 32) : '');
                }
              }}
              placeholder="High-Value PO Approval"
              required
            />
          </Field>
          <Field label="Document / Entity Type" required>
            <Select value={entityType} onChange={(e) => setEntityType(e.target.value)}>
              {ENTITY_TYPES.map((et) => (
                <option key={et} value={et}>
                  {et.replace(/_/g, ' ')}
                </option>
              ))}
            </Select>
          </Field>
        </div>

        <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
          <Field label="Minimum Amount Threshold">
            <Input type="number" step="0.01" value={minAmount} onChange={(e) => setMinAmount(e.target.value)} />
          </Field>
          <Field label="Default Escalation SLA (Hours)">
            <Input type="number" min="1" value={escalationHours} onChange={(e) => setEscalationHours(e.target.value)} />
          </Field>
        </div>

        <Field label="Description & Policy Notes">
          <RichTextEditor value={description} onChange={setDescription} placeholder="Describe when this approval chain applies..." minHeightClass="min-h-[90px]" />
        </Field>

        <div className="border-t border-slate-200 pt-4 space-y-3">
          <div className="flex items-center justify-between">
            <h3 className="text-sm font-semibold text-slate-900">Approval Levels ({steps.length})</h3>
            <Button size="sm" variant="secondary" onClick={addStep}>
              <Plus className="h-3.5 w-3.5" /> Add Level
            </Button>
          </div>
          {steps.map((step, idx) => (
            <div key={idx} className="rounded-lg border border-slate-200 p-3 bg-slate-50/70 space-y-2.5">
              <div className="flex items-center justify-between gap-2">
                <span className="text-xs font-semibold text-slate-700">Level {idx + 1}</span>
                {steps.length > 1 && (
                  <button
                    type="button"
                    onClick={() => setSteps((prev) => prev.filter((_, i) => i !== idx))}
                    className="text-xs text-red-600 hover:text-red-700 flex items-center gap-1 cursor-pointer"
                  >
                    <Trash2 className="h-3.5 w-3.5" /> Remove
                  </button>
                )}
              </div>
              <div className="grid grid-cols-1 sm:grid-cols-3 gap-2.5">
                <Field label="Step Name" required>
                  <Input
                    value={step.stepName}
                    onChange={(e) =>
                      setSteps((prev) => prev.map((s, i) => (i === idx ? { ...s, stepName: e.target.value } : s)))
                    }
                    required
                  />
                </Field>
                <Field label="Approver Role">
                  <Select
                    value={step.approverRoleCode ?? ''}
                    onChange={(e) =>
                      setSteps((prev) =>
                        prev.map((s, i) => (i === idx ? { ...s, approverRoleCode: e.target.value || null } : s)),
                      )
                    }
                  >
                    <option value="">Specific user only</option>
                    {ROLE_CODE_OPTIONS.map((r) => (
                      <option key={r.code} value={r.code}>
                        {r.label}
                      </option>
                    ))}
                  </Select>
                </Field>
                <Field label="Named Approver (Optional)">
                  <Select
                    value={step.approverUserId ?? ''}
                    onChange={(e) =>
                      setSteps((prev) =>
                        prev.map((s, i) => (i === idx ? { ...s, approverUserId: e.target.value || null } : s)),
                      )
                    }
                  >
                    <option value="">Any holder of role</option>
                    {users.map((u) => (
                      <option key={u.id} value={u.id}>
                        {u.fullName}
                      </option>
                    ))}
                  </Select>
                </Field>
              </div>
              <div className="grid grid-cols-1 sm:grid-cols-3 gap-2.5 items-center">
                <Field label="Min Amount for Level">
                  <Input
                    type="number"
                    step="0.01"
                    value={step.minAmount}
                    onChange={(e) =>
                      setSteps((prev) => prev.map((s, i) => (i === idx ? { ...s, minAmount: e.target.value } : s)))
                    }
                  />
                </Field>
                <Field label="SLA (Hours)">
                  <Input
                    type="number"
                    min="1"
                    value={step.slaHours}
                    onChange={(e) =>
                      setSteps((prev) =>
                        prev.map((s, i) => (i === idx ? { ...s, slaHours: Number(e.target.value) || 24 } : s)),
                      )
                    }
                  />
                </Field>
                <div className="flex flex-col gap-1 pt-4 text-xs text-slate-700">
                  <label className="flex items-center gap-2 cursor-pointer">
                    <input
                      type="checkbox"
                      checked={step.canDelegate}
                      onChange={(e) =>
                        setSteps((prev) => prev.map((s, i) => (i === idx ? { ...s, canDelegate: e.target.checked } : s)))
                      }
                    />
                    Allow delegation
                  </label>
                  <label className="flex items-center gap-2 cursor-pointer">
                    <input
                      type="checkbox"
                      checked={step.requireSignature}
                      onChange={(e) =>
                        setSteps((prev) =>
                          prev.map((s, i) => (i === idx ? { ...s, requireSignature: e.target.checked } : s)),
                        )
                      }
                    />
                    Require signature before approval
                  </label>
                </div>
              </div>
            </div>
          ))}
        </div>

        <div className="flex justify-end gap-2 pt-3 border-t border-slate-200">
          <Button variant="secondary" onClick={onClose}>
            Cancel
          </Button>
          <Button type="submit" disabled={saving}>
            {saving ? 'Saving...' : editing ? 'Update Workflow' : 'Create Workflow'}
          </Button>
        </div>
      </form>
    </Modal>
  );
}

// -----------------------------------------------------------------------------
// 2. NEW APPROVAL REQUEST MODAL
// -----------------------------------------------------------------------------
export function NewApprovalRequestModal({
  open,
  businessId,
  currency,
  workflows,
  onClose,
  onSaved,
  onNotify,
}: {
  open: boolean;
  businessId: string;
  currency: string;
  workflows: ApprovalWorkflowItem[];
  onClose: () => void;
  onSaved: () => void;
  onNotify: (t: 'success' | 'error', m: string) => void;
}) {
  const [entityType, setEntityType] = useState('PURCHASE_ORDER');
  const [workflowId, setWorkflowId] = useState('');
  const [entityReference, setEntityReference] = useState('');
  const [title, setTitle] = useState('');
  const [amount, setAmount] = useState('0');
  const [priority, setPriority] = useState('NORMAL');
  const [description, setDescription] = useState('');
  const [saving, setSaving] = useState(false);

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setSaving(true);
    try {
      await apiRequest(`/api/v1/businesses/${businessId}/approvals/requests`, {
        method: 'POST',
        body: JSON.stringify({
          entityType,
          workflowId: workflowId || undefined,
          entityReference: entityReference || undefined,
          title,
          amount,
          currency,
          priority,
          description,
        }),
      });
      onNotify('success', 'Approval request submitted.');
      setTitle('');
      setEntityReference('');
      setDescription('');
      setAmount('0');
      onSaved();
      onClose();
    } catch (err) {
      onNotify('error', err instanceof Error ? err.message : 'Failed to submit approval request.');
    } finally {
      setSaving(false);
    }
  };

  return (
    <Modal open={open} onClose={onClose} title="Submit Approval Request" subtitle="Routes automatically through the active approval chain for the selected document type." maxWidth="max-w-2xl">
      <form onSubmit={handleSubmit} className="space-y-4">
        <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
          <Field label="Entity Type" required>
            <Select value={entityType} onChange={(e) => setEntityType(e.target.value)}>
              {ENTITY_TYPES.map((et) => (
                <option key={et} value={et}>
                  {et.replace(/_/g, ' ')}
                </option>
              ))}
            </Select>
          </Field>
          <Field label="Specific Workflow (Optional)">
            <Select value={workflowId} onChange={(e) => setWorkflowId(e.target.value)}>
              <option value="">Auto-match by type & amount</option>
              {workflows.filter((w) => w.isActive).map((w) => (
                <option key={w.id} value={w.id}>
                  {w.code} — {w.name}
                </option>
              ))}
            </Select>
          </Field>
        </div>
        <Field label="Request Title" required>
          <Input value={title} onChange={(e) => setTitle(e.target.value)} placeholder="e.g. Approve PO-2026-0014 for Packaging Material" required />
        </Field>
        <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
          <Field label="Document Reference">
            <Input value={entityReference} onChange={(e) => setEntityReference(e.target.value)} placeholder="PO-2026-0014" />
          </Field>
          <Field label={`Amount (${currency})`}>
            <Input type="number" step="0.01" min="0" value={amount} onChange={(e) => setAmount(e.target.value)} />
          </Field>
          <Field label="Priority">
            <Select value={priority} onChange={(e) => setPriority(e.target.value)}>
              <option value="LOW">Low</option>
              <option value="NORMAL">Normal</option>
              <option value="HIGH">High</option>
              <option value="URGENT">Urgent</option>
            </Select>
          </Field>
        </div>
        <Field label="Business Justification">
          <RichTextEditor value={description} onChange={setDescription} placeholder="Provide context, vendor comparison notes, or budget justification..." minHeightClass="min-h-[110px]" />
        </Field>
        <div className="flex justify-end gap-2 pt-3 border-t border-slate-200">
          <Button variant="secondary" onClick={onClose}>
            Cancel
          </Button>
          <Button type="submit" disabled={saving}>
            {saving ? 'Submitting...' : 'Submit Request'}
          </Button>
        </div>
      </form>
    </Modal>
  );
}

// -----------------------------------------------------------------------------
// 3. APPROVAL DETAIL & ACTION MODAL
// -----------------------------------------------------------------------------
export function ApprovalDetailModal({
  open,
  businessId,
  requestId,
  users,
  canApprove,
  canReject,
  canSign,
  onClose,
  onChanged,
  onRequestSign,
  onNotify,
}: {
  open: boolean;
  businessId: string;
  requestId: string | null;
  users: SimpleUserOption[];
  canApprove: boolean;
  canReject: boolean;
  canSign: boolean;
  onClose: () => void;
  onChanged: () => void;
  onRequestSign: (req: ApprovalRequestItem) => void;
  onNotify: (t: 'success' | 'error', m: string) => void;
}) {
  const [data, setData] = useState<{
    request: ApprovalRequestItem;
    workflow?: ApprovalWorkflowItem;
    steps: ApprovalWorkflowStepItem[];
    actions: ApprovalActionItem[];
    signatures: DocumentSignatureItem[];
  } | null>(null);
  const [comment, setComment] = useState('');
  const [delegateUserId, setDelegateUserId] = useState('');
  const [busy, setBusy] = useState(false);

  const load = async () => {
    if (!requestId) return;
    try {
      const res = await apiRequest<{
        request: ApprovalRequestItem;
        workflow?: ApprovalWorkflowItem;
        steps: ApprovalWorkflowStepItem[];
        actions: ApprovalActionItem[];
        signatures: DocumentSignatureItem[];
      }>(`/api/v1/businesses/${businessId}/approvals/requests/${requestId}`);
      setData(res);
    } catch (err) {
      onNotify('error', err instanceof Error ? err.message : 'Unable to load request details.');
    }
  };

  useEffect(() => {
    if (open && requestId) {
      setComment('');
      setDelegateUserId('');
      void load();
    }
  }, [open, requestId]);

  const act = async (action: 'APPROVE' | 'REJECT' | 'COMMENT' | 'DELEGATE' | 'ESCALATE' | 'CANCEL') => {
    if (!requestId) return;
    setBusy(true);
    try {
      await apiRequest(`/api/v1/businesses/${businessId}/approvals/requests/${requestId}/action`, {
        method: 'POST',
        body: JSON.stringify({
          action,
          comment: comment || null,
          delegateToUserId: action === 'DELEGATE' ? delegateUserId || null : null,
        }),
      });
      onNotify('success', `Recorded ${action.toLowerCase()} action.`);
      setComment('');
      await load();
      onChanged();
    } catch (err) {
      onNotify('error', err instanceof Error ? err.message : 'Action failed.');
    } finally {
      setBusy(false);
    }
  };

  if (!data) {
    return (
      <Modal open={open} onClose={onClose} title="Approval Request" maxWidth="max-w-3xl">
        <p className="text-sm text-slate-500 py-8 text-center">Loading request timeline...</p>
      </Modal>
    );
  }

  const r = data.request;
  const active = ['PENDING', 'ESCALATED'].includes(r.status);

  return (
    <Modal
      open={open}
      onClose={onClose}
      title={`${r.requestNumber} · ${r.title}`}
      subtitle={`${r.entityType.replace(/_/g, ' ')} · ${r.currency} ${formatMoney(r.amount)}`}
      maxWidth="max-w-3xl"
    >
      <div className="space-y-5">
        <div className="grid grid-cols-2 sm:grid-cols-4 gap-3 border-b border-slate-200 pb-4 text-xs">
          <div>
            <p className="text-slate-500">Status</p>
            <StatusText status={r.status} />
          </div>
          <div>
            <p className="text-slate-500">Current Level</p>
            <p className="font-semibold text-slate-900 tabular-nums">
              Step {r.currentStepOrder} of {r.totalSteps}
            </p>
          </div>
          <div>
            <p className="text-slate-500">Reference</p>
            <p className="font-mono text-slate-800">{r.entityReference ?? '—'}</p>
          </div>
          <div>
            <p className="text-slate-500">SLA Due</p>
            <p className="text-slate-800 tabular-nums">{r.dueAt ? new Date(r.dueAt).toLocaleString() : '—'}</p>
          </div>
        </div>

        {r.description && (
          <div>
            <h4 className="text-xs font-semibold text-slate-700 mb-1.5">Request Justification</h4>
            <div className="rounded-lg border border-slate-200 bg-slate-50 p-3 text-sm">
              <RichTextPreview html={r.description} />
            </div>
          </div>
        )}

        <div>
          <h4 className="text-xs font-semibold text-slate-700 mb-2">Authorization Chain</h4>
          <div className="grid grid-cols-1 sm:grid-cols-3 gap-2">
            {data.steps.map((s) => {
              const isCurrent = active && s.stepOrder === r.currentStepOrder;
              const isPast = r.status === 'APPROVED' || s.stepOrder < r.currentStepOrder;
              return (
                <div
                  key={s.stepOrder}
                  className={`rounded-lg border p-2.5 text-xs ${
                    isCurrent ? 'border-[#1d63b8] bg-blue-50/50' : isPast ? 'border-emerald-200 bg-emerald-50/40' : 'border-slate-200 bg-white'
                  }`}
                >
                  <p className="font-semibold text-slate-900">
                    {s.stepOrder}. {s.stepName}
                  </p>
                  <p className="text-slate-600 mt-0.5">{s.approverRoleCode ?? 'Named User'}</p>
                  {s.requireSignature && <p className="text-[11px] text-amber-700 mt-1">Signature required</p>}
                </div>
              );
            })}
          </div>
        </div>

        {data.signatures.length > 0 && (
          <div>
            <h4 className="text-xs font-semibold text-slate-700 mb-2">Recorded Signatures</h4>
            <div className="divide-y divide-slate-200 border border-slate-200 rounded-lg">
              {data.signatures.map((sig) => (
                <div key={sig.id} className="p-2.5 text-xs flex items-center justify-between gap-2">
                  <div>
                    <p className="font-semibold text-slate-900">
                      {sig.signatureNumber} · {sig.signerName}
                    </p>
                    <p className="text-slate-500">{formatVerificationClass(sig.verificationClass)}</p>
                  </div>
                  <span className="font-mono text-[11px] text-slate-500">{sig.contentSha256.slice(0, 12)}...</span>
                </div>
              ))}
            </div>
          </div>
        )}

        <div>
          <h4 className="text-xs font-semibold text-slate-700 mb-2">Immutable Action History</h4>
          <div className="divide-y divide-slate-200 border border-slate-200 rounded-lg max-h-48 overflow-y-auto">
            {data.actions.map((a) => (
              <div key={a.id} className="p-3 text-xs space-y-1">
                <div className="flex items-center justify-between gap-2">
                  <span className="font-semibold text-slate-900">
                    {a.action} · {a.actorName} {a.stepName ? `(${a.stepName})` : ''}
                  </span>
                  <span className="text-slate-400 tabular-nums">{new Date(a.createdAt).toLocaleString()}</span>
                </div>
                {a.comment && <RichTextPreview html={a.comment} className="text-slate-600" />}
              </div>
            ))}
          </div>
        </div>

        <div className="border-t border-slate-200 pt-4 space-y-3">
          <Field label="Comment / Rejection Reason">
            <RichTextEditor value={comment} onChange={setComment} placeholder="Add approval notes, conditions, or a comment..." minHeightClass="min-h-[85px]" />
          </Field>
          <div className="flex flex-wrap items-center gap-2 justify-between">
            <div className="flex flex-wrap items-center gap-2">
              {active && canApprove && (
                <>
                  <Button size="sm" disabled={busy} onClick={() => act('APPROVE')}>
                    Approve Step
                  </Button>
                  <Button size="sm" variant="secondary" disabled={busy} onClick={() => act('ESCALATE')}>
                    Escalate
                  </Button>
                </>
              )}
              {active && canReject && (
                <Button size="sm" variant="danger" disabled={busy} onClick={() => act('REJECT')}>
                  Reject
                </Button>
              )}
              {active && canSign && (
                <Button size="sm" variant="secondary" disabled={busy} onClick={() => onRequestSign(r)}>
                  Record Signature
                </Button>
              )}
              <Button size="sm" variant="ghost" disabled={busy || !comment.trim()} onClick={() => act('COMMENT')}>
                Add Comment
              </Button>
            </div>
            {active && canApprove && (
              <div className="flex items-center gap-1.5">
                <Select value={delegateUserId} onChange={(e) => setDelegateUserId(e.target.value)} className="text-xs py-1.5 w-40">
                  <option value="">Delegate to...</option>
                  {users.map((u) => (
                    <option key={u.id} value={u.id}>
                      {u.fullName}
                    </option>
                  ))}
                </Select>
                <Button size="sm" variant="secondary" disabled={busy || !delegateUserId} onClick={() => act('DELEGATE')}>
                  Delegate
                </Button>
              </div>
            )}
          </div>
        </div>
      </div>
    </Modal>
  );
}

// -----------------------------------------------------------------------------
// 4. NEW DELEGATION MODAL
// -----------------------------------------------------------------------------
export function NewDelegationModal({
  open,
  businessId,
  users,
  onClose,
  onSaved,
  onNotify,
}: {
  open: boolean;
  businessId: string;
  users: SimpleUserOption[];
  onClose: () => void;
  onSaved: () => void;
  onNotify: (t: 'success' | 'error', m: string) => void;
}) {
  const today = new Date().toISOString().slice(0, 10);
  const [delegateUserId, setDelegateUserId] = useState('');
  const [entityType, setEntityType] = useState('');
  const [startDate, setStartDate] = useState(today);
  const [endDate, setEndDate] = useState(today);
  const [reason, setReason] = useState('');
  const [saving, setSaving] = useState(false);

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setSaving(true);
    try {
      await apiRequest(`/api/v1/businesses/${businessId}/approvals/delegations`, {
        method: 'POST',
        body: JSON.stringify({ delegateUserId, entityType: entityType || null, startDate, endDate, reason }),
      });
      onNotify('success', 'Approval delegation created.');
      onSaved();
      onClose();
    } catch (err) {
      onNotify('error', err instanceof Error ? err.message : 'Unable to create delegation.');
    } finally {
      setSaving(false);
    }
  };

  return (
    <Modal open={open} onClose={onClose} title="Create Approval Delegation" subtitle="Temporarily authorize a colleague to act on your pending approvals." maxWidth="max-w-lg">
      <form onSubmit={handleSubmit} className="space-y-4">
        <Field label="Delegate User" required>
          <Select value={delegateUserId} onChange={(e) => setDelegateUserId(e.target.value)} required>
            <option value="">Select user...</option>
            {users.map((u) => (
              <option key={u.id} value={u.id}>
                {u.fullName} ({u.email})
              </option>
            ))}
          </Select>
        </Field>
        <Field label="Scope (Document Type)">
          <Select value={entityType} onChange={(e) => setEntityType(e.target.value)}>
            <option value="">All Approval Types</option>
            {ENTITY_TYPES.map((et) => (
              <option key={et} value={et}>
                {et.replace(/_/g, ' ')}
              </option>
            ))}
          </Select>
        </Field>
        <div className="grid grid-cols-2 gap-3">
          <Field label="Start Date" required>
            <Input type="date" value={startDate} onChange={(e) => setStartDate(e.target.value)} required />
          </Field>
          <Field label="End Date" required>
            <Input type="date" value={endDate} onChange={(e) => setEndDate(e.target.value)} required />
          </Field>
        </div>
        <Field label="Reason / Handover Note">
          <RichTextEditor value={reason} onChange={setReason} placeholder="e.g. Annual leave handover..." minHeightClass="min-h-[80px]" />
        </Field>
        <div className="flex justify-end gap-2 pt-3 border-t border-slate-200">
          <Button variant="secondary" onClick={onClose}>
            Cancel
          </Button>
          <Button type="submit" disabled={saving}>
            {saving ? 'Saving...' : 'Save Delegation'}
          </Button>
        </div>
      </form>
    </Modal>
  );
}

// -----------------------------------------------------------------------------
// 5. NEW SIGNATURE PROFILE MODAL (STRICT SRS p.13 DISTINCTION)
// -----------------------------------------------------------------------------
export function NewSignatureProfileModal({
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
  const [label, setLabel] = useState('');
  const [kind, setKind] = useState<SignatureKind>('ELECTRONIC_APPROVAL');
  const [imageDataUrl, setImageDataUrl] = useState('');
  const [publicKeyPem, setPublicKeyPem] = useState('');
  const [generatedPrivateJwk, setGeneratedPrivateJwk] = useState('');
  const [saving, setSaving] = useState(false);

  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const drawing = useRef(false);

  useEffect(() => {
    if (!open) return;
    setLabel('');
    setKind('ELECTRONIC_APPROVAL');
    setImageDataUrl('');
    setPublicKeyPem('');
    setGeneratedPrivateJwk('');
  }, [open]);

  const startDraw = (e: React.MouseEvent<HTMLCanvasElement>) => {
    drawing.current = true;
    const ctx = canvasRef.current?.getContext('2d');
    if (!ctx || !canvasRef.current) return;
    const rect = canvasRef.current.getBoundingClientRect();
    ctx.beginPath();
    ctx.lineWidth = 2;
    ctx.lineCap = 'round';
    ctx.strokeStyle = '#0f172a';
    ctx.moveTo(e.clientX - rect.left, e.clientY - rect.top);
  };

  const drawMove = (e: React.MouseEvent<HTMLCanvasElement>) => {
    if (!drawing.current || !canvasRef.current) return;
    const ctx = canvasRef.current.getContext('2d');
    if (!ctx) return;
    const rect = canvasRef.current.getBoundingClientRect();
    ctx.lineTo(e.clientX - rect.left, e.clientY - rect.top);
    ctx.stroke();
  };

  const endDraw = () => {
    if (!drawing.current || !canvasRef.current) return;
    drawing.current = false;
    setImageDataUrl(canvasRef.current.toDataURL('image/png'));
  };

  const clearCanvas = () => {
    const ctx = canvasRef.current?.getContext('2d');
    if (ctx && canvasRef.current) {
      ctx.clearRect(0, 0, canvasRef.current.width, canvasRef.current.height);
    }
    setImageDataUrl('');
  };

  const handleUploadImage = (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;
    if (!['image/png', 'image/jpeg'].includes(file.type)) {
      onNotify('error', 'Only PNG or JPEG images are allowed (SVG is blocked for security).');
      return;
    }
    const reader = new FileReader();
    reader.onload = () => {
      if (typeof reader.result === 'string') setImageDataUrl(reader.result);
    };
    reader.readAsDataURL(file);
  };

  const handleGenerateKeypair = async () => {
    try {
      const pair = await generateBrowserEcdsaKeypair();
      setPublicKeyPem(pair.publicKeyPem);
      setGeneratedPrivateJwk(pair.privateKeyJwk);
      onNotify('success', 'Generated ECDSA P-256 keypair in browser. Save the private key securely — it is never sent to the server.');
    } catch (err) {
      onNotify('error', err instanceof Error ? err.message : 'Web Crypto key generation unavailable.');
    }
  };

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setSaving(true);
    try {
      await apiRequest(`/api/v1/businesses/${businessId}/signatures/profiles`, {
        method: 'POST',
        body: JSON.stringify({
          label,
          signatureKind: kind,
          imageDataUrl: kind === 'VISUAL_IMAGE' ? imageDataUrl : undefined,
          publicKeyPem: kind === 'CRYPTOGRAPHIC_CERT' ? publicKeyPem : undefined,
        }),
      });
      onNotify('success', `Saved ${SIGNATURE_KIND_META[kind].label} profile.`);
      onSaved();
      onClose();
    } catch (err) {
      onNotify('error', err instanceof Error ? err.message : 'Failed to save signature profile.');
    } finally {
      setSaving(false);
    }
  };

  return (
    <Modal open={open} onClose={onClose} title="Create Signature Profile" subtitle="Each signature method is strictly classified so visual images are never misrepresented as cryptographic proof." maxWidth="max-w-xl">
      <form onSubmit={handleSubmit} className="space-y-4">
        <Field label="Profile Label" required>
          <Input value={label} onChange={(e) => setLabel(e.target.value)} placeholder="e.g. Executive Sign-Off Key" required />
        </Field>
        <Field label="Signature Type" required>
          <Select value={kind} onChange={(e) => setKind(e.target.value as SignatureKind)}>
            <option value="ELECTRONIC_APPROVAL">Electronic Approval (Authenticated Record + SHA-256 Digest)</option>
            <option value="VISUAL_IMAGE">Visual Signature Image (Appearance Only — NOT Cryptographic)</option>
            <option value="CRYPTOGRAPHIC_CERT">Cryptographic Digital Signature (ECDSA P-256 Public Key)</option>
          </Select>
        </Field>

        <div className={`rounded-lg border p-3 text-xs ${kind === 'VISUAL_IMAGE' ? 'border-amber-200 bg-amber-50 text-amber-900' : kind === 'CRYPTOGRAPHIC_CERT' ? 'border-emerald-200 bg-emerald-50 text-emerald-900' : 'border-blue-200 bg-blue-50 text-blue-900'}`}>
          <p className="font-semibold">{SIGNATURE_KIND_META[kind].label}</p>
          <p className="mt-0.5">{SIGNATURE_KIND_META[kind].shortNote}</p>
        </div>

        {kind === 'VISUAL_IMAGE' && (
          <div className="space-y-2.5">
            <p className="text-xs font-medium text-slate-700">Draw signature below or upload PNG/JPEG:</p>
            <canvas
              ref={canvasRef}
              width={460}
              height={130}
              onMouseDown={startDraw}
              onMouseMove={drawMove}
              onMouseUp={endDraw}
              onMouseLeave={endDraw}
              className="w-full h-[130px] border border-slate-300 rounded-lg bg-white cursor-crosshair"
            />
            <div className="flex items-center justify-between gap-2">
              <input type="file" accept="image/png,image/jpeg" onChange={handleUploadImage} className="text-xs text-slate-600" />
              <Button size="sm" variant="ghost" onClick={clearCanvas}>
                Clear pad
              </Button>
            </div>
            {imageDataUrl && (
              <div className="border border-slate-200 rounded-lg p-2 bg-slate-50 flex items-center gap-3">
                <img src={imageDataUrl} alt="Signature preview" className="h-12 object-contain bg-white border border-slate-200 rounded px-2" />
                <span className="text-[11px] text-amber-800 font-medium">Preview · Classified as Visual Only (Not Cryptographic)</span>
              </div>
            )}
          </div>
        )}

        {kind === 'CRYPTOGRAPHIC_CERT' && (
          <div className="space-y-3">
            <Button size="sm" variant="secondary" onClick={handleGenerateKeypair}>
              <KeyRound className="h-3.5 w-3.5" /> Generate ECDSA P-256 Keypair in Browser
            </Button>
            <Field label="SPKI Public Key (PEM)" required hint="Registered on the server for real cryptographic signature verification.">
              <textarea
                value={publicKeyPem}
                onChange={(e) => setPublicKeyPem(e.target.value)}
                rows={4}
                required
                placeholder="-----BEGIN PUBLIC KEY-----"
                className="w-full rounded-lg border border-slate-200 px-3 py-2 font-mono text-[11px] text-slate-800"
              />
            </Field>
            {generatedPrivateJwk && (
              <div className="rounded-lg border border-amber-300 bg-amber-50 p-3 space-y-1.5">
                <p className="text-xs font-semibold text-amber-900">Copy & Store Your Private Key JWK Now</p>
                <p className="text-[11px] text-amber-800">This private key is generated locally and never transmitted to the server. Paste it when signing cryptographically.</p>
                <textarea readOnly value={generatedPrivateJwk} rows={3} className="w-full rounded border border-amber-200 bg-white p-2 font-mono text-[10px]" />
              </div>
            )}
          </div>
        )}

        <div className="flex justify-end gap-2 pt-3 border-t border-slate-200">
          <Button variant="secondary" onClick={onClose}>
            Cancel
          </Button>
          <Button type="submit" disabled={saving}>
            {saving ? 'Saving...' : 'Save Profile'}
          </Button>
        </div>
      </form>
    </Modal>
  );
}

// -----------------------------------------------------------------------------
// 6. SIGN DOCUMENT MODAL
// -----------------------------------------------------------------------------
export function SignDocumentModal({
  open,
  businessId,
  profiles,
  prefill,
  onClose,
  onSigned,
  onNotify,
}: {
  open: boolean;
  businessId: string;
  profiles: SignatureProfileItem[];
  prefill?: { entityType: string; entityId: string; entityReference: string; content?: string } | null;
  onClose: () => void;
  onSigned: () => void;
  onNotify: (t: 'success' | 'error', m: string) => void;
}) {
  const [entityType, setEntityType] = useState('DOCUMENT');
  const [entityId, setEntityId] = useState('');
  const [entityReference, setEntityReference] = useState('');
  const [documentVersion, setDocumentVersion] = useState('1');
  const [content, setContent] = useState('');
  const [kind, setKind] = useState<SignatureKind>('ELECTRONIC_APPROVAL');
  const [profileId, setProfileId] = useState('');
  const [privateKeyJwk, setPrivateKeyJwk] = useState('');
  const [reason, setReason] = useState('Approved and signed.');
  const [saving, setSaving] = useState(false);

  useEffect(() => {
    if (!open) return;
    if (prefill) {
      setEntityType(prefill.entityType);
      setEntityId(prefill.entityId);
      setEntityReference(prefill.entityReference);
      setContent(prefill.content ?? '');
    } else {
      setEntityType('DOCUMENT');
      setEntityId('');
      setEntityReference('');
      setContent('');
    }
    setDocumentVersion('1');
    setReason('Reviewed and signed.');
    setPrivateKeyJwk('');
  }, [open, prefill]);

  const matchingProfiles = profiles.filter((p) => p.signatureKind === kind);

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setSaving(true);
    try {
      let cryptographicSignatureB64: string | undefined;
      if (kind === 'CRYPTOGRAPHIC_CERT') {
        if (!privateKeyJwk.trim()) {
          throw new Error('Paste your ECDSA P-256 private key JWK to compute a real cryptographic signature in the browser.');
        }
        const digestRes = await apiRequest<{ contentSha256: string }>(
          `/api/v1/businesses/${businessId}/signatures/digest`,
          {
            method: 'POST',
            body: JSON.stringify({
              entityType,
              entityId: entityId || entityReference,
              entityReference,
              documentVersion: Number(documentVersion) || 1,
              content,
            }),
          },
        );
        cryptographicSignatureB64 = await signDigestWithBrowserKey(privateKeyJwk, digestRes.contentSha256);
      }

      const res = await apiRequest<{ signature: DocumentSignatureItem }>(
        `/api/v1/businesses/${businessId}/signatures/sign`,
        {
          method: 'POST',
          body: JSON.stringify({
            entityType,
            entityId: entityId || entityReference,
            entityReference,
            documentVersion: Number(documentVersion) || 1,
            content,
            signatureKind: kind,
            signatureProfileId: profileId || null,
            cryptographicSignatureB64,
            reason,
          }),
        },
      );
      onNotify('success', `Signed ${res.signature.entityReference} as ${res.signature.signatureNumber} (${formatVerificationClass(res.signature.verificationClass)}).`);
      onSigned();
      onClose();
    } catch (err) {
      onNotify('error', err instanceof Error ? err.message : 'Signing failed.');
    } finally {
      setSaving(false);
    }
  };

  return (
    <Modal open={open} onClose={onClose} title="Sign Document / Record" subtitle="Records tamper-evident SHA-256 digest and chain hash with explicit verification classification." maxWidth="max-w-xl">
      <form onSubmit={handleSubmit} className="space-y-4">
        <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
          <Field label="Entity Type" required>
            <Select value={entityType} onChange={(e) => setEntityType(e.target.value)}>
              {['DOCUMENT', 'HR_DOCUMENT', 'APPROVAL_REQUEST', 'PURCHASE_ORDER', 'SALES_INVOICE', 'QUOTATION'].map((t) => (
                <option key={t} value={t}>
                  {t.replace(/_/g, ' ')}
                </option>
              ))}
            </Select>
          </Field>
          <Field label="Reference" required>
            <Input value={entityReference} onChange={(e) => setEntityReference(e.target.value)} placeholder="DOC-2026-0001" required />
          </Field>
          <Field label="Version">
            <Input type="number" min="1" value={documentVersion} onChange={(e) => setDocumentVersion(e.target.value)} />
          </Field>
        </div>

        <Field label="Entity ID (Optional — defaults to reference)">
          <Input value={entityId} onChange={(e) => setEntityId(e.target.value)} placeholder="Record UUID or identifier" />
        </Field>

        <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
          <Field label="Signing Method" required>
            <Select value={kind} onChange={(e) => { setKind(e.target.value as SignatureKind); setProfileId(''); }}>
              <option value="ELECTRONIC_APPROVAL">Electronic Approval (SHA-256)</option>
              <option value="VISUAL_IMAGE">Visual Image (NOT Cryptographic)</option>
              <option value="CRYPTOGRAPHIC_CERT">Cryptographic ECDSA P-256</option>
            </Select>
          </Field>
          <Field label="Signature Profile">
            <Select value={profileId} onChange={(e) => setProfileId(e.target.value)} required={kind !== 'ELECTRONIC_APPROVAL'}>
              <option value="">{kind === 'ELECTRONIC_APPROVAL' ? 'Default electronic record' : 'Select profile...'}</option>
              {matchingProfiles.map((p) => (
                <option key={p.id} value={p.id}>
                  {p.label}
                </option>
              ))}
            </Select>
          </Field>
        </div>

        {kind === 'CRYPTOGRAPHIC_CERT' && (
          <Field label="Local Private Key JWK (never sent to server)" required>
            <textarea
              value={privateKeyJwk}
              onChange={(e) => setPrivateKeyJwk(e.target.value)}
              rows={3}
              required
              placeholder='{"kty":"EC","crv":"P-256",...}'
              className="w-full rounded-lg border border-slate-200 px-3 py-2 font-mono text-[11px]"
            />
          </Field>
        )}

        <Field label="Content Snapshot / Summary to Hash">
          <RichTextEditor value={content} onChange={setContent} placeholder="Paste or summarize the exact content covered by this signature digest..." minHeightClass="min-h-[90px]" />
        </Field>

        <Field label="Signing Reason">
          <Input value={reason} onChange={(e) => setReason(e.target.value)} />
        </Field>

        <div className="flex justify-end gap-2 pt-3 border-t border-slate-200">
          <Button variant="secondary" onClick={onClose}>
            Cancel
          </Button>
          <Button type="submit" disabled={saving}>
            {saving ? 'Signing...' : 'Record Signature'}
          </Button>
        </div>
      </form>
    </Modal>
  );
}

// -----------------------------------------------------------------------------
// 7. VERIFY SIGNATURE CHAIN MODAL
// -----------------------------------------------------------------------------
export function VerifyChainModal({
  open,
  verification,
  entityLabel,
  onClose,
}: {
  open: boolean;
  verification: SignatureVerificationResult | null;
  entityLabel: string;
  onClose: () => void;
}) {
  return (
    <Modal open={open} onClose={onClose} title={`Signature Integrity Check · ${entityLabel}`} maxWidth="max-w-lg">
      {!verification ? (
        <p className="text-sm text-slate-500">Verifying signature chain...</p>
      ) : (
        <div className="space-y-4">
          <div className={`rounded-lg border p-3.5 flex items-start gap-2.5 text-sm ${verification.intact ? 'border-emerald-200 bg-emerald-50 text-emerald-900' : 'border-red-200 bg-red-50 text-red-900'}`}>
            {verification.intact ? <CheckCircle2 className="h-5 w-5 shrink-0 mt-0.5" /> : <AlertTriangle className="h-5 w-5 shrink-0 mt-0.5" />}
            <div>
              <p className="font-semibold">{verification.intact ? 'Hash Chain Intact' : 'Integrity Issues Detected'}</p>
              <p className="text-xs mt-0.5">
                Inspected {verification.total} signature record(s) with SHA-256 chain verification and asymmetric re-checks.
              </p>
            </div>
          </div>

          <div className="grid grid-cols-3 gap-2 text-center text-xs">
            <div className="rounded-lg border border-emerald-200 p-2.5">
              <p className="text-lg font-semibold tabular-nums text-emerald-800">{verification.verifiedCryptographic}</p>
              <p className="text-slate-600">Crypto Verified</p>
            </div>
            <div className="rounded-lg border border-blue-200 p-2.5">
              <p className="text-lg font-semibold tabular-nums text-blue-800">{verification.electronicApprovals}</p>
              <p className="text-slate-600">Electronic Only</p>
            </div>
            <div className="rounded-lg border border-amber-200 p-2.5">
              <p className="text-lg font-semibold tabular-nums text-amber-800">{verification.visualOnlyCount}</p>
              <p className="text-slate-600">Visual (Not Crypto)</p>
            </div>
          </div>

          {verification.issues.length > 0 && (
            <ul className="text-xs text-red-700 list-disc pl-5 space-y-1">
              {verification.issues.map((iss, idx) => (
                <li key={idx}>{iss}</li>
              ))}
            </ul>
          )}

          <div className="flex justify-end">
            <Button variant="secondary" onClick={onClose}>
              Close
            </Button>
          </div>
        </div>
      )}
    </Modal>
  );
}

// -----------------------------------------------------------------------------
// 8. PORTAL ACCOUNT INVITE MODAL
// -----------------------------------------------------------------------------
export function NewPortalAccountModal({
  open,
  businessId,
  portalType,
  contacts,
  onClose,
  onSaved,
  onNotify,
}: {
  open: boolean;
  businessId: string;
  portalType: 'CUSTOMER' | 'SUPPLIER';
  contacts: SimpleContactOption[];
  onClose: () => void;
  onSaved: () => void;
  onNotify: (t: 'success' | 'error', m: string) => void;
}) {
  const [contactId, setContactId] = useState('');
  const [email, setEmail] = useState('');
  const [displayName, setDisplayName] = useState('');
  const [notes, setNotes] = useState('');
  const [rawToken, setRawToken] = useState('');
  const [saving, setSaving] = useState(false);

  const eligibleContacts = contacts.filter((c) => c.contactType === portalType || c.contactType === 'BOTH');

  useEffect(() => {
    if (!open) return;
    setContactId('');
    setEmail('');
    setDisplayName('');
    setNotes('');
    setRawToken('');
  }, [open]);

  const handlePickContact = (id: string) => {
    setContactId(id);
    const c = eligibleContacts.find((x) => x.id === id);
    if (c) {
      setDisplayName(c.name);
      if (c.email) setEmail(c.email);
    }
  };

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setSaving(true);
    try {
      const res = await apiRequest<{ oneTimeInviteToken: string }>(`/api/v1/businesses/${businessId}/portals/accounts`, {
        method: 'POST',
        body: JSON.stringify({ contactId, portalType, email, displayName, notes, activateImmediately: true }),
      });
      setRawToken(res.oneTimeInviteToken);
      onNotify('success', `${portalType === 'CUSTOMER' ? 'Customer' : 'Supplier'} portal account registered.`);
      onSaved();
    } catch (err) {
      onNotify('error', err instanceof Error ? err.message : 'Unable to register portal account.');
    } finally {
      setSaving(false);
    }
  };

  return (
    <Modal open={open} onClose={onClose} title={`Register ${portalType === 'CUSTOMER' ? 'Customer' : 'Supplier'} Portal Account`} subtitle="Generates a single-use SHA-256-hashed invite token stored securely." maxWidth="max-w-lg">
      {rawToken ? (
        <div className="space-y-4">
          <div className="rounded-lg border border-emerald-200 bg-emerald-50 p-3.5 text-xs text-emerald-900 space-y-2">
            <p className="font-semibold flex items-center gap-1.5">
              <ShieldCheck className="h-4 w-4" /> Portal Account Active — One-Time Invite Token
            </p>
            <p>Copy this invite token now. Only its SHA-256 hash is stored in PostgreSQL and it will not be shown again.</p>
            <Input readOnly value={rawToken} className="font-mono text-xs bg-white" />
          </div>
          <div className="flex justify-end">
            <Button onClick={onClose}>Done</Button>
          </div>
        </div>
      ) : (
        <form onSubmit={handleSubmit} className="space-y-4">
          <Field label={portalType === 'CUSTOMER' ? 'Customer' : 'Supplier'} required>
            <Select value={contactId} onChange={(e) => handlePickContact(e.target.value)} required>
              <option value="">Select {portalType.toLowerCase()}...</option>
              {eligibleContacts.map((c) => (
                <option key={c.id} value={c.id}>
                  {c.code} — {c.name}
                </option>
              ))}
            </Select>
          </Field>
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
            <Field label="Portal Email" required>
              <Input type="email" value={email} onChange={(e) => setEmail(e.target.value)} required />
            </Field>
            <Field label="Display Name" required>
              <Input value={displayName} onChange={(e) => setDisplayName(e.target.value)} required />
            </Field>
          </div>
          <Field label="Onboarding Notes">
            <RichTextEditor value={notes} onChange={setNotes} placeholder="Scope or portal terms..." minHeightClass="min-h-[80px]" />
          </Field>
          <div className="flex justify-end gap-2 pt-3 border-t border-slate-200">
            <Button variant="secondary" onClick={onClose}>
              Cancel
            </Button>
            <Button type="submit" disabled={saving}>
              {saving ? 'Creating...' : 'Create Account'}
            </Button>
          </div>
        </form>
      )}
    </Modal>
  );
}

// -----------------------------------------------------------------------------
// 9. NEW PORTAL REQUEST / SUBMISSION MODAL
// -----------------------------------------------------------------------------
export function NewPortalRequestModal({
  open,
  businessId,
  portalType,
  contactId,
  onClose,
  onSaved,
  onNotify,
}: {
  open: boolean;
  businessId: string;
  portalType: 'CUSTOMER' | 'SUPPLIER';
  contactId: string;
  onClose: () => void;
  onSaved: () => void;
  onNotify: (t: 'success' | 'error', m: string) => void;
}) {
  const [requestType, setRequestType] = useState(portalType === 'CUSTOMER' ? 'ENQUIRY' : 'DELIVERY_NOTICE');
  const [subject, setSubject] = useState('');
  const [referenceNumber, setReferenceNumber] = useState('');
  const [amount, setAmount] = useState('');
  const [expectedDate, setExpectedDate] = useState('');
  const [bodyHtml, setBodyHtml] = useState('');
  const [saving, setSaving] = useState(false);

  const options =
    portalType === 'CUSTOMER'
      ? [
          { v: 'ENQUIRY', l: 'General Enquiry' },
          { v: 'SERVICE_REQUEST', l: 'Service Request' },
          { v: 'QUOTE_FEEDBACK', l: 'Quotation Feedback / Acceptance' },
          { v: 'SUPPORT', l: 'Support Ticket' },
        ]
      : [
          { v: 'DELIVERY_NOTICE', l: 'Delivery Dispatch Notice' },
          { v: 'INVOICE_SUBMISSION', l: 'Supplier Invoice Submission' },
          { v: 'QUOTE_FEEDBACK', l: 'RFQ Quotation Submission' },
          { v: 'DOCUMENT_SUBMISSION', l: 'Compliance Document Upload' },
        ];

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setSaving(true);
    try {
      await apiRequest(`/api/v1/businesses/${businessId}/portals/requests`, {
        method: 'POST',
        body: JSON.stringify({
          portalType,
          contactId,
          requestType,
          subject,
          bodyHtml,
          referenceNumber: referenceNumber || null,
          amount: amount || null,
          expectedDate: expectedDate || null,
        }),
      });
      onNotify('success', 'Portal submission recorded.');
      setSubject('');
      setBodyHtml('');
      setReferenceNumber('');
      setAmount('');
      onSaved();
      onClose();
    } catch (err) {
      onNotify('error', err instanceof Error ? err.message : 'Unable to submit request.');
    } finally {
      setSaving(false);
    }
  };

  return (
    <Modal open={open} onClose={onClose} title={`New ${portalType === 'CUSTOMER' ? 'Customer' : 'Supplier'} Portal Submission`} maxWidth="max-w-xl">
      <form onSubmit={handleSubmit} className="space-y-4">
        <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
          <Field label="Submission Type" required>
            <Select value={requestType} onChange={(e) => setRequestType(e.target.value)}>
              {options.map((o) => (
                <option key={o.v} value={o.v}>
                  {o.l}
                </option>
              ))}
            </Select>
          </Field>
          <Field label="Reference (PO / Quote / Invoice)">
            <Input value={referenceNumber} onChange={(e) => setReferenceNumber(e.target.value)} placeholder="e.g. PO-2026-0001" />
          </Field>
        </div>
        <Field label="Subject" required>
          <Input value={subject} onChange={(e) => setSubject(e.target.value)} required />
        </Field>
        <div className="grid grid-cols-2 gap-3">
          <Field label="Amount (Optional)">
            <Input type="number" step="0.01" value={amount} onChange={(e) => setAmount(e.target.value)} />
          </Field>
          <Field label="Expected Date (Optional)">
            <Input type="date" value={expectedDate} onChange={(e) => setExpectedDate(e.target.value)} />
          </Field>
        </div>
        <Field label="Details" required>
          <RichTextEditor value={bodyHtml} onChange={setBodyHtml} placeholder="Enter full details, tracking numbers, or enquiry notes..." minHeightClass="min-h-[110px]" />
        </Field>
        <div className="flex justify-end gap-2 pt-3 border-t border-slate-200">
          <Button variant="secondary" onClick={onClose}>
            Cancel
          </Button>
          <Button type="submit" disabled={saving}>
            {saving ? 'Submitting...' : 'Submit'}
          </Button>
        </div>
      </form>
    </Modal>
  );
}

// -----------------------------------------------------------------------------
// 10. RESPOND TO PORTAL REQUEST MODAL
// -----------------------------------------------------------------------------
export function RespondPortalRequestModal({
  open,
  businessId,
  request,
  onClose,
  onSaved,
  onNotify,
}: {
  open: boolean;
  businessId: string;
  request: PortalRequestItem | null;
  onClose: () => void;
  onSaved: () => void;
  onNotify: (t: 'success' | 'error', m: string) => void;
}) {
  const [status, setStatus] = useState('RESPONDED');
  const [staffResponseHtml, setStaffResponseHtml] = useState('');
  const [saving, setSaving] = useState(false);

  useEffect(() => {
    if (!open || !request) return;
    setStatus(request.status === 'OPEN' ? 'RESPONDED' : request.status);
    setStaffResponseHtml(request.staffResponseHtml ?? '');
  }, [open, request]);

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!request) return;
    setSaving(true);
    try {
      await apiRequest(`/api/v1/businesses/${businessId}/portals/requests/${request.id}/respond`, {
        method: 'POST',
        body: JSON.stringify({ status, staffResponseHtml }),
      });
      onNotify('success', `Updated ${request.requestNumber} -> ${status}.`);
      onSaved();
      onClose();
    } catch (err) {
      onNotify('error', err instanceof Error ? err.message : 'Unable to send response.');
    } finally {
      setSaving(false);
    }
  };

  if (!request) return null;

  return (
    <Modal open={open} onClose={onClose} title={`${request.requestNumber} · ${request.subject}`} subtitle={`${request.portalType} · ${request.requestType.replace(/_/g, ' ')}`} maxWidth="max-w-xl">
      <div className="space-y-4">
        <div className="rounded-lg border border-slate-200 bg-slate-50 p-3 text-sm">
          <RichTextPreview html={request.bodyHtml} />
        </div>
        <form onSubmit={handleSubmit} className="space-y-4">
          <Field label="Status">
            <Select value={status} onChange={(e) => setStatus(e.target.value)}>
              <option value="IN_REVIEW">In Review</option>
              <option value="RESPONDED">Responded</option>
              <option value="RESOLVED">Resolved</option>
              <option value="CLOSED">Closed</option>
            </Select>
          </Field>
          <Field label="Staff Response">
            <RichTextEditor value={staffResponseHtml} onChange={setStaffResponseHtml} placeholder="Write response visible on the portal..." minHeightClass="min-h-[110px]" />
          </Field>
          <div className="flex justify-end gap-2 pt-3 border-t border-slate-200">
            <Button variant="secondary" onClick={onClose}>
              Cancel
            </Button>
            <Button type="submit" disabled={saving}>
              {saving ? 'Saving...' : 'Save Response'}
            </Button>
          </div>
        </form>
      </div>
    </Modal>
  );
}

// -----------------------------------------------------------------------------
// 11. NEW SUPPLIER BANK CHANGE REQUEST MODAL (SRS p.13 DUAL CONTROL)
// -----------------------------------------------------------------------------
export function NewBankChangeModal({
  open,
  businessId,
  suppliers,
  defaultSupplierId,
  onClose,
  onSaved,
  onNotify,
}: {
  open: boolean;
  businessId: string;
  suppliers: SimpleContactOption[];
  defaultSupplierId?: string;
  onClose: () => void;
  onSaved: () => void;
  onNotify: (t: 'success' | 'error', m: string) => void;
}) {
  const [supplierId, setSupplierId] = useState(defaultSupplierId ?? '');
  const [bankName, setBankName] = useState('');
  const [accountName, setAccountName] = useState('');
  const [accountNumber, setAccountNumber] = useState('');
  const [branchName, setBranchName] = useState('');
  const [swiftCode, setSwiftCode] = useState('');
  const [mobileMoneyProvider, setMobileMoneyProvider] = useState('');
  const [mobileMoneyNumber, setMobileMoneyNumber] = useState('');
  const [reason, setReason] = useState('');
  const [saving, setSaving] = useState(false);

  useEffect(() => {
    if (open) setSupplierId(defaultSupplierId ?? '');
  }, [open, defaultSupplierId]);

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setSaving(true);
    try {
      await apiRequest(`/api/v1/businesses/${businessId}/portals/bank-changes`, {
        method: 'POST',
        body: JSON.stringify({
          supplierId,
          bankName,
          accountName,
          accountNumber,
          branchName: branchName || null,
          swiftCode: swiftCode || null,
          mobileMoneyProvider: mobileMoneyProvider || null,
          mobileMoneyNumber: mobileMoneyNumber || null,
          reason,
        }),
      });
      onNotify('success', 'Supplier bank change submitted for independent verification and authorization.');
      onSaved();
      onClose();
    } catch (err) {
      onNotify('error', err instanceof Error ? err.message : 'Unable to submit bank change request.');
    } finally {
      setSaving(false);
    }
  };

  return (
    <Modal open={open} onClose={onClose} title="Request Supplier Bank Detail Change" subtitle="Dual-control protection: requires independent verification AND separate authorization before taking effect." maxWidth="max-w-xl">
      <form onSubmit={handleSubmit} className="space-y-4">
        <div className="rounded-lg border border-amber-200 bg-amber-50 p-3 text-xs text-amber-900">
          Submitted bank details will NOT modify the supplier master until verified by Finance and authorized by Management.
        </div>
        <Field label="Supplier" required>
          <Select value={supplierId} onChange={(e) => setSupplierId(e.target.value)} required>
            <option value="">Select supplier...</option>
            {suppliers.map((s) => (
              <option key={s.id} value={s.id}>
                {s.code} — {s.name}
              </option>
            ))}
          </Select>
        </Field>
        <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
          <Field label="Bank Name" required>
            <Input value={bankName} onChange={(e) => setBankName(e.target.value)} placeholder="CRDB / NMB / Stanbic" required />
          </Field>
          <Field label="Account Name" required>
            <Input value={accountName} onChange={(e) => setAccountName(e.target.value)} required />
          </Field>
        </div>
        <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
          <Field label="Account Number" required>
            <Input value={accountNumber} onChange={(e) => setAccountNumber(e.target.value)} required />
          </Field>
          <Field label="Branch">
            <Input value={branchName} onChange={(e) => setBranchName(e.target.value)} />
          </Field>
          <Field label="SWIFT Code">
            <Input value={swiftCode} onChange={(e) => setSwiftCode(e.target.value)} />
          </Field>
        </div>
        <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
          <Field label="Mobile Money Provider">
            <Select value={mobileMoneyProvider} onChange={(e) => setMobileMoneyProvider(e.target.value)}>
              <option value="">None</option>
              <option value="M-Pesa">M-Pesa</option>
              <option value="Airtel Money">Airtel Money</option>
              <option value="Mixx by Yas">Mixx by Yas (Tigo Pesa)</option>
              <option value="HaloPesa">HaloPesa</option>
            </Select>
          </Field>
          <Field label="Mobile Money Number">
            <Input value={mobileMoneyNumber} onChange={(e) => setMobileMoneyNumber(e.target.value)} placeholder="+255..." />
          </Field>
        </div>
        <Field label="Reason & Call-Back Contact Evidence" required>
          <RichTextEditor value={reason} onChange={setReason} placeholder="Explain why bank details are changing and provide official confirmation reference..." minHeightClass="min-h-[90px]" />
        </Field>
        <div className="flex justify-end gap-2 pt-3 border-t border-slate-200">
          <Button variant="secondary" onClick={onClose}>
            Cancel
          </Button>
          <Button type="submit" disabled={saving}>
            {saving ? 'Submitting...' : 'Submit for Verification'}
          </Button>
        </div>
      </form>
    </Modal>
  );
}
