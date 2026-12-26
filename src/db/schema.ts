import { relations } from 'drizzle-orm';
import {
  boolean,
  date,
  index,
  integer,
  jsonb,
  numeric,
  pgTable,
  text,
  timestamp,
  uniqueIndex,
  uuid,
} from 'drizzle-orm/pg-core';

// =============================================================================
// MUTAMARK ERP — PHASE 1: SYSTEM FOUNDATION SCHEMA (PostgreSQL)
// Multi-business, multi-branch, multi-warehouse, RBAC, Tanzania defaults (TZS,
// Africa/Dar_es_Salaam, 18% VAT, FIFO), fiscal periods, document sequences,
// and immutable audit logs.
// =============================================================================

export const users = pgTable(
  'users',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    uid: text('uid').notNull().unique(), // Firebase Auth UID
    email: text('email').notNull().unique(),
    fullName: text('full_name').notNull(),
    phone: text('phone'),
    jobTitle: text('job_title'),
    avatarUrl: text('avatar_url'),
    isSuperAdmin: boolean('is_super_admin').notNull().default(false),
    status: text('status').notNull().default('ACTIVE'), // ACTIVE | INVITED | SUSPENDED | LOCKED
    preferredLanguage: text('preferred_language').notNull().default('en'),
    mfaEnforced: boolean('mfa_enforced').notNull().default(false),
    lastLoginAt: timestamp('last_login_at', { withTimezone: true }),
    createdAt: timestamp('created_at', { withTimezone: true }).defaultNow().notNull(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).defaultNow().notNull(),
  },
  (table) => [index('idx_users_status').on(table.status)],
);

export const userCredentials = pgTable('user_credentials', {
  userId: uuid('user_id')
    .primaryKey()
    .references(() => users.id, { onDelete: 'cascade' }),
  passwordHash: text('password_hash').notNull(),
  updatedAt: timestamp('updated_at', { withTimezone: true }).defaultNow().notNull(),
});

export const businesses = pgTable(
  'businesses',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    code: text('code').notNull().unique(),
    legalName: text('legal_name').notNull(),
    tradingName: text('trading_name').notNull(),
    tinNumber: text('tin_number'), // Tanzania Revenue Authority TIN
    vrnNumber: text('vrn_number'), // VAT Registration Number
    registrationNumber: text('registration_number'), // BRELA registration
    industry: text('industry'),
    email: text('email'),
    phone: text('phone'),
    website: text('website'),
    physicalAddress: text('physical_address'),
    city: text('city').default('Dar es Salaam'),
    country: text('country').notNull().default('Tanzania'),
    baseCurrency: text('base_currency').notNull().default('TZS'),
    timezone: text('timezone').notNull().default('Africa/Dar_es_Salaam'),
    inventoryValuationMethod: text('inventory_valuation_method').notNull().default('FIFO'), // FIFO | WEIGHTED_AVERAGE
    defaultTaxRate: numeric('default_tax_rate', { precision: 7, scale: 4 }).notNull().default('18.0000'),
    taxInclusiveDefault: boolean('tax_inclusive_default').notNull().default(false),
    fiscalYearStartMonth: integer('fiscal_year_start_month').notNull().default(1), // 1..12
    decimalPrecision: integer('decimal_precision').notNull().default(2),
    logoUrl: text('logo_url'),
    isActive: boolean('is_active').notNull().default(true),
    createdBy: uuid('created_by').references(() => users.id, { onDelete: 'set null' }),
    createdAt: timestamp('created_at', { withTimezone: true }).defaultNow().notNull(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).defaultNow().notNull(),
    deletedAt: timestamp('deleted_at', { withTimezone: true }),
  },
  (table) => [index('idx_businesses_active').on(table.isActive)],
);

export const businessSettings = pgTable('business_settings', {
  businessId: uuid('business_id')
    .primaryKey()
    .references(() => businesses.id, { onDelete: 'cascade' }),
  dateFormat: text('date_format').notNull().default('DD/MM/YYYY'),
  language: text('language').notNull().default('en'),
  sessionTimeoutMinutes: integer('session_timeout_minutes').notNull().default(60),
  allowNegativeStock: boolean('allow_negative_stock').notNull().default(false),
  requireApprovalForAdjustments: boolean('require_approval_for_adjustments').notNull().default(true),
  requireThreeWayMatching: boolean('require_three_way_matching').notNull().default(true),
  enforceMakerChecker: boolean('enforce_maker_checker').notNull().default(true),
  enableInvoiceQrCodes: boolean('enable_invoice_qr_codes').notNull().default(true),
  barcodeFormat: text('barcode_format').notNull().default('CODE128'),
  backupSchedule: text('backup_schedule').notNull().default('DAILY'),
  invoiceTermsText: text('invoice_terms_text').default(
    'Payment due within 30 days. Quote invoice reference on bank/mobile money transfers.',
  ),
  receiptFooterText: text('receipt_footer_text').default('Thank you for doing business with Mutamark Enterprises.'),
  updatedBy: uuid('updated_by').references(() => users.id, { onDelete: 'set null' }),
  updatedAt: timestamp('updated_at', { withTimezone: true }).defaultNow().notNull(),
});

