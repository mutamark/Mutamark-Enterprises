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
  type AnyPgColumn,
} from 'drizzle-orm/pg-core';
import { branches, businesses, departments, users } from './schema.ts';
import { chartOfAccounts, contacts, journalEntries, products } from './schema-phase2.ts';
import { employees } from './schema-phase6.ts';

// =============================================================================
// MUTAMARK ERP — PHASE 7 SCHEMA:
// Fixed Assets (Categories, Depreciation, Transfers, Maintenance),
// Projects & Milestones, Tasks (Dependencies, Checklists, Comments),
// Warranties & Service Claims, and Central Document Management Repository.
// All monetary values use NUMERIC(19, 4); rates use NUMERIC(7, 4).
// =============================================================================

// -----------------------------------------------------------------------------
// 1. FIXED ASSET CATEGORIES
// -----------------------------------------------------------------------------
export const assetCategories = pgTable(
  'asset_categories',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    businessId: uuid('business_id')
      .notNull()
      .references(() => businesses.id, { onDelete: 'restrict' }),
    code: text('code').notNull(),
    name: text('name').notNull(),
    depreciationMethod: text('depreciation_method').notNull().default('STRAIGHT_LINE'), // STRAIGHT_LINE | DECLINING_BALANCE
    usefulLifeMonths: integer('useful_life_months').notNull().default(60),
    annualRatePercent: numeric('annual_rate_percent', { precision: 7, scale: 4 }).notNull().default('20.0000'),
    salvagePercent: numeric('salvage_percent', { precision: 7, scale: 4 }).notNull().default('0.0000'),
    assetGlAccountId: uuid('asset_gl_account_id').references(() => chartOfAccounts.id, { onDelete: 'restrict' }),
    accumulatedDepGlAccountId: uuid('accumulated_dep_gl_account_id').references(() => chartOfAccounts.id, { onDelete: 'restrict' }),
    depreciationExpGlAccountId: uuid('depreciation_exp_gl_account_id').references(() => chartOfAccounts.id, { onDelete: 'restrict' }),
    isActive: boolean('is_active').notNull().default(true),
    createdAt: timestamp('created_at', { withTimezone: true }).defaultNow().notNull(),
  },
  (t) => [
    uniqueIndex('uq_asset_cat_biz_code').on(t.businessId, t.code),
    index('idx_asset_cat_biz').on(t.businessId),
  ],
);

// -----------------------------------------------------------------------------
// 2. FIXED ASSETS REGISTER
// -----------------------------------------------------------------------------
export const fixedAssets = pgTable(
  'fixed_assets',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    businessId: uuid('business_id')
      .notNull()
      .references(() => businesses.id, { onDelete: 'restrict' }),
    categoryId: uuid('category_id')
      .notNull()
      .references(() => assetCategories.id, { onDelete: 'restrict' }),
    branchId: uuid('branch_id').references(() => branches.id, { onDelete: 'set null' }),
    departmentId: uuid('department_id').references(() => departments.id, { onDelete: 'set null' }),
    custodianEmployeeId: uuid('custodian_employee_id').references(() => employees.id, { onDelete: 'set null' }),
    supplierContactId: uuid('supplier_contact_id').references(() => contacts.id, { onDelete: 'set null' }),
    assetCode: text('asset_code').notNull(),
    name: text('name').notNull(),
    description: text('description'),
    serialNumber: text('serial_number'),
    location: text('location'),
    purchaseDate: date('purchase_date').notNull(),
    inServiceDate: date('in_service_date').notNull(),
    purchaseCost: numeric('purchase_cost', { precision: 19, scale: 4 }).notNull(),
    salvageValue: numeric('salvage_value', { precision: 19, scale: 4 }).notNull().default('0.0000'),
    accumulatedDepreciation: numeric('accumulated_depreciation', { precision: 19, scale: 4 }).notNull().default('0.0000'),
    netBookValue: numeric('net_book_value', { precision: 19, scale: 4 }).notNull(),
    usefulLifeMonths: integer('useful_life_months').notNull().default(60),
    depreciationMethod: text('depreciation_method').notNull().default('STRAIGHT_LINE'),
    warrantyExpiryDate: date('warranty_expiry_date'),
    lastVerifiedDate: date('last_verified_date'),
    status: text('status').notNull().default('ACTIVE'), // ACTIVE | UNDER_MAINTENANCE | DISPOSED | WRITTEN_OFF
    acquisitionJournalId: uuid('acquisition_journal_id').references(() => journalEntries.id, { onDelete: 'restrict' }),
    disposalDate: date('disposal_date'),
    disposalProceeds: numeric('disposal_proceeds', { precision: 19, scale: 4 }),
    disposalNotes: text('disposal_notes'),
    disposalJournalId: uuid('disposal_journal_id').references(() => journalEntries.id, { onDelete: 'restrict' }),
    createdBy: uuid('created_by').references(() => users.id, { onDelete: 'set null' }),
    createdAt: timestamp('created_at', { withTimezone: true }).defaultNow().notNull(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).defaultNow().notNull(),
  },
  (t) => [
    uniqueIndex('uq_fixed_asset_biz_code').on(t.businessId, t.assetCode),
    index('idx_fixed_asset_biz_status').on(t.businessId, t.status),
    index('idx_fixed_asset_cat').on(t.categoryId),
  ],
);

