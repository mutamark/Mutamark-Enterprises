import {
  boolean,
  date,
  index,
  integer,
  numeric,
  pgTable,
  text,
  timestamp,
  uniqueIndex,
  uuid,
} from 'drizzle-orm/pg-core';
import { businesses, users } from './schema.ts';
import { contacts } from './schema-phase2.ts';

// =============================================================================
// MUTAMARK ERP — PHASE 8 SCHEMA:
// 1. Configurable Multi-Level Approval Workflows, Delegations & Escalations
// 2. Digital Signatures with explicit SRS p.13 distinction:
//    VISUAL_IMAGE vs ELECTRONIC_APPROVAL vs CRYPTOGRAPHIC_CERT (ECDSA P-256)
// 3. In-App Workflow Notifications
// 4. Customer & Supplier Portals + Authorization-Gated Supplier Bank Changes
// All monetary values use NUMERIC(19, 4).
// =============================================================================

// -----------------------------------------------------------------------------
// 1. APPROVAL WORKFLOWS & STEPS
// -----------------------------------------------------------------------------
export const approvalWorkflows = pgTable(
  'approval_workflows',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    businessId: uuid('business_id')
      .notNull()
      .references(() => businesses.id, { onDelete: 'restrict' }),
    code: text('code').notNull(),
    name: text('name').notNull(),
    entityType: text('entity_type').notNull(), // PURCHASE_REQUISITION | PURCHASE_ORDER | SUPPLIER_INVOICE | EXPENSE | PAYROLL_RUN | DOCUMENT | SALES_QUOTATION | LEAVE_REQUEST | SUPPLIER_BANK_CHANGE | GENERAL
    minAmount: numeric('min_amount', { precision: 19, scale: 4 }).notNull().default('0.0000'),
    maxAmount: numeric('max_amount', { precision: 19, scale: 4 }),
    requireAllSteps: boolean('require_all_steps').notNull().default(true),
    escalationHours: integer('escalation_hours').notNull().default(48),
    description: text('description'),
    isActive: boolean('is_active').notNull().default(true),
    createdBy: uuid('created_by').references(() => users.id, { onDelete: 'set null' }),
    createdAt: timestamp('created_at', { withTimezone: true }).defaultNow().notNull(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).defaultNow().notNull(),
  },
  (t) => [
    uniqueIndex('uq_appr_wf_biz_code').on(t.businessId, t.code),
    index('idx_appr_wf_biz_entity').on(t.businessId, t.entityType),
  ],
);

export const approvalWorkflowSteps = pgTable(
  'approval_workflow_steps',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    businessId: uuid('business_id')
      .notNull()
      .references(() => businesses.id, { onDelete: 'restrict' }),
    workflowId: uuid('workflow_id')
      .notNull()
      .references(() => approvalWorkflows.id, { onDelete: 'cascade' }),
    stepOrder: integer('step_order').notNull(),
    stepName: text('step_name').notNull(),
    approverRoleCode: text('approver_role_code'),
    approverUserId: uuid('approver_user_id').references(() => users.id, { onDelete: 'set null' }),
    escalationRoleCode: text('escalation_role_code'),
    escalationUserId: uuid('escalation_user_id').references(() => users.id, { onDelete: 'set null' }),
    minAmount: numeric('min_amount', { precision: 19, scale: 4 }).notNull().default('0.0000'),
    slaHours: integer('sla_hours').notNull().default(48),
    canDelegate: boolean('can_delegate').notNull().default(true),
    requireSignature: boolean('require_signature').notNull().default(false),
    createdAt: timestamp('created_at', { withTimezone: true }).defaultNow().notNull(),
  },
  (t) => [
    uniqueIndex('uq_appr_step_wf_order').on(t.workflowId, t.stepOrder),
    index('idx_appr_step_wf').on(t.workflowId),
  ],
);