export const branches = pgTable(
  'branches',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    businessId: uuid('business_id')
      .notNull()
      .references(() => businesses.id, { onDelete: 'restrict' }),
    code: text('code').notNull(),
    name: text('name').notNull(),
    branchType: text('branch_type').notNull().default('BRANCH'), // HEAD_OFFICE | BRANCH | RETAIL | DEPOT
    email: text('email'),
    phone: text('phone'),
    address: text('address'),
    city: text('city').default('Dar es Salaam'),
    region: text('region').default('Dar es Salaam'),
    managerUserId: uuid('manager_user_id').references(() => users.id, { onDelete: 'set null' }),
    isHeadOffice: boolean('is_head_office').notNull().default(false),
    isActive: boolean('is_active').notNull().default(true),
    createdBy: uuid('created_by').references(() => users.id, { onDelete: 'set null' }),
    createdAt: timestamp('created_at', { withTimezone: true }).defaultNow().notNull(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).defaultNow().notNull(),
    deletedAt: timestamp('deleted_at', { withTimezone: true }),
  },
  (table) => [
    uniqueIndex('uq_branches_business_code').on(table.businessId, table.code),
    index('idx_branches_business').on(table.businessId),
  ],
);

export const warehouses = pgTable(
  'warehouses',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    businessId: uuid('business_id')
      .notNull()
      .references(() => businesses.id, { onDelete: 'restrict' }),
    branchId: uuid('branch_id')
      .notNull()
      .references(() => branches.id, { onDelete: 'restrict' }),
    code: text('code').notNull(),
    name: text('name').notNull(),
    warehouseType: text('warehouse_type').notNull().default('MAIN'), // MAIN | RETAIL_STORE | COLD_STORAGE | TRANSIT | DAMAGED
    address: text('address'),
    keeperUserId: uuid('keeper_user_id').references(() => users.id, { onDelete: 'set null' }),
    allowPosDeduction: boolean('allow_pos_deduction').notNull().default(true),
    isActive: boolean('is_active').notNull().default(true),
    createdBy: uuid('created_by').references(() => users.id, { onDelete: 'set null' }),
    createdAt: timestamp('created_at', { withTimezone: true }).defaultNow().notNull(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).defaultNow().notNull(),
    deletedAt: timestamp('deleted_at', { withTimezone: true }),
  },
  (table) => [
    uniqueIndex('uq_warehouses_business_code').on(table.businessId, table.code),
    index('idx_warehouses_branch').on(table.branchId),
  ],
);

export const departments = pgTable(
  'departments',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    businessId: uuid('business_id')
      .notNull()
      .references(() => businesses.id, { onDelete: 'restrict' }),
    branchId: uuid('branch_id').references(() => branches.id, { onDelete: 'set null' }),
    code: text('code').notNull(),
    name: text('name').notNull(),
    description: text('description'),
    headUserId: uuid('head_user_id').references(() => users.id, { onDelete: 'set null' }),
    isActive: boolean('is_active').notNull().default(true),
    createdBy: uuid('created_by').references(() => users.id, { onDelete: 'set null' }),
    createdAt: timestamp('created_at', { withTimezone: true }).defaultNow().notNull(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).defaultNow().notNull(),
    deletedAt: timestamp('deleted_at', { withTimezone: true }),
  },
  (table) => [
    uniqueIndex('uq_departments_business_code').on(table.businessId, table.code),
    index('idx_departments_business').on(table.businessId),
  ],
);

// SRS Section 5: 15 granular permission actions across all ERP modules
export const permissions = pgTable(
  'permissions',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    code: text('code').notNull().unique(), // e.g. foundation.businesses.view
    module: text('module').notNull(),
    resource: text('resource').notNull(),
    action: text('action').notNull(), // VIEW | CREATE | EDIT | DELETE | APPROVE | REJECT | PRINT | EXPORT | IMPORT | DOWNLOAD | SIGN | PAY | CANCEL | REVERSE | MANAGE_SETTINGS
    description: text('description').notNull(),
  },
  (table) => [index('idx_permissions_module').on(table.module)],
);

