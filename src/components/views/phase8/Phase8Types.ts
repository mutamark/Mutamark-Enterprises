export interface Phase8Summary {
  pendingApprovals: number;
  escalatedApprovals: number;
  totalSignatures: number;
  verifiedCryptoSignatures: number;
  activePortalAccounts: number;
  openPortalRequests: number;
  pendingBankChanges: number;
  unreadNotifications: number;
}

export interface ApprovalWorkflowStepItem {
  id?: string;
  stepOrder: number;
  stepName: string;
  approverRoleCode: string | null;
  approverUserId: string | null;
  escalationRoleCode: string | null;
  escalationUserId: string | null;
  minAmount: string;
  slaHours: number;
  canDelegate: boolean;
  requireSignature: boolean;
}

export interface ApprovalWorkflowItem {
  id: string;
  code: string;
  name: string;
  entityType: string;
  minAmount: string;
  maxAmount: string | null;
  requireAllSteps: boolean;
  escalationHours: number;
  description: string | null;
  isActive: boolean;
  steps: ApprovalWorkflowStepItem[];
}

export interface ApprovalRequestItem {
  id: string;
  requestNumber: string;
  workflowId: string;
  workflowCode?: string;
  workflowName?: string;
  entityType: string;
  entityId: string | null;
  entityReference: string | null;
  title: string;
  description: string | null;
  amount: string;
  currency: string;
  currentStepOrder: number;
  totalSteps: number;
  status: string;
  priority: string;
  dueAt: string | null;
  requestedBy: string | null;
  requesterName?: string;
  completedAt: string | null;
  createdAt: string;
}

export interface ApprovalActionItem {
  id: string;
  stepOrder: number;
  stepName: string | null;
  action: string;
  actorName: string;
  actorEmail: string | null;
  comment: string | null;
  createdAt: string;
}

export interface ApprovalDelegationItem {
  id: string;
  delegatorUserId: string;
  delegatorName: string;
  delegateUserId: string;
  delegateName: string;
  entityType: string | null;
  startDate: string;
  endDate: string;
  reason: string | null;
  isActive: boolean;
}

export type SignatureKind = 'VISUAL_IMAGE' | 'ELECTRONIC_APPROVAL' | 'CRYPTOGRAPHIC_CERT';

export interface SignatureProfileItem {
  id: string;
  userId: string;
  userName?: string;
  userEmail?: string;
  label: string;
  signatureKind: SignatureKind;
  imageDataUrl: string | null;
  publicKeyPem: string | null;
  keyAlgorithm: string | null;
  keyFingerprint: string | null;
  issuerLabel: string | null;
  isDefault: boolean;
  isActive: boolean;
  createdAt: string;
}

export interface DocumentSignatureItem {
  id: string;
  signatureNumber: string;
  entityType: string;
  entityId: string;
  entityReference: string;
  documentVersion: number;
  signatureProfileId: string | null;
  signatureKind: SignatureKind;
  verificationClass: string;
  signerName: string;
  signerEmail: string;
  signerRole: string | null;
  signedAt: string;
  contentSha256: string;
  previousSignatureHash: string | null;
  chainHash: string;
  cryptographicSignatureB64: string | null;
  publicKeyFingerprint: string | null;
  visualImageSnapshot: string | null;
  reason: string | null;
}

export interface SignatureVerificationResult {
  intact: boolean;
  total: number;
  verifiedCryptographic: number;
  electronicApprovals: number;
  visualOnlyCount: number;
  issues: string[];
}

export interface PortalAccountItem {
  id: string;
  contactId: string;
  contactCode: string;
  contactName: string;
  portalType: 'CUSTOMER' | 'SUPPLIER';
  email: string;
  displayName: string;
  status: string;
  lastAccessAt: string | null;
  inviteExpiresAt: string | null;
  notes: string | null;
  createdAt: string;
}

export interface PortalRequestItem {
  id: string;
  requestNumber: string;
  portalType: 'CUSTOMER' | 'SUPPLIER';
  contactId: string;
  contactCode?: string;
  contactName?: string;
  requestType: string;
  subject: string;
  bodyHtml: string;
  referenceNumber: string | null;
  amount: string | null;
  expectedDate: string | null;
  status: string;
  staffResponseHtml: string | null;
  respondedAt: string | null;
  createdAt: string;
}