// -----------------------------------------------------------------------------
// 2. APPROVAL REQUESTS, IMMUTABLE ACTIONS & DELEGATIONS
// -----------------------------------------------------------------------------
export const approvalRequests = pgTable(
  'approval_requests',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    businessId: uuid('business_id')
      .notNull()
      .references(() => businesses.id, { onDelete: 'restrict' }),
    requestNumber: text('request_number').notNull(),
    workflowId: uuid('workflow_id')
      .notNull()
      .references(() => approvalWorkflows.id, { onDelete: 'restrict' }),
    entityType: text('entity_type').notNull(),
    entityId: text('entity_id'),
    entityReference: text('entity_reference'),
    title: text('title').notNull(),
    description: text('description'),
    amount: numeric('amount', { precision: 19, scale: 4 }).notNull().default('0.0000'),
    currency: text('currency').notNull().default('TZS'),
    currentStepOrder: integer('current_step_order').notNull().default(1),
    totalSteps: integer('total_steps').notNull().default(1),
    status: text('status').notNull().default('PENDING'), // PENDING | ESCALATED | APPROVED | REJECTED | CANCELLED
    priority: text('priority').notNull().default('NORMAL'), // LOW | NORMAL | HIGH | URGENT
    dueAt: timestamp('due_at', { withTimezone: true }),
    requestedBy: uuid('requested_by').references(() => users.id, { onDelete: 'set null' }),
    requestedByEmail: text('requested_by_email'),
    completedAt: timestamp('completed_at', { withTimezone: true }),
    createdAt: timestamp('created_at', { withTimezone: true }).defaultNow().notNull(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).defaultNow().notNull(),
  },
  (t) => [
    uniqueIndex('uq_appr_req_biz_num').on(t.businessId, t.requestNumber),
    index('idx_appr_req_biz_status').on(t.businessId, t.status),
    index('idx_appr_req_wf').on(t.workflowId),
  ],
);

export const approvalActions = pgTable(
  'approval_actions',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    businessId: uuid('business_id')
      .notNull()
      .references(() => businesses.id, { onDelete: 'restrict' }),
    requestId: uuid('request_id')
      .notNull()
      .references(() => approvalRequests.id, { onDelete: 'cascade' }),
    stepOrder: integer('step_order').notNull().default(1),
    stepName: text('step_name'),
    action: text('action').notNull(), // SUBMITTED | APPROVED | REJECTED | COMMENTED | DELEGATED | ESCALATED | CANCELLED | SIGNED
    actorUserId: uuid('actor_user_id').references(() => users.id, { onDelete: 'set null' }),
    actorName: text('actor_name').notNull(),
    actorEmail: text('actor_email'),
    delegatedToUserId: uuid('delegated_to_user_id').references(() => users.id, { onDelete: 'set null' }),
    comment: text('comment'),
    createdAt: timestamp('created_at', { withTimezone: true }).defaultNow().notNull(),
  },
  (t) => [index('idx_appr_act_req').on(t.requestId, t.createdAt)],
);

export const approvalDelegations = pgTable(
  'approval_delegations',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    businessId: uuid('business_id')
      .notNull()
      .references(() => businesses.id, { onDelete: 'restrict' }),
    delegatorUserId: uuid('delegator_user_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    delegateUserId: uuid('delegate_user_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    entityType: text('entity_type'), // null = all entity types
    startDate: date('start_date').notNull(),
    endDate: date('end_date').notNull(),
    reason: text('reason'),
    isActive: boolean('is_active').notNull().default(true),
    createdBy: uuid('created_by').references(() => users.id, { onDelete: 'set null' }),
    createdAt: timestamp('created_at', { withTimezone: true }).defaultNow().notNull(),
  },
  (t) => [index('idx_appr_del_biz').on(t.businessId, t.isActive)],
);