// -----------------------------------------------------------------------------
// 3. FIXED ASSET DEPRECIATION SCHEDULES (POSTED GL LOG)
// -----------------------------------------------------------------------------
export const assetDepreciationSchedules = pgTable(
  'asset_depreciation_schedules',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    businessId: uuid('business_id')
      .notNull()
      .references(() => businesses.id, { onDelete: 'restrict' }),
    assetId: uuid('asset_id')
      .notNull()
      .references(() => fixedAssets.id, { onDelete: 'cascade' }),
    periodYear: integer('period_year').notNull(),
    periodMonth: integer('period_month').notNull(),
    depreciationDate: date('depreciation_date').notNull(),
    amount: numeric('amount', { precision: 19, scale: 4 }).notNull(),
    accumulatedAfter: numeric('accumulated_after', { precision: 19, scale: 4 }).notNull(),
    nbvAfter: numeric('nbv_after', { precision: 19, scale: 4 }).notNull(),
    journalEntryId: uuid('journal_entry_id').references(() => journalEntries.id, { onDelete: 'restrict' }),
    postedBy: uuid('posted_by').references(() => users.id, { onDelete: 'set null' }),
    createdAt: timestamp('created_at', { withTimezone: true }).defaultNow().notNull(),
  },
  (t) => [
    uniqueIndex('uq_asset_dep_period').on(t.assetId, t.periodYear, t.periodMonth),
    index('idx_asset_dep_biz_period').on(t.businessId, t.periodYear, t.periodMonth),
  ],
);

// -----------------------------------------------------------------------------
// 4. ASSET TRANSFERS & MAINTENANCE LOGS
// -----------------------------------------------------------------------------
export const assetTransfers = pgTable(
  'asset_transfers',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    businessId: uuid('business_id')
      .notNull()
      .references(() => businesses.id, { onDelete: 'restrict' }),
    assetId: uuid('asset_id')
      .notNull()
      .references(() => fixedAssets.id, { onDelete: 'cascade' }),
    transferDate: date('transfer_date').notNull(),
    fromBranchId: uuid('from_branch_id').references(() => branches.id, { onDelete: 'set null' }),
    toBranchId: uuid('to_branch_id').references(() => branches.id, { onDelete: 'set null' }),
    fromDepartmentId: uuid('from_department_id').references(() => departments.id, { onDelete: 'set null' }),
    toDepartmentId: uuid('to_department_id').references(() => departments.id, { onDelete: 'set null' }),
    fromCustodianId: uuid('from_custodian_id').references(() => employees.id, { onDelete: 'set null' }),
    toCustodianId: uuid('to_custodian_id').references(() => employees.id, { onDelete: 'set null' }),
    fromLocation: text('from_location'),
    toLocation: text('to_location'),
    reason: text('reason'),
    recordedBy: uuid('recorded_by').references(() => users.id, { onDelete: 'set null' }),
    createdAt: timestamp('created_at', { withTimezone: true }).defaultNow().notNull(),
  },
  (t) => [index('idx_asset_transfer_asset').on(t.assetId)],
);

