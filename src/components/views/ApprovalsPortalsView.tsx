import { useCallback, useEffect, useState } from 'react';
import {
  Bell,
  CheckCheck,
  Download,
  Eye,
  KeyRound,
  Plus,
  ShieldAlert,
  ShieldCheck,
  Stamp,
  Trash2,
} from 'lucide-react';
import { apiRequest, exportToCsv, formatMoney } from '../../lib/api.ts';
import {
  Button,
  EmptyState,
  SectionHeader,
  Select,
  SkeletonRows,
  StatusText,
} from '../ui/Primitives.tsx';
import { RichTextPreview } from '../ui/RichTextEditor.tsx';
import {
  ApprovalDetailModal,
  NewApprovalRequestModal,
  NewBankChangeModal,
  NewDelegationModal,
  NewPortalAccountModal,
  NewPortalRequestModal,
  NewSignatureProfileModal,
  RespondPortalRequestModal,
  SignDocumentModal,
  VerifyChainModal,
  WorkflowEditorModal,
} from './phase8/Phase8Modals.tsx';
import {
  formatVerificationClass,
  maskAccountNumber,
  SIGNATURE_KIND_META,
  type ApprovalDelegationItem,
  type ApprovalRequestItem,
  type ApprovalWorkflowItem,
  type DocumentSignatureItem,
  type Phase8Summary,
  type PortalAccountItem,
  type PortalRequestItem,
  type SignatureProfileItem,
  type SignatureVerificationResult,
  type SimpleContactOption,
  type SimpleUserOption,
  type SupplierBankAccountItem,
  type SupplierBankChangeItem,
  type WorkflowNotificationItem,
} from './phase8/Phase8Types.ts';

type Phase8Tab = 'queue' | 'workflows' | 'signatures' | 'customer_portal' | 'supplier_portal' | 'bank_alerts';

interface CustomerWorkspaceData {
  customer: { id: string; code: string; name: string; email: string | null };
  statementSummary: { totalInvoiced: string; totalPaid: string; balanceDue: string };
  quotations: Array<{ id: string; quoteNumber: string; issueDate?: string; totalAmount: string; status: string }>;
  orders: Array<{ id: string; orderNumber: string; totalAmount: string; status: string }>;
  invoices: Array<{ id: string; invoiceNumber: string; invoiceDate?: string; totalAmount: string; balanceDue: string; status: string }>;
  payments: Array<{ id: string; paymentNumber: string; paymentDate?: string; amount: string; paymentMethod?: string }>;
  requests: PortalRequestItem[];
  documents: Array<{ id: string; documentNumber: string; title: string; category: string; currentVersion: number }>;
}

interface SupplierWorkspaceData {
  supplier: { id: string; code: string; name: string; email: string | null };
  payableSummary: { totalPayable: string; totalPaid: string };
  rfqs: Array<{ id: string; rfqNumber: string; status: string; inviteStatus: string }>;
  quotations: Array<{ id: string; quoteNumber: string; totalAmount: string; status: string }>;
  purchaseOrders: Array<{ id: string; poNumber: string; totalAmount: string; status: string }>;
  invoices: Array<{ id: string; invoiceNumber: string; totalAmount: string; balanceDue: string; status: string }>;
  payments: Array<{ id: string; paymentNumber: string; amount: string; paymentMethod?: string }>;
  verifiedBankAccount: SupplierBankAccountItem | null;
  bankChangeRequests: SupplierBankChangeItem[];
  requests: PortalRequestItem[];
}