// -----------------------------------------------------------------------------
// 3. DIGITAL SIGNATURES (EXPLICITLY DISTINGUISH VISUAL / ELECTRONIC / CRYPTO)
// -----------------------------------------------------------------------------
export const signatureProfiles = pgTable(
  'signature_profiles',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    businessId: uuid('business_id')
      .notNull()
      .references(() => businesses.id, { onDelete: 'restrict' }),
    userId: uuid('user_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    label: text('label').notNull(),
    // Strict SRS p.13 separation:
    // VISUAL_IMAGE = uploaded/drawn image only (NOT cryptographic verification)
    // ELECTRONIC_APPROVAL = authenticated server sign-off + SHA-256 document digest
    // CRYPTOGRAPHIC_CERT = user/public-key ECDSA P-256 cryptographic signature
    signatureKind: text('signature_kind').notNull().default('ELECTRONIC_APPROVAL'),
    imageDataUrl: text('image_data_url'),
    publicKeyPem: text('public_key_pem'),
    keyAlgorithm: text('key_algorithm'), // e.g. ECDSA-P256-SHA256
    keyFingerprint: text('key_fingerprint'),
    issuerLabel: text('issuer_label'),
    isDefault: boolean('is_default').notNull().default(false),
    isActive: boolean('is_active').notNull().default(true),
    createdAt: timestamp('created_at', { withTimezone: true }).defaultNow().notNull(),
  },
  (t) => [index('idx_sig_prof_biz_user').on(t.businessId, t.userId)],
);

export const documentSignatures = pgTable(
  'document_signatures',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    businessId: uuid('business_id')
      .notNull()
      .references(() => businesses.id, { onDelete: 'restrict' }),
    signatureNumber: text('signature_number').notNull(),
    entityType: text('entity_type').notNull(), // DOCUMENT | HR_DOCUMENT | APPROVAL_REQUEST | PURCHASE_ORDER | SALES_INVOICE | QUOTATION
    entityId: text('entity_id').notNull(),
    entityReference: text('entity_reference').notNull(),
    documentVersion: integer('document_version').notNull().default(1),
    signatureProfileId: uuid('signature_profile_id').references(() => signatureProfiles.id, { onDelete: 'set null' }),
    signatureKind: text('signature_kind').notNull(), // VISUAL_IMAGE | ELECTRONIC_APPROVAL | CRYPTOGRAPHIC_CERT
    verificationClass: text('verification_class').notNull(), // VISUAL_ONLY_NOT_CRYPTOGRAPHIC | AUTHENTICATED_ELECTRONIC_APPROVAL | CRYPTOGRAPHIC_ECDSA_VERIFIED | CRYPTOGRAPHIC_VERIFICATION_FAILED
    signerUserId: uuid('signer_user_id').references(() => users.id, { onDelete: 'set null' }),
    signerName: text('signer_name').notNull(),
    signerEmail: text('signer_email').notNull(),
    signerRole: text('signer_role'),
    signedAt: timestamp('signed_at', { withTimezone: true }).defaultNow().notNull(),
    contentSha256: text('content_sha256').notNull(),
    previousSignatureHash: text('previous_signature_hash'),
    chainHash: text('chain_hash').notNull(),
    cryptographicSignatureB64: text('cryptographic_signature_b64'),
    publicKeyFingerprint: text('public_key_fingerprint'),
    visualImageSnapshot: text('visual_image_snapshot'),
    reason: text('reason'),
    ipAddress: text('ip_address'),
    userAgent: text('user_agent'),
    createdAt: timestamp('created_at', { withTimezone: true }).defaultNow().notNull(),
  },
  (t) => [
    uniqueIndex('uq_doc_sig_biz_num').on(t.businessId, t.signatureNumber),
    index('idx_doc_sig_entity').on(t.businessId, t.entityType, t.entityId),
  ],
);