export const assetMaintenanceLogs = pgTable(
  'asset_maintenance_logs',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    businessId: uuid('business_id')
      .notNull()
      .references(() => businesses.id, { onDelete: 'restrict' }),
    assetId: uuid('asset_id')
      .notNull()
      .references(() => fixedAssets.id, { onDelete: 'cascade' }),
    maintenanceType: text('maintenance_type').notNull().default('PREVENTIVE'), // PREVENTIVE | CORRECTIVE | INSPECTION | WARRANTY_CLAIM
    scheduledDate: date('scheduled_date').notNull(),
    completedDate: date('completed_date'),
    vendorName: text('vendor_name'),
    cost: numeric('cost', { precision: 19, scale: 4 }).notNull().default('0.0000'),
    status: text('status').notNull().default('SCHEDULED'), // SCHEDULED | IN_PROGRESS | COMPLETED | CANCELLED
    notes: text('notes'),
    nextDueDate: date('next_due_date'),
    createdBy: uuid('created_by').references(() => users.id, { onDelete: 'set null' }),
    createdAt: timestamp('created_at', { withTimezone: true }).defaultNow().notNull(),
  },
  (t) => [index('idx_asset_maint_biz').on(t.businessId, t.status)],
);

// -----------------------------------------------------------------------------
// 5. PROJECTS, MILESTONES & PROJECT FINANCIALS
// -----------------------------------------------------------------------------
export const projects = pgTable(
  'projects',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    businessId: uuid('business_id')
      .notNull()
      .references(() => businesses.id, { onDelete: 'restrict' }),
    projectCode: text('project_code').notNull(),
    name: text('name').notNull(),
    clientContactId: uuid('client_contact_id').references(() => contacts.id, { onDelete: 'set null' }),
    branchId: uuid('branch_id').references(() => branches.id, { onDelete: 'set null' }),
    departmentId: uuid('department_id').references(() => departments.id, { onDelete: 'set null' }),
    managerEmployeeId: uuid('manager_employee_id').references(() => employees.id, { onDelete: 'set null' }),
    startDate: date('start_date').notNull(),
    endDate: date('end_date'),
    budgetAmount: numeric('budget_amount', { precision: 19, scale: 4 }).notNull().default('0.0000'),
    actualCost: numeric('actual_cost', { precision: 19, scale: 4 }).notNull().default('0.0000'),
    recognizedRevenue: numeric('recognized_revenue', { precision: 19, scale: 4 }).notNull().default('0.0000'),
    status: text('status').notNull().default('PLANNING'), // PLANNING | ACTIVE | ON_HOLD | COMPLETED | CANCELLED
    description: text('description'),
    createdBy: uuid('created_by').references(() => users.id, { onDelete: 'set null' }),
    createdAt: timestamp('created_at', { withTimezone: true }).defaultNow().notNull(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).defaultNow().notNull(),
  },
  (t) => [
    uniqueIndex('uq_project_biz_code').on(t.businessId, t.projectCode),
    index('idx_project_biz_status').on(t.businessId, t.status),
  ],
);

export const projectMilestones = pgTable(
  'project_milestones',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    businessId: uuid('business_id')
      .notNull()
      .references(() => businesses.id, { onDelete: 'restrict' }),
    projectId: uuid('project_id')
      .notNull()
      .references(() => projects.id, { onDelete: 'cascade' }),
    title: text('title').notNull(),
    dueDate: date('due_date').notNull(),
    targetAmount: numeric('target_amount', { precision: 19, scale: 4 }).notNull().default('0.0000'),
    status: text('status').notNull().default('PENDING'), // PENDING | IN_PROGRESS | COMPLETED
    completedAt: timestamp('completed_at', { withTimezone: true }),
    description: text('description'),
    createdAt: timestamp('created_at', { withTimezone: true }).defaultNow().notNull(),
  },
  (t) => [index('idx_milestone_project').on(t.projectId)],
);

export const projectFinancials = pgTable(
  'project_financials',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    businessId: uuid('business_id')
      .notNull()
      .references(() => businesses.id, { onDelete: 'restrict' }),
    projectId: uuid('project_id')
      .notNull()
      .references(() => projects.id, { onDelete: 'cascade' }),
    entryType: text('entry_type').notNull(), // EXPENSE | REVENUE
    entryDate: date('entry_date').notNull(),
    description: text('description').notNull(),
    amount: numeric('amount', { precision: 19, scale: 4 }).notNull(),
    reference: text('reference'),
    recordedBy: uuid('recorded_by').references(() => users.id, { onDelete: 'set null' }),
    createdAt: timestamp('created_at', { withTimezone: true }).defaultNow().notNull(),
  },
  (t) => [index('idx_proj_fin_project').on(t.projectId)],
);