export const roles = pgTable(
  'roles',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    businessId: uuid('business_id').references(() => businesses.id, { onDelete: 'cascade' }), // NULL = system template role
    code: text('code').notNull(),
    name: text('name').notNull(),
    description: text('description'),
    isSystemRole: boolean('is_system_role').notNull().default(false),
    isActive: boolean('is_active').notNull().default(true),
    createdBy: uuid('created_by').references(() => users.id, { onDelete: 'set null' }),
    createdAt: timestamp('created_at', { withTimezone: true }).defaultNow().notNull(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).defaultNow().notNull(),
  },
  (table) => [index('idx_roles_business').on(table.businessId)],
);

export const rolePermissions = pgTable(
  'role_permissions',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    roleId: uuid('role_id')
      .notNull()
      .references(() => roles.id, { onDelete: 'cascade' }),
    permissionId: uuid('permission_id')
      .notNull()
      .references(() => permissions.id, { onDelete: 'cascade' }),
    createdAt: timestamp('created_at', { withTimezone: true }).defaultNow().notNull(),
  },
  (table) => [uniqueIndex('uq_role_permission').on(table.roleId, table.permissionId)],
);

export const userBusinessRoles = pgTable(
  'user_business_roles',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    userId: uuid('user_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    businessId: uuid('business_id')
      .notNull()
      .references(() => businesses.id, { onDelete: 'cascade' }),
    roleId: uuid('role_id')
      .notNull()
      .references(() => roles.id, { onDelete: 'restrict' }),
    branchId: uuid('branch_id').references(() => branches.id, { onDelete: 'set null' }),
    warehouseId: uuid('warehouse_id').references(() => warehouses.id, { onDelete: 'set null' }),
    departmentId: uuid('department_id').references(() => departments.id, { onDelete: 'set null' }),
    isPrimary: boolean('is_primary').notNull().default(false),
    isActive: boolean('is_active').notNull().default(true),
    assignedBy: uuid('assigned_by').references(() => users.id, { onDelete: 'set null' }),
    createdAt: timestamp('created_at', { withTimezone: true }).defaultNow().notNull(),
  },
  (table) => [
    index('idx_ubr_user_business').on(table.userId, table.businessId),
    index('idx_ubr_business').on(table.businessId),
  ],
);

// Configurable & version-controlled tax rules (SRS Section 13: Tanzania 18% VAT default)
export const taxCodes = pgTable(
  'tax_codes',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    businessId: uuid('business_id')
      .notNull()
      .references(() => businesses.id, { onDelete: 'restrict' }),
    code: text('code').notNull(), // VAT18, ZERO, EXEMPT, WHT5, SDL35
    name: text('name').notNull(),
    taxType: text('tax_type').notNull().default('VAT'), // VAT | WITHHOLDING | EXCISE | SERVICE_LEVY | STATUTORY
    rate: numeric('rate', { precision: 7, scale: 4 }).notNull(),
    isInclusive: boolean('is_inclusive').notNull().default(false),
    effectiveFrom: date('effective_from').notNull(),
    effectiveTo: date('effective_to'),
    version: integer('version').notNull().default(1),
    isDefault: boolean('is_default').notNull().default(false),
    isActive: boolean('is_active').notNull().default(true),
    description: text('description'),
    createdBy: uuid('created_by').references(() => users.id, { onDelete: 'set null' }),
    createdAt: timestamp('created_at', { withTimezone: true }).defaultNow().notNull(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).defaultNow().notNull(),
  },
  (table) => [
    uniqueIndex('uq_tax_codes_business_code_ver').on(table.businessId, table.code, table.version),
    index('idx_tax_codes_business').on(table.businessId),
  ],
);

export const fiscalYears = pgTable(
  'fiscal_years',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    businessId: uuid('business_id')
      .notNull()
      .references(() => businesses.id, { onDelete: 'restrict' }),
    name: text('name').notNull(), // e.g. FY 2026
    startDate: date('start_date').notNull(),
    endDate: date('end_date').notNull(),
    status: text('status').notNull().default('OPEN'), // OPEN | CLOSED | LOCKED
    isCurrent: boolean('is_current').notNull().default(false),
    closedAt: timestamp('closed_at', { withTimezone: true }),
    closedBy: uuid('closed_by').references(() => users.id, { onDelete: 'set null' }),
    createdBy: uuid('created_by').references(() => users.id, { onDelete: 'set null' }),
    createdAt: timestamp('created_at', { withTimezone: true }).defaultNow().notNull(),
  },
  (table) => [
    uniqueIndex('uq_fiscal_years_business_name').on(table.businessId, table.name),
    index('idx_fiscal_years_business').on(table.businessId),
  ],
);