// -----------------------------------------------------------------------------
// 4. IN-APP WORKFLOW & PORTAL NOTIFICATIONS
// -----------------------------------------------------------------------------
export const workflowNotifications = pgTable(
  'workflow_notifications',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    businessId: uuid('business_id')
      .notNull()
      .references(() => businesses.id, { onDelete: 'restrict' }),
    recipientUserId: uuid('recipient_user_id').references(() => users.id, { onDelete: 'cascade' }),
    recipientPortalAccountId: uuid('recipient_portal_account_id'),
    category: text('category').notNull().default('APPROVAL'), // APPROVAL | SIGNATURE | ESCALATION | PORTAL_ENQUIRY | BANK_CHANGE | SYSTEM
    title: text('title').notNull(),
    message: text('message').notNull(),
    entityType: text('entity_type'),
    entityId: text('entity_id'),
    isRead: boolean('is_read').notNull().default(false),
    readAt: timestamp('read_at', { withTimezone: true }),
    createdAt: timestamp('created_at', { withTimezone: true }).defaultNow().notNull(),
  },
  (t) => [index('idx_wf_notif_biz_read').on(t.businessId, t.isRead, t.createdAt)],
);

// -----------------------------------------------------------------------------
// 5. CUSTOMER & SUPPLIER PORTALS
// -----------------------------------------------------------------------------
export const portalAccounts = pgTable(
  'portal_accounts',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    businessId: uuid('business_id')
      .notNull()
      .references(() => businesses.id, { onDelete: 'restrict' }),
    contactId: uuid('contact_id')
      .notNull()
      .references(() => contacts.id, { onDelete: 'cascade' }),
    portalType: text('portal_type').notNull(), // CUSTOMER | SUPPLIER
    email: text('email').notNull(),
    displayName: text('display_name').notNull(),
    inviteTokenHash: text('invite_token_hash'),
    inviteExpiresAt: timestamp('invite_expires_at', { withTimezone: true }),
    linkedUserId: uuid('linked_user_id').references(() => users.id, { onDelete: 'set null' }),
    status: text('status').notNull().default('PENDING_APPROVAL'), // PENDING_APPROVAL | ACTIVE | SUSPENDED | REVOKED
    lastAccessAt: timestamp('last_access_at', { withTimezone: true }),
    notes: text('notes'),
    approvedBy: uuid('approved_by').references(() => users.id, { onDelete: 'set null' }),
    approvedAt: timestamp('approved_at', { withTimezone: true }),
    createdBy: uuid('created_by').references(() => users.id, { onDelete: 'set null' }),
    createdAt: timestamp('created_at', { withTimezone: true }).defaultNow().notNull(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).defaultNow().notNull(),
  },
  (t) => [
    uniqueIndex('uq_portal_acct_biz_type_email').on(t.businessId, t.portalType, t.email),
    index('idx_portal_acct_contact').on(t.contactId),
  ],
);

export const portalRequests = pgTable(
  'portal_requests',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    businessId: uuid('business_id')
      .notNull()
      .references(() => businesses.id, { onDelete: 'restrict' }),
    requestNumber: text('request_number').notNull(),
    portalType: text('portal_type').notNull(), // CUSTOMER | SUPPLIER
    contactId: uuid('contact_id')
      .notNull()
      .references(() => contacts.id, { onDelete: 'cascade' }),
    portalAccountId: uuid('portal_account_id').references(() => portalAccounts.id, { onDelete: 'set null' }),
    requestType: text('request_type').notNull().default('ENQUIRY'), // ENQUIRY | SERVICE_REQUEST | QUOTE_FEEDBACK | DELIVERY_NOTICE | INVOICE_SUBMISSION | DOCUMENT_SUBMISSION | SUPPORT
    subject: text('subject').notNull(),
    bodyHtml: text('body_html').notNull(),
    referenceNumber: text('reference_number'),
    amount: numeric('amount', { precision: 19, scale: 4 }),
    expectedDate: date('expected_date'),
    status: text('status').notNull().default('OPEN'), // OPEN | IN_REVIEW | RESPONDED | RESOLVED | CLOSED
    staffResponseHtml: text('staff_response_html'),
    respondedBy: uuid('responded_by').references(() => users.id, { onDelete: 'set null' }),
    respondedAt: timestamp('responded_at', { withTimezone: true }),
    createdAt: timestamp('created_at', { withTimezone: true }).defaultNow().notNull(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).defaultNow().notNull(),
  },
  (t) => [
    uniqueIndex('uq_portal_req_biz_num').on(t.businessId, t.requestNumber),
    index('idx_portal_req_biz_type').on(t.businessId, t.portalType, t.status),
    index('idx_portal_req_contact').on(t.contactId),
  ],
);

