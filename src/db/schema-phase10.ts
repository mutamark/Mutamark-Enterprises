import {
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
import { branches, businesses, users } from './schema.ts';

// =============================================================================
// MUTAMARK ERP — PHASE 10 SCHEMA (4 TABLES):
// Advanced Executive BI Saved Views, Automated Security & Ledger Integrity Audit
// Runs, Backup & Restore Checksum Verifications, and PostgreSQL Performance
// Benchmarks.
// =============================================================================

export const biSavedViews = pgTable(
  'bi_saved_views',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    businessId: uuid('business_id')
      .notNull()
      .references(() => businesses.id, { onDelete: 'cascade' }),
    name: text('name').notNull(),
    reportType: text('report_type').notNull().default('EXECUTIVE_SUMMARY'), // EXECUTIVE_SUMMARY | BRANCH_COMPARISON | INVENTORY_RISK | AR_AP_EXPOSURE
    dateRangeDays: integer('date_range_days').notNull().default(90),
    branchId: uuid('branch_id').references(() => branches.id, { onDelete: 'set null' }),
    filtersJson: jsonb('filters_json').$type<Record<string, unknown>>().notNull().default({}),
    createdBy: uuid('created_by').references(() => users.id, { onDelete: 'set null' }),
    createdAt: timestamp('created_at', { withTimezone: true }).defaultNow().notNull(),
  },
  (t) => [index('idx_bi_views_biz').on(t.businessId, t.createdAt)],
);

export const securityAuditRuns = pgTable(
  'security_audit_runs',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    businessId: uuid('business_id')
      .notNull()
      .references(() => businesses.id, { onDelete: 'cascade' }),
    auditNumber: text('audit_number').notNull(), // SEC-YYYY-XXXX
    overallStatus: text('overall_status').notNull().default('PASS'), // PASS | ATTENTION | FAIL
    checksTotal: integer('checks_total').notNull(),
    checksPassed: integer('checks_passed').notNull(),
    checksWarn: integer('checks_warn').notNull(),
    checksFail: integer('checks_fail').notNull(),
    findingsJson: jsonb('findings_json')
      .$type<
        Array<{
          key: string;
          category: string;
          title: string;
          status: 'PASS' | 'WARN' | 'FAIL';
          detail: string;
          remediation: string;
        }>
      >()
      .notNull(),
    durationMs: integer('duration_ms').notNull().default(0),
    runBy: uuid('run_by').references(() => users.id, { onDelete: 'set null' }),
    runByEmail: text('run_by_email'),
    createdAt: timestamp('created_at', { withTimezone: true }).defaultNow().notNull(),
  },
  (t) => [
    uniqueIndex('uq_sec_audit_biz_num').on(t.businessId, t.auditNumber),
    index('idx_sec_audit_biz_created').on(t.businessId, t.createdAt),
  ],
);

export const backupVerifications = pgTable(
  'backup_verifications',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    businessId: uuid('business_id')
      .notNull()
      .references(() => businesses.id, { onDelete: 'cascade' }),
    backupCode: text('backup_code').notNull(), // BKP-YYYY-XXXX
    scope: text('scope').notNull().default('BUSINESS_FULL'), // BUSINESS_FULL | ACCOUNTING_ONLY | INVENTORY_MASTER
    tableCount: integer('table_count').notNull(),
    recordCount: integer('record_count').notNull(),
    payloadBytes: integer('payload_bytes').notNull(),
    checksumSha256: text('checksum_sha256').notNull(),
    status: text('status').notNull().default('VERIFIED'), // VERIFIED | RESTORE_TEST_PASSED | FAILED
    verifiedBy: uuid('verified_by').references(() => users.id, { onDelete: 'set null' }),
    verifiedByEmail: text('verified_by_email'),
    verifiedAt: timestamp('verified_at', { withTimezone: true }).defaultNow().notNull(),
    notes: text('notes'),
    createdAt: timestamp('created_at', { withTimezone: true }).defaultNow().notNull(),
  },
  (t) => [
    uniqueIndex('uq_backup_verif_biz_code').on(t.businessId, t.backupCode),
    index('idx_backup_verif_biz_created').on(t.businessId, t.createdAt),
  ],
);

export const performanceBenchmarks = pgTable(
  'performance_benchmarks',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    businessId: uuid('business_id')
      .notNull()
      .references(() => businesses.id, { onDelete: 'cascade' }),
    dbLatencyMs: integer('db_latency_ms').notNull(),
    activeConnections: integer('active_connections').notNull(),
    publicTableCount: integer('public_table_count').notNull(),
    totalRowsEstimate: integer('total_rows_estimate').notNull(),
    indexHitRatio: numeric('index_hit_ratio', { precision: 7, scale: 2 }).notNull().default('100.00'),
    metricsJson: jsonb('metrics_json')
      .$type<{
        topTables: Array<{ tableName: string; rowEstimate: number; seqScan: number; idxScan: number }>;
        databaseSizeMb: string;
      }>()
      .notNull(),
    measuredBy: uuid('measured_by').references(() => users.id, { onDelete: 'set null' }),
    createdAt: timestamp('created_at', { withTimezone: true }).defaultNow().notNull(),
  },
  (t) => [index('idx_perf_bench_biz_created').on(t.businessId, t.createdAt)],
);