export function ApprovalsPortalsView({
  businessId,
  currency,
  canCreate,
  canEdit,
  canDelete,
  canApprove,
  canReject,
  canSign,
  onNotify,
}: {
  businessId: string;
  currency: string;
  canCreate: boolean;
  canEdit: boolean;
  canDelete: boolean;
  canApprove: boolean;
  canReject: boolean;
  canSign: boolean;
  onNotify: (t: 'success' | 'error', m: string) => void;
}) {
  const [tab, setTab] = useState<Phase8Tab>('queue');
  const [loading, setLoading] = useState(true);
  const [summary, setSummary] = useState<Phase8Summary | null>(null);

  const [workflows, setWorkflows] = useState<ApprovalWorkflowItem[]>([]);
  const [requests, setRequests] = useState<ApprovalRequestItem[]>([]);
  const [requestStatusFilter, setRequestStatusFilter] = useState('');
  const [delegations, setDelegations] = useState<ApprovalDelegationItem[]>([]);
  const [profiles, setProfiles] = useState<SignatureProfileItem[]>([]);
  const [signatures, setSignatures] = useState<DocumentSignatureItem[]>([]);
  const [portalAccounts, setPortalAccounts] = useState<PortalAccountItem[]>([]);
  const [bankChanges, setBankChanges] = useState<SupplierBankChangeItem[]>([]);
  const [notifications, setNotifications] = useState<WorkflowNotificationItem[]>([]);

  const [users, setUsers] = useState<SimpleUserOption[]>([]);
  const [contacts, setContacts] = useState<SimpleContactOption[]>([]);

  const [selectedCustomerId, setSelectedCustomerId] = useState('');
  const [customerWorkspace, setCustomerWorkspace] = useState<CustomerWorkspaceData | null>(null);
  const [selectedSupplierId, setSelectedSupplierId] = useState('');
  const [supplierWorkspace, setSupplierWorkspace] = useState<SupplierWorkspaceData | null>(null);

  // Modals
  const [wfModalOpen, setWfModalOpen] = useState(false);
  const [editingWf, setEditingWf] = useState<ApprovalWorkflowItem | null>(null);
  const [newReqOpen, setNewReqOpen] = useState(false);
  const [activeReqId, setActiveReqId] = useState<string | null>(null);
  const [newDelOpen, setNewDelOpen] = useState(false);
  const [newProfileOpen, setNewProfileOpen] = useState(false);
  const [signOpen, setSignOpen] = useState(false);
  const [signPrefill, setSignPrefill] = useState<{ entityType: string; entityId: string; entityReference: string; content?: string } | null>(null);
  const [verifyOpen, setVerifyOpen] = useState(false);
  const [verifyResult, setVerifyResult] = useState<SignatureVerificationResult | null>(null);
  const [verifyLabel, setVerifyLabel] = useState('');
  const [newAcctType, setNewAcctType] = useState<'CUSTOMER' | 'SUPPLIER' | null>(null);
  const [newPortalReq, setNewPortalReq] = useState<{ portalType: 'CUSTOMER' | 'SUPPLIER'; contactId: string } | null>(null);
  const [activePortalReq, setActivePortalReq] = useState<PortalRequestItem | null>(null);
  const [bankChangeOpen, setBankChangeOpen] = useState(false);

  const loadAll = useCallback(async () => {
    setLoading(true);
    try {
      const [sumRes, wfRes, reqRes, delRes, profRes, sigRes, acctRes, bankRes, notifRes, userRes, contactRes] =
        await Promise.all([
          apiRequest<Phase8Summary>(`/api/v1/businesses/${businessId}/phase8/summary`),
          apiRequest<{ workflows: ApprovalWorkflowItem[] }>(`/api/v1/businesses/${businessId}/approvals/workflows`),
          apiRequest<{ requests: ApprovalRequestItem[] }>(
            `/api/v1/businesses/${businessId}/approvals/requests${requestStatusFilter ? `?status=${encodeURIComponent(requestStatusFilter)}` : ''}`,
          ),
          apiRequest<{ delegations: ApprovalDelegationItem[] }>(`/api/v1/businesses/${businessId}/approvals/delegations`),
          apiRequest<{ profiles: SignatureProfileItem[] }>(`/api/v1/businesses/${businessId}/signatures/profiles`),
          apiRequest<{ signatures: DocumentSignatureItem[] }>(`/api/v1/businesses/${businessId}/signatures`),
          apiRequest<{ accounts: PortalAccountItem[] }>(`/api/v1/businesses/${businessId}/portals/accounts`),
          apiRequest<{ requests: SupplierBankChangeItem[] }>(`/api/v1/businesses/${businessId}/portals/bank-changes`),
          apiRequest<{ notifications: WorkflowNotificationItem[] }>(`/api/v1/businesses/${businessId}/notifications`),
          apiRequest<{ users: Array<{ id: string; fullName: string; email: string }> }>(`/api/v1/businesses/${businessId}/users`).catch(() => ({ users: [] })),
          apiRequest<{ contacts: Array<{ id: string; code: string; name: string; contactType: string; email: string | null }> }>(`/api/v1/businesses/${businessId}/contacts`).catch(() => ({ contacts: [] })),
        ]);
      setSummary(sumRes);
      setWorkflows(wfRes.workflows);
      setRequests(reqRes.requests);
      setDelegations(delRes.delegations);
      setProfiles(profRes.profiles);
      setSignatures(sigRes.signatures);
      setPortalAccounts(acctRes.accounts);
      setBankChanges(bankRes.requests);
      setNotifications(notifRes.notifications);
      setUsers(userRes.users);
      setContacts(contactRes.contacts);
    } catch (err) {
      onNotify('error', err instanceof Error ? err.message : 'Unable to load Phase 8 workspace.');
    } finally {
      setLoading(false);
    }
  }, [businessId, requestStatusFilter, onNotify]);

  useEffect(() => {
    void loadAll();
  }, [loadAll]);

  const loadCustomerWorkspace = useCallback(async (cid: string) => {
    if (!cid) {
      setCustomerWorkspace(null);
      return;
    }
    try {
      const res = await apiRequest<CustomerWorkspaceData>(
        `/api/v1/businesses/${businessId}/portals/customer/${cid}/workspace`,
      );
      setCustomerWorkspace(res);
    } catch (err) {
      onNotify('error', err instanceof Error ? err.message : 'Unable to load customer portal.');
    }
  }, [businessId, onNotify]);

  const loadSupplierWorkspace = useCallback(async (sid: string) => {
    if (!sid) {
      setSupplierWorkspace(null);
      return;
    }
    try {
      const res = await apiRequest<SupplierWorkspaceData>(
        `/api/v1/businesses/${businessId}/portals/supplier/${sid}/workspace`,
      );
      setSupplierWorkspace(res);
    } catch (err) {
      onNotify('error', err instanceof Error ? err.message : 'Unable to load supplier portal.');
    }
  }, [businessId, onNotify]);

  useEffect(() => {
    if (selectedCustomerId) void loadCustomerWorkspace(selectedCustomerId);
  }, [selectedCustomerId, loadCustomerWorkspace]);

  useEffect(() => {
    if (selectedSupplierId) void loadSupplierWorkspace(selectedSupplierId);
  }, [selectedSupplierId, loadSupplierWorkspace]);

  const customerContacts = contacts.filter((c) => ['CUSTOMER', 'BOTH'].includes(c.contactType));
  const supplierContacts = contacts.filter((c) => ['SUPPLIER', 'BOTH'].includes(c.contactType));

  const runVerifyChain = async (entityType: string, entityId: string, label: string) => {
    setVerifyLabel(label);
    setVerifyResult(null);
    setVerifyOpen(true);
    try {
      const res = await apiRequest<{ verification: SignatureVerificationResult }>(
        `/api/v1/businesses/${businessId}/signatures/verify/${encodeURIComponent(entityType)}/${encodeURIComponent(entityId)}`,
      );
      setVerifyResult(res.verification);
    } catch (err) {
      onNotify('error', err instanceof Error ? err.message : 'Verification failed.');
    }
  };

  const verifyBankChange = async (id: string) => {
    try {
      await apiRequest(`/api/v1/businesses/${businessId}/portals/bank-changes/${id}/verify`, {
        method: 'POST',
        body: JSON.stringify({ verificationNotes: 'Verified independently by authorized reviewer.' }),
      });
      onNotify('success', 'Bank change verified. Awaiting separate authorization.');
      void loadAll();
      if (selectedSupplierId) void loadSupplierWorkspace(selectedSupplierId);
    } catch (err) {
      onNotify('error', err instanceof Error ? err.message : 'Verification failed.');
    }
  };

  const authorizeBankChange = async (id: string, decision: 'APPROVE' | 'REJECT') => {
    try {
      await apiRequest(`/api/v1/businesses/${businessId}/portals/bank-changes/${id}/authorize`, {
        method: 'POST',
        body: JSON.stringify({ decision, notes: decision === 'APPROVE' ? 'Authorized after verification.' : 'Rejected during review.' }),
      });
      onNotify('success', `Bank change ${decision === 'APPROVE' ? 'authorized and applied' : 'rejected'}.`);
      void loadAll();
      if (selectedSupplierId) void loadSupplierWorkspace(selectedSupplierId);
    } catch (err) {
      onNotify('error', err instanceof Error ? err.message : 'Authorization failed.');
    }
  };

  const togglePortalStatus = async (id: string, status: 'ACTIVE' | 'SUSPENDED' | 'REVOKED') => {
    try {
      await apiRequest(`/api/v1/businesses/${businessId}/portals/accounts/${id}/status`, {
        method: 'POST',
        body: JSON.stringify({ status }),
      });
      onNotify('success', `Portal account status updated to ${status}.`);
      void loadAll();
    } catch (err) {
      onNotify('error', err instanceof Error ? err.message : 'Unable to update portal account.');
    }
  };

  const markRead = async (id: string) => {
    await apiRequest(`/api/v1/businesses/${businessId}/notifications/${id}/read`, { method: 'POST' });
    void loadAll();
  };

  const markAllRead = async () => {
    await apiRequest(`/api/v1/businesses/${businessId}/notifications/read-all`, { method: 'POST' });
    onNotify('success', 'All notifications marked read.');
    void loadAll();
  };

  const tabs: Array<{ id: Phase8Tab; label: string }> = [
    { id: 'queue', label: 'Approval Queue' },
    { id: 'workflows', label: 'Workflows & Delegations' },
    { id: 'signatures', label: 'Digital Signatures' },
    { id: 'customer_portal', label: 'Customer Portal' },
    { id: 'supplier_portal', label: 'Supplier Portal' },
    { id: 'bank_alerts', label: `Bank Changes & Alerts${summary && (summary.pendingBankChanges + summary.unreadNotifications) > 0 ? ` (${summary.pendingBankChanges + summary.unreadNotifications})` : ''}` },
  ];

  return (
    <div className="space-y-6">
      <SectionHeader
        title="Approvals, Digital Signatures & Portals"
        subtitle="Multi-level authorization chains, tamper-evident signing with explicit verification classes, and scoped customer/supplier portals."
        actions={
          <>
            {canSign && (
              <Button variant="secondary" size="sm" onClick={() => { setSignPrefill(null); setSignOpen(true); }}>
                <Stamp className="h-3.5 w-3.5" /> Sign Document
              </Button>
            )}
            {canCreate && (
              <Button size="sm" onClick={() => setNewReqOpen(true)}>
                <Plus className="h-3.5 w-3.5" /> New Approval Request
              </Button>
            )}
          </>
        }
      />

      {/* Hairline KPI Strip */}
      {summary && (
        <div className="grid grid-cols-2 lg:grid-cols-4 border border-slate-200 rounded-lg bg-white divide-y lg:divide-y-0 lg:divide-x divide-slate-200">
          <div className="p-4">
            <p className="text-xs text-slate-500">Pending Approvals</p>
            <p className="text-2xl font-semibold text-slate-900 tabular-nums mt-0.5">{summary.pendingApprovals}</p>
            <p className="text-[11px] text-slate-500 mt-0.5">{summary.escalatedApprovals} escalated</p>
          </div>
          <div className="p-4">
            <p className="text-xs text-slate-500">Recorded Signatures</p>
            <p className="text-2xl font-semibold text-slate-900 tabular-nums mt-0.5">{summary.totalSignatures}</p>
            <p className="text-[11px] text-emerald-700 mt-0.5">{summary.verifiedCryptoSignatures} ECDSA verified</p>
          </div>
          <div className="p-4">
            <p className="text-xs text-slate-500">Active Portal Accounts</p>
            <p className="text-2xl font-semibold text-slate-900 tabular-nums mt-0.5">{summary.activePortalAccounts}</p>
            <p className="text-[11px] text-slate-500 mt-0.5">{summary.openPortalRequests} open submissions</p>
          </div>
          <div className="p-4">
            <p className="text-xs text-slate-500">Bank Changes Pending</p>
            <p className="text-2xl font-semibold text-slate-900 tabular-nums mt-0.5">{summary.pendingBankChanges}</p>
            <p className="text-[11px] text-slate-500 mt-0.5">{summary.unreadNotifications} unread alerts</p>
          </div>
        </div>
      )}

      {/* Navigation Tabs */}
      <div className="border-b border-slate-200 flex gap-5 overflow-x-auto">
        {tabs.map((t) => (
          <button
            key={t.id}
            type="button"
            onClick={() => setTab(t.id)}
            className={`pb-3 text-sm font-medium border-b-2 transition-colors whitespace-nowrap cursor-pointer ${
              tab === t.id
                ? 'border-[#1d63b8] text-[#1d63b8]'
                : 'border-transparent text-slate-600 hover:text-slate-900'
            }`}
          >
            {t.label}
          </button>
        ))}
      </div>

      {/* TAB 1: APPROVAL QUEUE */}
      {tab === 'queue' && (
        <div className="space-y-4">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <Select value={requestStatusFilter} onChange={(e) => setRequestStatusFilter(e.target.value)} className="w-48">
              <option value="">All Statuses</option>
              <option value="PENDING">Pending</option>
              <option value="ESCALATED">Escalated</option>
              <option value="APPROVED">Approved</option>
              <option value="REJECTED">Rejected</option>
              <option value="CANCELLED">Cancelled</option>
            </Select>
            <Button
              size="sm"
              variant="secondary"
              onClick={() =>
                exportToCsv(
                  'approval-requests.csv',
                  ['Number', 'Title', 'Entity Type', 'Reference', 'Amount', 'Level', 'Status', 'Created'],
                  requests.map((r) => [
                    r.requestNumber,
                    r.title,
                    r.entityType,
                    r.entityReference ?? '',
                    r.amount,
                    `${r.currentStepOrder}/${r.totalSteps}`,
                    r.status,
                    r.createdAt,
                  ]),
                )
              }
            >
              <Download className="h-3.5 w-3.5" /> Export CSV
            </Button>
          </div>

          <div className="rounded-lg border border-slate-200 bg-white overflow-x-auto">
            {loading ? (
              <div className="p-4"><SkeletonRows rows={4} cols={6} /></div>
            ) : requests.length === 0 ? (
              <EmptyState title="No approval requests" description="Submit a request to route it through your configured approval chains." />
            ) : (
              <table className="w-full text-sm text-left">
                <thead className="bg-slate-50 border-b border-slate-200 text-xs font-semibold text-slate-600">
                  <tr>
                    <th className="px-4 py-3">Request #</th>
                    <th className="px-4 py-3">Title & Type</th>
                    <th className="px-4 py-3">Requester</th>
                    <th className="px-4 py-3 text-right">Amount</th>
                    <th className="px-4 py-3">Level</th>
                    <th className="px-4 py-3">Status</th>
                    <th className="px-4 py-3 text-right">Action</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-200">
                  {requests.map((r) => (
                    <tr key={r.id} className="hover:bg-slate-50">
                      <td className="px-4 py-3 font-mono text-xs text-slate-800">{r.requestNumber}</td>
                      <td className="px-4 py-3">
                        <p className="font-medium text-slate-900">{r.title}</p>
                        <p className="text-xs text-slate-500">
                          {r.entityType.replace(/_/g, ' ')} {r.entityReference ? `· ${r.entityReference}` : ''}
                        </p>
                      </td>
                      <td className="px-4 py-3 text-xs text-slate-600">{r.requesterName}</td>
                      <td className="px-4 py-3 text-right tabular-nums font-medium">{r.currency} {formatMoney(r.amount)}</td>
                      <td className="px-4 py-3 text-xs tabular-nums text-slate-700">Step {r.currentStepOrder} / {r.totalSteps}</td>
                      <td className="px-4 py-3"><StatusText status={r.status} /></td>
                      <td className="px-4 py-3 text-right">
                        <Button size="sm" variant="ghost" onClick={() => setActiveReqId(r.id)}>
                          <Eye className="h-3.5 w-3.5" /> Review
                        </Button>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            )}
          </div>
        </div>
      )}

      {/* TAB 2: WORKFLOWS & DELEGATIONS */}
      {tab === 'workflows' && (
        <div className="space-y-6">
          <div className="flex items-center justify-between">
            <h2 className="text-base font-semibold text-slate-900">Approval Workflows</h2>
            {canCreate && (
              <Button size="sm" onClick={() => { setEditingWf(null); setWfModalOpen(true); }}>
                <Plus className="h-3.5 w-3.5" /> New Workflow
              </Button>
            )}
          </div>

          <div className="rounded-lg border border-slate-200 bg-white overflow-x-auto">
            <table className="w-full text-sm text-left">
              <thead className="bg-slate-50 border-b border-slate-200 text-xs font-semibold text-slate-600">
                <tr>
                  <th className="px-4 py-3">Code</th>
                  <th className="px-4 py-3">Name</th>
                  <th className="px-4 py-3">Entity Type</th>
                  <th className="px-4 py-3">Levels</th>
                  <th className="px-4 py-3">SLA</th>
                  <th className="px-4 py-3">Status</th>
                  <th className="px-4 py-3 text-right">Action</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-200">
                {workflows.map((wf) => (
                  <tr key={wf.id} className="hover:bg-slate-50">
                    <td className="px-4 py-3 font-mono text-xs">{wf.code}</td>
                    <td className="px-4 py-3 font-medium text-slate-900">{wf.name}</td>
                    <td className="px-4 py-3 text-xs text-slate-600">{wf.entityType.replace(/_/g, ' ')}</td>
                    <td className="px-4 py-3 text-xs text-slate-600">
                      {wf.steps.map((s) => `${s.stepOrder}. ${s.approverRoleCode ?? 'User'}${s.requireSignature ? ' (Sign)' : ''}`).join(' → ')}
                    </td>
                    <td className="px-4 py-3 text-xs tabular-nums">{wf.escalationHours}h</td>
                    <td className="px-4 py-3"><StatusText status={wf.isActive ? 'ACTIVE' : 'INACTIVE'} /></td>
                    <td className="px-4 py-3 text-right space-x-1">
                      {canEdit && (
                        <Button size="sm" variant="ghost" onClick={() => { setEditingWf(wf); setWfModalOpen(true); }}>
                          Edit
                        </Button>
                      )}
                      {canDelete && wf.isActive && (
                        <Button
                          size="sm"
                          variant="ghost"
                          onClick={async () => {
                            await apiRequest(`/api/v1/businesses/${businessId}/approvals/workflows/${wf.id}`, { method: 'DELETE' });
                            onNotify('success', `Deactivated ${wf.code}.`);
                            void loadAll();
                          }}
                        >
                          <Trash2 className="h-3.5 w-3.5 text-red-600" />
                        </Button>
                      )}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>

          <div className="space-y-3">
            <div className="flex items-center justify-between">
              <h2 className="text-base font-semibold text-slate-900">Approval Delegations</h2>
              {canApprove && (
                <Button size="sm" variant="secondary" onClick={() => setNewDelOpen(true)}>
                  <Plus className="h-3.5 w-3.5" /> Add Delegation
                </Button>
              )}
            </div>
            <div className="rounded-lg border border-slate-200 bg-white overflow-x-auto">
              {delegations.length === 0 ? (
                <EmptyState title="No delegations configured" description="Delegate approvals when an approver is unavailable." />
              ) : (
                <table className="w-full text-sm text-left">
                  <thead className="bg-slate-50 border-b border-slate-200 text-xs font-semibold text-slate-600">
                    <tr>
                      <th className="px-4 py-3">Delegator</th>
                      <th className="px-4 py-3">Delegate</th>
                      <th className="px-4 py-3">Scope</th>
                      <th className="px-4 py-3">Window</th>
                      <th className="px-4 py-3">Status</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-200">
                    {delegations.map((d) => (
                      <tr key={d.id}>
                        <td className="px-4 py-3 font-medium">{d.delegatorName}</td>
                        <td className="px-4 py-3">{d.delegateName}</td>
                        <td className="px-4 py-3 text-xs text-slate-600">{d.entityType ? d.entityType.replace(/_/g, ' ') : 'All Types'}</td>
                        <td className="px-4 py-3 text-xs tabular-nums">{d.startDate} → {d.endDate}</td>
                        <td className="px-4 py-3"><StatusText status={d.isActive ? 'ACTIVE' : 'INACTIVE'} /></td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              )}
            </div>
          </div>
        </div>
      )}

      {/* TAB 3: DIGITAL SIGNATURES (EXPLICIT SRS p.13 DISTINCTION) */}
      {tab === 'signatures' && (
        <div className="space-y-6">
          <div className="rounded-lg border border-slate-200 bg-white p-4 grid grid-cols-1 md:grid-cols-3 gap-4 text-xs">
            <div className="border-l-2 border-amber-500 pl-3">
              <p className="font-semibold text-slate-900">1. Visual Signature Image</p>
              <p className="text-slate-600 mt-0.5">{SIGNATURE_KIND_META.VISUAL_IMAGE.shortNote}</p>
            </div>
            <div className="border-l-2 border-blue-600 pl-3">
              <p className="font-semibold text-slate-900">2. Electronic Approval</p>
              <p className="text-slate-600 mt-0.5">{SIGNATURE_KIND_META.ELECTRONIC_APPROVAL.shortNote}</p>
            </div>
            <div className="border-l-2 border-emerald-600 pl-3">
              <p className="font-semibold text-slate-900">3. Cryptographic Digital Signature</p>
              <p className="text-slate-600 mt-0.5">{SIGNATURE_KIND_META.CRYPTOGRAPHIC_CERT.shortNote}</p>
            </div>
          </div>

          <div className="flex items-center justify-between">
            <h2 className="text-base font-semibold text-slate-900">Signature Profiles</h2>
            {canSign && (
              <Button size="sm" variant="secondary" onClick={() => setNewProfileOpen(true)}>
                <KeyRound className="h-3.5 w-3.5" /> New Signature Profile
              </Button>
            )}
          </div>
          <div className="grid grid-cols-1 md:grid-cols-3 gap-4">
            {profiles.length === 0 ? (
              <div className="md:col-span-3 rounded-lg border border-slate-200 bg-white">
                <EmptyState title="No signature profiles yet" description="Register a visual pad, electronic approval, or ECDSA P-256 cryptographic public key." />
              </div>
            ) : (
              profiles.map((p) => (
                <div key={p.id} className="rounded-lg border border-slate-200 bg-white p-4 space-y-2 text-xs">
                  <div className="flex items-start justify-between gap-2">
                    <div>
                      <p className="font-semibold text-slate-900 text-sm">{p.label}</p>
                      <p className="text-slate-500">{p.userName}</p>
                    </div>
                  </div>
                  <p className={`font-medium ${p.signatureKind === 'CRYPTOGRAPHIC_CERT' ? 'text-emerald-700' : p.signatureKind === 'VISUAL_IMAGE' ? 'text-amber-800' : 'text-blue-700'}`}>
                    {SIGNATURE_KIND_META[p.signatureKind].verificationLabel}
                  </p>
                  {p.imageDataUrl && (
                    <img src={p.imageDataUrl} alt={p.label} className="h-12 object-contain border border-slate-200 rounded bg-slate-50 px-2" />
                  )}
                  {p.keyFingerprint && (
                    <p className="font-mono text-[10px] text-slate-500 break-all">
                      {p.keyAlgorithm} · FP: {p.keyFingerprint.slice(0, 20)}...
                    </p>
                  )}
                </div>
              ))
            )}
          </div>

          <div className="flex items-center justify-between">
            <h2 className="text-base font-semibold text-slate-900">Tamper-Evident Signing Log</h2>
            <Button
              size="sm"
              variant="secondary"
              onClick={() =>
                exportToCsv(
                  'document-signatures.csv',
                  ['Signature #', 'Entity', 'Reference', 'Signer', 'Type', 'Verification Class', 'Content SHA-256', 'Signed At'],
                  signatures.map((s) => [
                    s.signatureNumber,
                    s.entityType,
                    s.entityReference,
                    s.signerEmail,
                    s.signatureKind,
                    formatVerificationClass(s.verificationClass),
                    s.contentSha256,
                    s.signedAt,
                  ]),
                )
              }
            >
              <Download className="h-3.5 w-3.5" /> Export CSV
            </Button>
          </div>
          <div className="rounded-lg border border-slate-200 bg-white overflow-x-auto">
            {signatures.length === 0 ? (
              <EmptyState title="No signatures recorded" description="Use Sign Document to create tamper-evident electronic, visual, or ECDSA signatures." />
            ) : (
              <table className="w-full text-sm text-left">
                <thead className="bg-slate-50 border-b border-slate-200 text-xs font-semibold text-slate-600">
                  <tr>
                    <th className="px-4 py-3">Sig #</th>
                    <th className="px-4 py-3">Document / Ref</th>
                    <th className="px-4 py-3">Signer</th>
                    <th className="px-4 py-3">Verification Classification</th>
                    <th className="px-4 py-3">Digest / Chain</th>
                    <th className="px-4 py-3 text-right">Verify</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-200">
                  {signatures.map((s) => (
                    <tr key={s.id}>
                      <td className="px-4 py-3 font-mono text-xs">{s.signatureNumber}</td>
                      <td className="px-4 py-3">
                        <p className="font-medium text-slate-900">{s.entityReference}</p>
                        <p className="text-xs text-slate-500">{s.entityType.replace(/_/g, ' ')} · v{s.documentVersion}</p>
                      </td>
                      <td className="px-4 py-3 text-xs">
                        <p className="font-medium text-slate-800">{s.signerName}</p>
                        <p className="text-slate-500">{new Date(s.signedAt).toLocaleString()}</p>
                      </td>
                      <td className="px-4 py-3 text-xs">
                        <span className={`font-semibold ${s.signatureKind === 'CRYPTOGRAPHIC_CERT' ? 'text-emerald-700' : s.signatureKind === 'VISUAL_IMAGE' ? 'text-amber-800' : 'text-blue-700'}`}>
                          {formatVerificationClass(s.verificationClass)}
                        </span>
                      </td>
                      <td className="px-4 py-3 font-mono text-[11px] text-slate-500">
                        <div>SHA: {s.contentSha256.slice(0, 12)}...</div>
                        <div>CHN: {s.chainHash.slice(0, 12)}...</div>
                      </td>
                      <td className="px-4 py-3 text-right">
                        <Button size="sm" variant="ghost" onClick={() => runVerifyChain(s.entityType, s.entityId, s.entityReference)}>
                          <ShieldCheck className="h-3.5 w-3.5" /> Verify Chain
                        </Button>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            )}
          </div>
        </div>
      )}

      {/* TAB 4: CUSTOMER PORTAL */}
      {tab === 'customer_portal' && (
        <div className="space-y-6">
          <div className="flex flex-wrap items-center justify-between gap-3">
            <h2 className="text-base font-semibold text-slate-900">Customer Portal Accounts & Workspace</h2>
            {canCreate && (
              <Button size="sm" onClick={() => setNewAcctType('CUSTOMER')}>
                <Plus className="h-3.5 w-3.5" /> Register Customer Portal
              </Button>
            )}
          </div>

          <div className="rounded-lg border border-slate-200 bg-white overflow-x-auto">
            {portalAccounts.filter((a) => a.portalType === 'CUSTOMER').length === 0 ? (
              <EmptyState title="No customer portal accounts" description="Register customers to issue scoped portal access tokens." />
            ) : (
              <table className="w-full text-sm text-left">
                <thead className="bg-slate-50 border-b border-slate-200 text-xs font-semibold text-slate-600">
                  <tr>
                    <th className="px-4 py-3">Customer</th>
                    <th className="px-4 py-3">Portal Email</th>
                    <th className="px-4 py-3">Status</th>
                    <th className="px-4 py-3 text-right">Actions</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-200">
                  {portalAccounts.filter((a) => a.portalType === 'CUSTOMER').map((a) => (
                    <tr key={a.id}>
                      <td className="px-4 py-3 font-medium">{a.contactCode} — {a.displayName}</td>
                      <td className="px-4 py-3 text-xs text-slate-600">{a.email}</td>
                      <td className="px-4 py-3"><StatusText status={a.status} /></td>
                      <td className="px-4 py-3 text-right space-x-1">
                        <Button size="sm" variant="ghost" onClick={() => setSelectedCustomerId(a.contactId)}>
                          Open Workspace
                        </Button>
                        {canApprove && a.status === 'ACTIVE' && (
                          <Button size="sm" variant="ghost" onClick={() => togglePortalStatus(a.id, 'SUSPENDED')}>
                            Suspend
                          </Button>
                        )}
                        {canApprove && a.status !== 'ACTIVE' && (
                          <Button size="sm" variant="ghost" onClick={() => togglePortalStatus(a.id, 'ACTIVE')}>
                            Activate
                          </Button>
                        )}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            )}
          </div>

          <div className="flex flex-wrap items-center justify-between gap-3 pt-2 border-t border-slate-200">
            <Select value={selectedCustomerId} onChange={(e) => setSelectedCustomerId(e.target.value)} className="w-72">
              <option value="">Inspect customer workspace...</option>
              {customerContacts.map((c) => (
                <option key={c.id} value={c.id}>
                  {c.code} — {c.name}
                </option>
              ))}
            </Select>
            {selectedCustomerId && canCreate && (
              <Button size="sm" variant="secondary" onClick={() => setNewPortalReq({ portalType: 'CUSTOMER', contactId: selectedCustomerId })}>
                <Plus className="h-3.5 w-3.5" /> New Enquiry / Service Request
              </Button>
            )}
          </div>

          {customerWorkspace && (
            <div className="space-y-4">
              <div className="grid grid-cols-3 border border-slate-200 rounded-lg bg-white divide-x divide-slate-200 text-xs">
                <div className="p-4">
                  <p className="text-slate-500">Total Invoiced</p>
                  <p className="text-lg font-semibold tabular-nums mt-0.5">{currency} {formatMoney(customerWorkspace.statementSummary.totalInvoiced)}</p>
                </div>
                <div className="p-4">
                  <p className="text-slate-500">Total Paid</p>
                  <p className="text-lg font-semibold tabular-nums text-emerald-700 mt-0.5">{currency} {formatMoney(customerWorkspace.statementSummary.totalPaid)}</p>
                </div>
                <div className="p-4">
                  <p className="text-slate-500">Balance Due (AR)</p>
                  <p className="text-lg font-semibold tabular-nums text-slate-900 mt-0.5">{currency} {formatMoney(customerWorkspace.statementSummary.balanceDue)}</p>
                </div>
              </div>

              <div className="grid grid-cols-1 lg:grid-cols-2 gap-4">
                <div className="rounded-lg border border-slate-200 bg-white p-4 space-y-2">
                  <h3 className="text-sm font-semibold text-slate-900">Invoices ({customerWorkspace.invoices.length}) & Quotes ({customerWorkspace.quotations.length})</h3>
                  <div className="divide-y divide-slate-100 text-xs">
                    {customerWorkspace.invoices.slice(0, 6).map((inv) => (
                      <div key={inv.id} className="py-2 flex items-center justify-between">
                        <span className="font-mono">{inv.invoiceNumber}</span>
                        <span className="tabular-nums">{currency} {formatMoney(inv.totalAmount)} · Due {formatMoney(inv.balanceDue)}</span>
                        <StatusText status={inv.status} />
                      </div>
                    ))}
                    {customerWorkspace.quotations.slice(0, 4).map((q) => (
                      <div key={q.id} className="py-2 flex items-center justify-between">
                        <span className="font-mono">{q.quoteNumber}</span>
                        <span className="tabular-nums">{currency} {formatMoney(q.totalAmount)}</span>
                        <StatusText status={q.status} />
                      </div>
                    ))}
                  </div>
                </div>

                <div className="rounded-lg border border-slate-200 bg-white p-4 space-y-2">
                  <h3 className="text-sm font-semibold text-slate-900">Enquiries & Service Requests ({customerWorkspace.requests.length})</h3>
                  <div className="divide-y divide-slate-100 text-xs">
                    {customerWorkspace.requests.length === 0 ? (
                      <p className="text-slate-500 py-3">No enquiries yet.</p>
                    ) : (
                      customerWorkspace.requests.map((reqItem) => (
                        <div key={reqItem.id} className="py-2 flex items-center justify-between gap-2">
                          <div className="min-w-0">
                            <p className="font-medium text-slate-900 truncate">{reqItem.requestNumber} · {reqItem.subject}</p>
                            <p className="text-slate-500">{reqItem.requestType.replace(/_/g, ' ')}</p>
                          </div>
                          <div className="flex items-center gap-2 shrink-0">
                            <StatusText status={reqItem.status} />
                            <Button size="sm" variant="ghost" onClick={() => setActivePortalReq(reqItem)}>Reply</Button>
                          </div>
                        </div>
                      ))
                    )}
                  </div>
                </div>
              </div>
            </div>
          )}
        </div>
      )}

      {/* TAB 5: SUPPLIER PORTAL */}
      {tab === 'supplier_portal' && (
        <div className="space-y-6">
          <div className="flex flex-wrap items-center justify-between gap-3">
            <h2 className="text-base font-semibold text-slate-900">Supplier Portal Accounts & Workspace</h2>
            <div className="flex items-center gap-2">
              {canCreate && (
                <>
                  <Button size="sm" variant="secondary" onClick={() => setBankChangeOpen(true)}>
                    <ShieldAlert className="h-3.5 w-3.5" /> Request Bank Change
                  </Button>
                  <Button size="sm" onClick={() => setNewAcctType('SUPPLIER')}>
                    <Plus className="h-3.5 w-3.5" /> Register Supplier Portal
                  </Button>
                </>
              )}
            </div>
          </div>

          <div className="rounded-lg border border-slate-200 bg-white overflow-x-auto">
            {portalAccounts.filter((a) => a.portalType === 'SUPPLIER').length === 0 ? (
              <EmptyState title="No supplier portal accounts" description="Register suppliers to manage RFQ submissions, PO visibility, deliveries, and bank change controls." />
            ) : (
              <table className="w-full text-sm text-left">
                <thead className="bg-slate-50 border-b border-slate-200 text-xs font-semibold text-slate-600">
                  <tr>
                    <th className="px-4 py-3">Supplier</th>
                    <th className="px-4 py-3">Portal Email</th>
                    <th className="px-4 py-3">Status</th>
                    <th className="px-4 py-3 text-right">Actions</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-200">
                  {portalAccounts.filter((a) => a.portalType === 'SUPPLIER').map((a) => (
                    <tr key={a.id}>
                      <td className="px-4 py-3 font-medium">{a.contactCode} — {a.displayName}</td>
                      <td className="px-4 py-3 text-xs text-slate-600">{a.email}</td>
                      <td className="px-4 py-3"><StatusText status={a.status} /></td>
                      <td className="px-4 py-3 text-right space-x-1">
                        <Button size="sm" variant="ghost" onClick={() => setSelectedSupplierId(a.contactId)}>
                          Open Workspace
                        </Button>
                        {canApprove && a.status === 'ACTIVE' && (
                          <Button size="sm" variant="ghost" onClick={() => togglePortalStatus(a.id, 'SUSPENDED')}>
                            Suspend
                          </Button>
                        )}
                        {canApprove && a.status !== 'ACTIVE' && (
                          <Button size="sm" variant="ghost" onClick={() => togglePortalStatus(a.id, 'ACTIVE')}>
                            Activate
                          </Button>
                        )}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            )}
          </div>

          <div className="flex flex-wrap items-center justify-between gap-3 pt-2 border-t border-slate-200">
            <Select value={selectedSupplierId} onChange={(e) => setSelectedSupplierId(e.target.value)} className="w-72">
              <option value="">Inspect supplier workspace...</option>
              {supplierContacts.map((c) => (
                <option key={c.id} value={c.id}>
                  {c.code} — {c.name}
                </option>
              ))}
            </Select>
            {selectedSupplierId && canCreate && (
              <Button size="sm" variant="secondary" onClick={() => setNewPortalReq({ portalType: 'SUPPLIER', contactId: selectedSupplierId })}>
                <Plus className="h-3.5 w-3.5" /> Submit Delivery / Invoice Notice
              </Button>
            )}
          </div>

          {supplierWorkspace && (
            <div className="space-y-4">
              <div className="grid grid-cols-1 md:grid-cols-3 border border-slate-200 rounded-lg bg-white divide-y md:divide-y-0 md:divide-x divide-slate-200 text-xs">
                <div className="p-4">
                  <p className="text-slate-500">Outstanding Payable (AP)</p>
                  <p className="text-lg font-semibold tabular-nums mt-0.5">{currency} {formatMoney(supplierWorkspace.payableSummary.totalPayable)}</p>
                </div>
                <div className="p-4">
                  <p className="text-slate-500">Total Paid</p>
                  <p className="text-lg font-semibold tabular-nums text-emerald-700 mt-0.5">{currency} {formatMoney(supplierWorkspace.payableSummary.totalPaid)}</p>
                </div>
                <div className="p-4">
                  <p className="text-slate-500">Authorized Bank Account</p>
                  {supplierWorkspace.verifiedBankAccount ? (
                    <p className="font-medium text-slate-900 mt-0.5">
                      {supplierWorkspace.verifiedBankAccount.bankName} · {maskAccountNumber(supplierWorkspace.verifiedBankAccount.accountNumber)}
                    </p>
                  ) : (
                    <p className="text-amber-700 mt-0.5">No authorized bank account on file</p>
                  )}
                </div>
              </div>

              <div className="grid grid-cols-1 lg:grid-cols-2 gap-4">
                <div className="rounded-lg border border-slate-200 bg-white p-4 space-y-2">
                  <h3 className="text-sm font-semibold text-slate-900">RFQs ({supplierWorkspace.rfqs.length}) & POs ({supplierWorkspace.purchaseOrders.length})</h3>
                  <div className="divide-y divide-slate-100 text-xs">
                    {supplierWorkspace.rfqs.slice(0, 5).map((r) => (
                      <div key={r.id} className="py-2 flex items-center justify-between">
                        <span className="font-mono">{r.rfqNumber}</span>
                        <span className="text-slate-500">RFQ ({r.inviteStatus})</span>
                        <StatusText status={r.status} />
                      </div>
                    ))}
                    {supplierWorkspace.purchaseOrders.slice(0, 5).map((po) => (
                      <div key={po.id} className="py-2 flex items-center justify-between">
                        <span className="font-mono">{po.poNumber}</span>
                        <span className="tabular-nums">{currency} {formatMoney(po.totalAmount)}</span>
                        <StatusText status={po.status} />
                      </div>
                    ))}
                  </div>
                </div>

                <div className="rounded-lg border border-slate-200 bg-white p-4 space-y-2">
                  <h3 className="text-sm font-semibold text-slate-900">Deliveries, Invoice Submissions & Uploads ({supplierWorkspace.requests.length})</h3>
                  <div className="divide-y divide-slate-100 text-xs">
                    {supplierWorkspace.requests.length === 0 ? (
                      <p className="text-slate-500 py-3">No supplier submissions yet.</p>
                    ) : (
                      supplierWorkspace.requests.map((reqItem) => (
                        <div key={reqItem.id} className="py-2 flex items-center justify-between gap-2">
                          <div className="min-w-0">
                            <p className="font-medium text-slate-900 truncate">{reqItem.requestNumber} · {reqItem.subject}</p>
                            <p className="text-slate-500">{reqItem.requestType.replace(/_/g, ' ')}</p>
                          </div>
                          <div className="flex items-center gap-2 shrink-0">
                            <StatusText status={reqItem.status} />
                            <Button size="sm" variant="ghost" onClick={() => setActivePortalReq(reqItem)}>Review</Button>
                          </div>
                        </div>
                      ))
                    )}
                  </div>
                </div>
              </div>
            </div>
          )}
        </div>
      )}

      {/* TAB 6: BANK CHANGES & ALERTS */}
      {tab === 'bank_alerts' && (
        <div className="space-y-6">
          <div className="flex items-center justify-between">
            <div>
              <h2 className="text-base font-semibold text-slate-900">Supplier Bank Detail Change Control</h2>
              <p className="text-xs text-slate-500">Enforces dual control: independent verification followed by separate final authorization.</p>
            </div>
            {canCreate && (
              <Button size="sm" onClick={() => setBankChangeOpen(true)}>
                <Plus className="h-3.5 w-3.5" /> New Bank Change Request
              </Button>
            )}
          </div>

          <div className="rounded-lg border border-slate-200 bg-white overflow-x-auto">
            {bankChanges.length === 0 ? (
              <EmptyState title="No bank change requests" description="Supplier bank detail updates will appear here for verification and authorization." />
            ) : (
              <table className="w-full text-sm text-left">
                <thead className="bg-slate-50 border-b border-slate-200 text-xs font-semibold text-slate-600">
                  <tr>
                    <th className="px-4 py-3">Request #</th>
                    <th className="px-4 py-3">Supplier</th>
                    <th className="px-4 py-3">Proposed Bank Details</th>
                    <th className="px-4 py-3">Status</th>
                    <th className="px-4 py-3 text-right">Control Actions</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-200">
                  {bankChanges.map((bc) => (
                    <tr key={bc.id}>
                      <td className="px-4 py-3 font-mono text-xs">{bc.requestNumber}</td>
                      <td className="px-4 py-3 text-xs">
                        <p className="font-medium text-slate-900">{bc.supplierName}</p>
                        <p className="text-slate-500">{bc.supplierCode}</p>
                      </td>
                      <td className="px-4 py-3 text-xs">
                        <p className="font-medium text-slate-900">{bc.bankName} · {maskAccountNumber(bc.accountNumber)}</p>
                        <p className="text-slate-500">{bc.accountName}</p>
                        <RichTextPreview html={bc.reason} className="text-slate-500 mt-1" />
                      </td>
                      <td className="px-4 py-3"><StatusText status={bc.status} /></td>
                      <td className="px-4 py-3 text-right space-x-1">
                        {canApprove && bc.status === 'PENDING_VERIFICATION' && (
                          <>
                            <Button size="sm" variant="secondary" onClick={() => verifyBankChange(bc.id)}>
                              Verify
                            </Button>
                            <Button size="sm" variant="ghost" onClick={() => authorizeBankChange(bc.id, 'REJECT')}>
                              Reject
                            </Button>
                          </>
                        )}
                        {canApprove && bc.status === 'VERIFIED' && (
                          <>
                            <Button size="sm" onClick={() => authorizeBankChange(bc.id, 'APPROVE')}>
                              Authorize
                            </Button>
                            <Button size="sm" variant="danger" onClick={() => authorizeBankChange(bc.id, 'REJECT')}>
                              Reject
                            </Button>
                          </>
                        )}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            )}
          </div>

          <div className="space-y-3">
            <div className="flex items-center justify-between">
              <h2 className="text-base font-semibold text-slate-900 flex items-center gap-2">
                <Bell className="h-4 w-4 text-slate-600" /> Workflow Notifications
              </h2>
              <Button size="sm" variant="secondary" onClick={markAllRead}>
                <CheckCheck className="h-3.5 w-3.5" /> Mark All Read
              </Button>
            </div>
            <div className="rounded-lg border border-slate-200 bg-white divide-y divide-slate-200">
              {notifications.length === 0 ? (
                <EmptyState title="No notifications" description="Approval, signature, escalation, and portal alerts appear here." />
              ) : (
                notifications.map((n) => (
                  <div key={n.id} className={`p-3.5 flex items-start justify-between gap-4 text-xs ${n.isRead ? 'opacity-70' : 'bg-blue-50/30'}`}>
                    <div>
                      <p className="font-semibold text-slate-900">{n.title}</p>
                      <p className="text-slate-600 mt-0.5">{n.message}</p>
                      <p className="text-[11px] text-slate-400 mt-1">{n.category.replace(/_/g, ' ')} · {new Date(n.createdAt).toLocaleString()}</p>
                    </div>
                    {!n.isRead && (
                      <Button size="sm" variant="ghost" onClick={() => markRead(n.id)}>
                        Mark read
                      </Button>
                    )}
                  </div>
                ))
              )}
            </div>
          </div>
        </div>
      )}

      {/* Modals */}
      <WorkflowEditorModal open={wfModalOpen} businessId={businessId} editing={editingWf} users={users} onClose={() => setWfModalOpen(false)} onSaved={loadAll} onNotify={onNotify} />
      <NewApprovalRequestModal open={newReqOpen} businessId={businessId} currency={currency} workflows={workflows} onClose={() => setNewReqOpen(false)} onSaved={loadAll} onNotify={onNotify} />
      <ApprovalDetailModal
        open={Boolean(activeReqId)}
        businessId={businessId}
        requestId={activeReqId}
        users={users}
        canApprove={canApprove}
        canReject={canReject}
        canSign={canSign}
        onClose={() => setActiveReqId(null)}
        onChanged={loadAll}
        onRequestSign={(r) => {
          setSignPrefill({ entityType: 'APPROVAL_REQUEST', entityId: r.id, entityReference: r.requestNumber, content: r.title });
          setSignOpen(true);
        }}
        onNotify={onNotify}
      />
      <NewDelegationModal open={newDelOpen} businessId={businessId} users={users} onClose={() => setNewDelOpen(false)} onSaved={loadAll} onNotify={onNotify} />
      <NewSignatureProfileModal open={newProfileOpen} businessId={businessId} onClose={() => setNewProfileOpen(false)} onSaved={loadAll} onNotify={onNotify} />
      <SignDocumentModal open={signOpen} businessId={businessId} profiles={profiles} prefill={signPrefill} onClose={() => setSignOpen(false)} onSigned={loadAll} onNotify={onNotify} />
      <VerifyChainModal open={verifyOpen} verification={verifyResult} entityLabel={verifyLabel} onClose={() => setVerifyOpen(false)} />
      {newAcctType && (
        <NewPortalAccountModal open={Boolean(newAcctType)} businessId={businessId} portalType={newAcctType} contacts={contacts} onClose={() => setNewAcctType(null)} onSaved={loadAll} onNotify={onNotify} />
      )}
      {newPortalReq && (
        <NewPortalRequestModal
          open={Boolean(newPortalReq)}
          businessId={businessId}
          portalType={newPortalReq.portalType}
          contactId={newPortalReq.contactId}
          onClose={() => setNewPortalReq(null)}
          onSaved={() => {
            void loadAll();
            if (newPortalReq.portalType === 'CUSTOMER') void loadCustomerWorkspace(newPortalReq.contactId);
            else void loadSupplierWorkspace(newPortalReq.contactId);
          }}
          onNotify={onNotify}
        />
      )}
      <RespondPortalRequestModal
        open={Boolean(activePortalReq)}
        businessId={businessId}
        request={activePortalReq}
        onClose={() => setActivePortalReq(null)}
        onSaved={() => {
          void loadAll();
          if (selectedCustomerId) void loadCustomerWorkspace(selectedCustomerId);
          if (selectedSupplierId) void loadSupplierWorkspace(selectedSupplierId);
        }}
        onNotify={onNotify}
      />
      <NewBankChangeModal
        open={bankChangeOpen}
        businessId={businessId}
        suppliers={supplierContacts}
        defaultSupplierId={selectedSupplierId}
        onClose={() => setBankChangeOpen(false)}
        onSaved={() => {
          void loadAll();
          if (selectedSupplierId) void loadSupplierWorkspace(selectedSupplierId);
        }}
        onNotify={onNotify}
      />
    </div>
  );
}