// -----------------------------------------------------------------------------
// 6. AUTHORIZATION-GATED SUPPLIER BANK DETAILS (SRS p.13)
// -----------------------------------------------------------------------------
export const supplierBankChangeRequests = pgTable(
  'supplier_bank_change_requests',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    businessId: uuid('business_id')
      .notNull()
      .references(() => businesses.id, { onDelete: 'restrict' }),
    requestNumber: text('request_number').notNull(),
    supplierId: uuid('supplier_id')
      .notNull()
      .references(() => contacts.id, { onDelete: 'cascade' }),
    portalAccountId: uuid('portal_account_id').references(() => portalAccounts.id, { onDelete: 'set null' }),
    bankName: text('bank_name').notNull(),
    accountName: text('account_name').notNull(),
    accountNumber: text('account_number').notNull(),
    branchName: text('branch_name'),
    swiftCode: text('swift_code'),
    mobileMoneyProvider: text('mobile_money_provider'),
    mobileMoneyNumber: text('mobile_money_number'),
    reason: text('reason').notNull(),
    status: text('status').notNull().default('PENDING_VERIFICATION'), // PENDING_VERIFICATION | VERIFIED | APPROVED | REJECTED
    requestedByUserId: uuid('requested_by_user_id').references(() => users.id, { onDelete: 'set null' }),
    requestedByEmail: text('requested_by_email'),
    verifiedByUserId: uuid('verified_by_user_id').references(() => users.id, { onDelete: 'set null' }),
    verifiedAt: timestamp('verified_at', { withTimezone: true }),
    verificationNotes: text('verification_notes'),
    approvedByUserId: uuid('approved_by_user_id').references(() => users.id, { onDelete: 'set null' }),
    approvedAt: timestamp('approved_at', { withTimezone: true }),
    approvalNotes: text('approval_notes'),
    rejectionReason: text('rejection_reason'),
    approvalRequestId: uuid('approval_request_id').references(() => approvalRequests.id, { onDelete: 'set null' }),
    createdAt: timestamp('created_at', { withTimezone: true }).defaultNow().notNull(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).defaultNow().notNull(),
  },
  (t) => [
    uniqueIndex('uq_sup_bank_chg_biz_num').on(t.businessId, t.requestNumber),
    index('idx_sup_bank_chg_biz_status').on(t.businessId, t.status),
    index('idx_sup_bank_chg_sup').on(t.supplierId),
  ],
);

export const supplierBankAccounts = pgTable(
  'supplier_bank_accounts',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    businessId: uuid('business_id')
      .notNull()
      .references(() => businesses.id, { onDelete: 'restrict' }),
    supplierId: uuid('supplier_id')
      .notNull()
      .references(() => contacts.id, { onDelete: 'cascade' }),
    bankName: text('bank_name').notNull(),
    accountName: text('account_name').notNull(),
    accountNumber: text('account_number').notNull(),
    branchName: text('branch_name'),
    swiftCode: text('swift_code'),
    mobileMoneyProvider: text('mobile_money_provider'),
    mobileMoneyNumber: text('mobile_money_number'),
    lastChangeRequestId: uuid('last_change_request_id').references(() => supplierBankChangeRequests.id, { onDelete: 'set null' }),
    verifiedAt: timestamp('verified_at', { withTimezone: true }),
    authorizedByUserId: uuid('authorized_by_user_id').references(() => users.id, { onDelete: 'set null' }),
    updatedAt: timestamp('updated_at', { withTimezone: true }).defaultNow().notNull(),
  },
  (t) => [uniqueIndex('uq_sup_bank_acct_biz_sup').on(t.businessId, t.supplierId)],
);