export interface SupplierBankAccountItem {
  id: string;
  supplierId: string;
  bankName: string;
  accountName: string;
  accountNumber: string;
  branchName: string | null;
  swiftCode: string | null;
  mobileMoneyProvider: string | null;
  mobileMoneyNumber: string | null;
  verifiedAt: string | null;
  updatedAt: string;
}

export interface SupplierBankChangeItem {
  id: string;
  requestNumber: string;
  supplierId: string;
  supplierCode?: string;
  supplierName?: string;
  bankName: string;
  accountName: string;
  accountNumber: string;
  branchName: string | null;
  swiftCode: string | null;
  mobileMoneyProvider: string | null;
  mobileMoneyNumber: string | null;
  reason: string;
  status: string;
  requestedByEmail: string | null;
  verifiedAt: string | null;
  verificationNotes: string | null;
  approvedAt: string | null;
  approvalNotes: string | null;
  rejectionReason: string | null;
  createdAt: string;
}

export interface WorkflowNotificationItem {
  id: string;
  category: string;
  title: string;
  message: string;
  entityType: string | null;
  entityId: string | null;
  isRead: boolean;
  createdAt: string;
}

export interface SimpleContactOption {
  id: string;
  code: string;
  name: string;
  contactType: string;
  email: string | null;
}

export interface SimpleUserOption {
  id: string;
  fullName: string;
  email: string;
}

export const ENTITY_TYPES = [
  'PURCHASE_REQUISITION',
  'PURCHASE_ORDER',
  'SUPPLIER_INVOICE',
  'EXPENSE',
  'PAYROLL_RUN',
  'DOCUMENT',
  'SALES_QUOTATION',
  'LEAVE_REQUEST',
  'SUPPLIER_BANK_CHANGE',
  'GENERAL',
] as const;

export const ROLE_CODE_OPTIONS = [
  { code: 'BRANCH_MANAGER', label: 'Branch Manager' },
  { code: 'ACCOUNTANT', label: 'Accountant' },
  { code: 'PROCUREMENT_OFFICER', label: 'Procurement Officer' },
  { code: 'HR_OFFICER', label: 'HR Officer' },
  { code: 'PROJECT_MANAGER', label: 'Project Manager' },
  { code: 'BUSINESS_ADMIN', label: 'Business Administrator' },
  { code: 'SUPER_ADMIN', label: 'Super Administrator' },
];

export const SIGNATURE_KIND_META: Record<
  SignatureKind,
  { label: string; shortNote: string; verificationLabel: string }
> = {
  VISUAL_IMAGE: {
    label: 'Visual Signature Image',
    shortNote: 'Appearance only — NOT cryptographic verification.',
    verificationLabel: 'Visual Only · Not Cryptographic',
  },
  ELECTRONIC_APPROVAL: {
    label: 'Electronic Approval',
    shortNote: 'Authenticated ERP user sign-off + SHA-256 document digest.',
    verificationLabel: 'Authenticated Electronic Record',
  },
  CRYPTOGRAPHIC_CERT: {
    label: 'Cryptographic Signature (ECDSA)',
    shortNote: 'Real asymmetric signature verified against registered public key PEM.',
    verificationLabel: 'Cryptographically Verified',
  },
};

export function formatVerificationClass(vc: string): string {
  switch (vc) {
    case 'VISUAL_ONLY_NOT_CRYPTOGRAPHIC':
      return 'Visual Only (Not Cryptographic)';
    case 'AUTHENTICATED_ELECTRONIC_APPROVAL':
      return 'Electronic Approval (SHA-256)';
    case 'CRYPTOGRAPHIC_ECDSA_VERIFIED':
      return 'Cryptographic ECDSA Verified';
    case 'CRYPTOGRAPHIC_VERIFICATION_FAILED':
      return 'Cryptographic Check Failed';
    default:
      return vc.replace(/_/g, ' ');
  }
}

export function maskAccountNumber(num: string): string {
  if (!num || num.length <= 4) return num;
  return `${'•'.repeat(Math.max(4, num.length - 4))}${num.slice(-4)}`;
}