// -----------------------------------------------------------------------------
// 6. TASKS, CHECKLISTS & COMMENTS
// -----------------------------------------------------------------------------
export const tasks = pgTable(
  'tasks',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    businessId: uuid('business_id')
      .notNull()
      .references(() => businesses.id, { onDelete: 'restrict' }),
    projectId: uuid('project_id').references(() => projects.id, { onDelete: 'cascade' }),
    assigneeEmployeeId: uuid('assignee_employee_id').references(() => employees.id, { onDelete: 'set null' }),
    dependsOnTaskId: uuid('depends_on_task_id').references((): AnyPgColumn => tasks.id, { onDelete: 'set null' }),
    taskNumber: text('task_number').notNull(),
    title: text('title').notNull(),
    description: text('description'),
    priority: text('priority').notNull().default('MEDIUM'), // LOW | MEDIUM | HIGH | URGENT
    status: text('status').notNull().default('TODO'), // TODO | IN_PROGRESS | REVIEW | DONE | BLOCKED
    dueDate: date('due_date'),
    estimatedHours: numeric('estimated_hours', { precision: 7, scale: 2 }).notNull().default('0.00'),
    actualHours: numeric('actual_hours', { precision: 7, scale: 2 }).notNull().default('0.00'),
    createdBy: uuid('created_by').references(() => users.id, { onDelete: 'set null' }),
    createdAt: timestamp('created_at', { withTimezone: true }).defaultNow().notNull(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).defaultNow().notNull(),
  },
  (t) => [
    uniqueIndex('uq_task_biz_num').on(t.businessId, t.taskNumber),
    index('idx_task_biz_status').on(t.businessId, t.status),
    index('idx_task_project').on(t.projectId),
  ],
);

export const taskChecklists = pgTable(
  'task_checklists',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    businessId: uuid('business_id')
      .notNull()
      .references(() => businesses.id, { onDelete: 'restrict' }),
    taskId: uuid('task_id')
      .notNull()
      .references(() => tasks.id, { onDelete: 'cascade' }),
    title: text('title').notNull(),
    isCompleted: boolean('is_completed').notNull().default(false),
    createdAt: timestamp('created_at', { withTimezone: true }).defaultNow().notNull(),
  },
  (t) => [index('idx_task_chk_task').on(t.taskId)],
);

export const taskComments = pgTable(
  'task_comments',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    businessId: uuid('business_id')
      .notNull()
      .references(() => businesses.id, { onDelete: 'restrict' }),
    taskId: uuid('task_id')
      .notNull()
      .references(() => tasks.id, { onDelete: 'cascade' }),
    authorUserId: uuid('author_user_id').references(() => users.id, { onDelete: 'set null' }),
    authorName: text('author_name').notNull(),
    body: text('body').notNull(),
    createdAt: timestamp('created_at', { withTimezone: true }).defaultNow().notNull(),
  },
  (t) => [index('idx_task_cmt_task').on(t.taskId)],
);

// -----------------------------------------------------------------------------
// 7. WARRANTIES & SERVICE CLAIMS
// -----------------------------------------------------------------------------
export const warrantyRecords = pgTable(
  'warranty_records',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    businessId: uuid('business_id')
      .notNull()
      .references(() => businesses.id, { onDelete: 'restrict' }),
    warrantyNumber: text('warranty_number').notNull(),
    productId: uuid('product_id').references(() => products.id, { onDelete: 'set null' }),
    contactId: uuid('contact_id').references(() => contacts.id, { onDelete: 'set null' }),
    itemName: text('item_name').notNull(),
    invoiceRef: text('invoice_ref'),
    serialNumber: text('serial_number'),
    startDate: date('start_date').notNull(),
    endDate: date('end_date').notNull(),
    coverageTerms: text('coverage_terms'),
    status: text('status').notNull().default('ACTIVE'), // ACTIVE | EXPIRED | CLAIMED | VOID
    createdBy: uuid('created_by').references(() => users.id, { onDelete: 'set null' }),
    createdAt: timestamp('created_at', { withTimezone: true }).defaultNow().notNull(),
  },
  (t) => [
    uniqueIndex('uq_warranty_biz_num').on(t.businessId, t.warrantyNumber),
    index('idx_warranty_biz_status').on(t.businessId, t.status),
  ],
);