export const accountingPeriods = pgTable(
  'accounting_periods',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    businessId: uuid('business_id')
      .notNull()
      .references(() => businesses.id, { onDelete: 'restrict' }),
    fiscalYearId: uuid('fiscal_year_id')
      .notNull()
      .references(() => fiscalYears.id, { onDelete: 'cascade' }),
    periodNumber: integer('period_number').notNull(), // 1..12
    name: text('name').notNull(),
    startDate: date('start_date').notNull(),
    endDate: date('end_date').notNull(),
    status: text('status').notNull().default('OPEN'), // OPEN | CLOSED | LOCKED
    closedAt: timestamp('closed_at', { withTimezone: true }),
    closedBy: uuid('closed_by').references(() => users.id, { onDelete: 'set null' }),
    createdAt: timestamp('created_at', { withTimezone: true }).defaultNow().notNull(),
  },
  (table) => [
    uniqueIndex('uq_period_fy_number').on(table.fiscalYearId, table.periodNumber),
    index('idx_periods_business').on(table.businessId),
  ],
);

export const documentSequences = pgTable(
  'document_sequences',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    businessId: uuid('business_id')
      .notNull()
      .references(() => businesses.id, { onDelete: 'restrict' }),
    documentType: text('document_type').notNull(),
    label: text('label').notNull(),
    prefix: text('prefix').notNull(),
    suffix: text('suffix').notNull().default(''),
    padding: integer('padding').notNull().default(6),
    nextNumber: integer('next_number').notNull().default(1),
    includeYear: boolean('include_year').notNull().default(true),
    resetFrequency: text('reset_frequency').notNull().default('YEARLY'), // NEVER | YEARLY | MONTHLY
    updatedAt: timestamp('updated_at', { withTimezone: true }).defaultNow().notNull(),
  },
  (table) => [
    uniqueIndex('uq_doc_seq_business_type').on(table.businessId, table.documentType),
    index('idx_doc_seq_business').on(table.businessId),
  ],
);

// Immutable append-only audit trail (SRS Sections 5 & 24)
export const auditLogs = pgTable(
  'audit_logs',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    businessId: uuid('business_id').references(() => businesses.id, { onDelete: 'restrict' }),
    branchId: uuid('branch_id').references(() => branches.id, { onDelete: 'set null' }),
    userId: uuid('user_id').references(() => users.id, { onDelete: 'set null' }),
    userEmail: text('user_email'),
    module: text('module').notNull(),
    entityType: text('entity_type').notNull(),
    entityId: text('entity_id'),
    action: text('action').notNull(), // CREATE | UPDATE | DELETE | ASSIGN_ROLE | REVOKE_ROLE | PERIOD_CLOSE | SETTINGS_CHANGE | ACCESS_DENIED | LOGIN
    summary: text('summary').notNull(),
    beforeData: jsonb('before_data'),
    afterData: jsonb('after_data'),
    ipAddress: text('ip_address'),
    userAgent: text('user_agent'),
    createdAt: timestamp('created_at', { withTimezone: true }).defaultNow().notNull(),
  },
  (table) => [
    index('idx_audit_business_created').on(table.businessId, table.createdAt),
    index('idx_audit_module').on(table.module),
  ],
);

export const loginHistory = pgTable(
  'login_history',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    userId: uuid('user_id').references(() => users.id, { onDelete: 'set null' }),
    email: text('email'),
    eventType: text('event_type').notNull(), // LOGIN_SUCCESS | LOGIN_DENIED | LOGOUT
    ipAddress: text('ip_address'),
    userAgent: text('user_agent'),
    createdAt: timestamp('created_at', { withTimezone: true }).defaultNow().notNull(),
  },
  (table) => [index('idx_login_history_created').on(table.createdAt)],
);

// Relations
export const businessesRelations = relations(businesses, ({ one, many }) => ({
  settings: one(businessSettings, {
    fields: [businesses.id],
    references: [businessSettings.businessId],
  }),
  branches: many(branches),
  warehouses: many(warehouses),
  departments: many(departments),
  taxCodes: many(taxCodes),
  fiscalYears: many(fiscalYears),
  documentSequences: many(documentSequences),
}));

export const branchesRelations = relations(branches, ({ one, many }) => ({
  business: one(businesses, { fields: [branches.businessId], references: [businesses.id] }),
  warehouses: many(warehouses),
  departments: many(departments),
}));

export const fiscalYearsRelations = relations(fiscalYears, ({ one, many }) => ({
  business: one(businesses, { fields: [fiscalYears.businessId], references: [businesses.id] }),
  periods: many(accountingPeriods),
}));

export * from './schema-phase2.ts';
export * from './schema-phase3.ts';
export * from './schema-phase4.ts';
export * from './schema-phase5.ts';
export * from './schema-phase6.ts';
export * from './schema-phase7.ts';
export * from './schema-phase8.ts';
export * from './schema-phase9.ts';
export * from './schema-phase10.ts';