export const warrantyClaims = pgTable(
  'warranty_claims',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    businessId: uuid('business_id')
      .notNull()
      .references(() => businesses.id, { onDelete: 'restrict' }),
    warrantyId: uuid('warranty_id')
      .notNull()
      .references(() => warrantyRecords.id, { onDelete: 'cascade' }),
    claimNumber: text('claim_number').notNull(),
    claimDate: date('claim_date').notNull(),
    issueDescription: text('issue_description').notNull(),
    resolutionType: text('resolution_type'), // REPAIR | REPLACE | REFUND | REJECTED
    resolutionNotes: text('resolution_notes'),
    serviceCost: numeric('service_cost', { precision: 19, scale: 4 }).notNull().default('0.0000'),
    status: text('status').notNull().default('OPEN'), // OPEN | IN_PROGRESS | RESOLVED | REJECTED
    resolvedAt: timestamp('resolved_at', { withTimezone: true }),
    createdBy: uuid('created_by').references(() => users.id, { onDelete: 'set null' }),
    createdAt: timestamp('created_at', { withTimezone: true }).defaultNow().notNull(),
  },
  (t) => [
    uniqueIndex('uq_warranty_claim_biz_num').on(t.businessId, t.claimNumber),
    index('idx_warranty_claim_wrn').on(t.warrantyId),
  ],
);

// -----------------------------------------------------------------------------
// 8. CENTRAL DOCUMENT MANAGEMENT REPOSITORY
// -----------------------------------------------------------------------------
export const documentFolders = pgTable(
  'document_folders',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    businessId: uuid('business_id')
      .notNull()
      .references(() => businesses.id, { onDelete: 'restrict' }),
    parentFolderId: uuid('parent_folder_id').references((): AnyPgColumn => documentFolders.id, { onDelete: 'set null' }),
    code: text('code').notNull(),
    name: text('name').notNull(),
    accessScope: text('access_scope').notNull().default('ALL_STAFF'), // ALL_STAFF | MANAGEMENT | FINANCE | HR | RESTRICTED
    description: text('description'),
    createdAt: timestamp('created_at', { withTimezone: true }).defaultNow().notNull(),
  },
  (t) => [uniqueIndex('uq_doc_folder_biz_code').on(t.businessId, t.code)],
);

export const documents = pgTable(
  'documents',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    businessId: uuid('business_id')
      .notNull()
      .references(() => businesses.id, { onDelete: 'restrict' }),
    folderId: uuid('folder_id').references(() => documentFolders.id, { onDelete: 'set null' }),
    documentNumber: text('document_number').notNull(),
    category: text('category').notNull().default('GENERAL'), // CONTRACT | POLICY | TAX_FILING | ASSET_DEED | PROJECT_SPEC | WARRANTY | GENERAL
    title: text('title').notNull(),
    tags: text('tags'),
    contentHtml: text('content_html').notNull(),
    currentVersion: integer('current_version').notNull().default(1),
    accessLevel: text('access_level').notNull().default('STANDARD'), // STANDARD | CONFIDENTIAL | RESTRICTED
    retentionYears: integer('retention_years').notNull().default(7),
    retentionUntil: date('retention_until'),
    linkedEntityType: text('linked_entity_type'),
    linkedEntityId: text('linked_entity_id'),
    status: text('status').notNull().default('ACTIVE'), // ACTIVE | ARCHIVED
    createdBy: uuid('created_by').references(() => users.id, { onDelete: 'set null' }),
    createdAt: timestamp('created_at', { withTimezone: true }).defaultNow().notNull(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).defaultNow().notNull(),
  },
  (t) => [
    uniqueIndex('uq_docs_biz_num').on(t.businessId, t.documentNumber),
    index('idx_docs_biz_folder').on(t.businessId, t.folderId),
    index('idx_docs_biz_status').on(t.businessId, t.status),
  ],
);

export const documentVersions = pgTable(
  'document_versions',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    businessId: uuid('business_id')
      .notNull()
      .references(() => businesses.id, { onDelete: 'restrict' }),
    documentId: uuid('document_id')
      .notNull()
      .references(() => documents.id, { onDelete: 'cascade' }),
    versionNumber: integer('version_number').notNull(),
    fileName: text('file_name'),
    fileReference: text('file_reference'),
    mimeType: text('mime_type'),
    fileSizeBytes: integer('file_size_bytes'),
    contentHtml: text('content_html').notNull(),
    changeSummary: text('change_summary'),
    createdBy: uuid('created_by').references(() => users.id, { onDelete: 'set null' }),
    createdAt: timestamp('created_at', { withTimezone: true }).defaultNow().notNull(),
  },
  (t) => [uniqueIndex('uq_doc_ver_doc_num').on(t.documentId, t.versionNumber)],
);
