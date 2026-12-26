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
import { branches, businesses, departments, users } from './schema.ts';
import { chartOfAccounts, journalEntries } from './schema-phase2.ts';

// =============================================================================
// MUTAMARK ERP — PHASE 6 SCHEMA:
// HRM, Departments & Positions, Contracts, Attendance, Leave Management,
// Loans & Advances, Performance Reviews, Employee History, and Configurable
// Tanzania Statutory Payroll (PAYE, NSSF, SDL, WCF) with GL Integration.
// All monetary values use NUMERIC(19, 4).
// =============================================================================

// -----------------------------------------------------------------------------
// 1. JOB POSITIONS
// -----------------------------------------------------------------------------
export const jobPositions = pgTable(
  'job_positions',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    businessId: uuid('business_id')
      .notNull()
      .references(() => businesses.id, { onDelete: 'restrict' }),
    departmentId: uuid('department_id').references(() => departments.id, { onDelete: 'set null' }),
    code: text('code').notNull(),
    title: text('title').notNull(),
    description: text('description'),
    minSalary: numeric('min_salary', { precision: 19, scale: 4 }).notNull().default('0.0000'),
    maxSalary: numeric('max_salary', { precision: 19, scale: 4 }).notNull().default('0.0000'),
    isActive: boolean('is_active').notNull().default(true),
    createdAt: timestamp('created_at', { withTimezone: true }).defaultNow().notNull(),
  },
  (t) => [
    uniqueIndex('uq_job_pos_biz_code').on(t.businessId, t.code),
    index('idx_job_pos_biz').on(t.businessId),
  ],
);

// -----------------------------------------------------------------------------
// 2. EMPLOYEES
// -----------------------------------------------------------------------------
export const employees = pgTable(
  'employees',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    businessId: uuid('business_id')
      .notNull()
      .references(() => businesses.id, { onDelete: 'restrict' }),
    branchId: uuid('branch_id').references(() => branches.id, { onDelete: 'set null' }),
    departmentId: uuid('department_id').references(() => departments.id, { onDelete: 'set null' }),
    positionId: uuid('position_id').references(() => jobPositions.id, { onDelete: 'set null' }),
    userId: uuid('user_id').references(() => users.id, { onDelete: 'set null' }),
    employeeCode: text('employee_code').notNull(),
    firstName: text('first_name').notNull(),
    lastName: text('last_name').notNull(),
    fullName: text('full_name').notNull(),
    email: text('email'),
    phone: text('phone'),
    nationalId: text('national_id'), // NIDA
    tinNumber: text('tin_number'),
    socialSecurityNumber: text('social_security_number'), // NSSF / PSSSF
    employmentType: text('employment_type').notNull().default('PERMANENT'), // PERMANENT | CONTRACT | CASUAL | PROBATION | INTERN
    hireDate: date('hire_date').notNull(),
    contractEndDate: date('contract_end_date'),
    baseSalary: numeric('base_salary', { precision: 19, scale: 4 }).notNull().default('0.0000'),
    payFrequency: text('pay_frequency').notNull().default('MONTHLY'), // MONTHLY | WEEKLY | DAILY
    paymentMethod: text('payment_method').notNull().default('BANK_TRANSFER'), // BANK_TRANSFER | MOBILE_MONEY | CASH
    bankName: text('bank_name'),
    bankAccountNumber: text('bank_account_number'),
    mobileMoneyNumber: text('mobile_money_number'),
    emergencyContactName: text('emergency_contact_name'),
    emergencyContactPhone: text('emergency_contact_phone'),
    status: text('status').notNull().default('ACTIVE'), // ACTIVE | ON_LEAVE | SUSPENDED | TERMINATED
    notes: text('notes'),
    createdBy: uuid('created_by').references(() => users.id, { onDelete: 'set null' }),
    createdAt: timestamp('created_at', { withTimezone: true }).defaultNow().notNull(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).defaultNow().notNull(),
  },
  (t) => [
    uniqueIndex('uq_emp_biz_code').on(t.businessId, t.employeeCode),
    index('idx_emp_biz_status').on(t.businessId, t.status),
    index('idx_emp_dept').on(t.departmentId),
  ],
);

// -----------------------------------------------------------------------------
// 3. EMPLOYEE CONTRACTS
// -----------------------------------------------------------------------------
export const employeeContracts = pgTable(
  'employee_contracts',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    businessId: uuid('business_id')
      .notNull()
      .references(() => businesses.id, { onDelete: 'restrict' }),
    employeeId: uuid('employee_id')
      .notNull()
      .references(() => employees.id, { onDelete: 'cascade' }),
    contractNumber: text('contract_number').notNull(),
    contractType: text('contract_type').notNull().default('PERMANENT'),
    startDate: date('start_date').notNull(),
    endDate: date('end_date'),
    baseSalary: numeric('base_salary', { precision: 19, scale: 4 }).notNull(),
    terms: text('terms'),
    status: text('status').notNull().default('ACTIVE'), // ACTIVE | EXPIRED | TERMINATED
    createdBy: uuid('created_by').references(() => users.id, { onDelete: 'set null' }),
    createdAt: timestamp('created_at', { withTimezone: true }).defaultNow().notNull(),
  },
  (t) => [
    uniqueIndex('uq_emp_contract_biz_num').on(t.businessId, t.contractNumber),
    index('idx_emp_contract_emp').on(t.employeeId),
  ],
);

// -----------------------------------------------------------------------------
// 4. CONFIGURABLE TANZANIA PAYROLL & STATUTORY SETTINGS
// -----------------------------------------------------------------------------
export const payrollSettings = pgTable('payroll_settings', {
  businessId: uuid('business_id')
    .primaryKey()
    .references(() => businesses.id, { onDelete: 'restrict' }),
  payeBracketsJson: jsonb('paye_brackets_json')
    .$type<Array<{ upTo: number | null; rate: number; baseTax: number }>>()
    .notNull(),
  nssfEmployeeRate: numeric('nssf_employee_rate', { precision: 7, scale: 4 }).notNull().default('10.0000'),
  nssfEmployerRate: numeric('nssf_employer_rate', { precision: 7, scale: 4 }).notNull().default('10.0000'),
  sdlEmployerRate: numeric('sdl_employer_rate', { precision: 7, scale: 4 }).notNull().default('3.5000'),
  wcfEmployerRate: numeric('wcf_employer_rate', { precision: 7, scale: 4 }).notNull().default('0.5000'),
  deductNssfBeforePaye: boolean('deduct_nssf_before_paye').notNull().default(true),
  overtimeMultiplier: numeric('overtime_multiplier', { precision: 7, scale: 4 }).notNull().default('1.5000'),
  standardMonthlyHours: numeric('standard_monthly_hours', { precision: 7, scale: 2 }).notNull().default('195.00'),
  updatedBy: uuid('updated_by').references(() => users.id, { onDelete: 'set null' }),
  updatedAt: timestamp('updated_at', { withTimezone: true }).defaultNow().notNull(),
});

// -----------------------------------------------------------------------------
// 5. ALLOWANCES & DEDUCTIONS CATALOG + EMPLOYEE ASSIGNMENTS
// -----------------------------------------------------------------------------
export const salaryComponents = pgTable(
  'salary_components',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    businessId: uuid('business_id')
      .notNull()
      .references(() => businesses.id, { onDelete: 'restrict' }),
    code: text('code').notNull(),
    name: text('name').notNull(),
    componentType: text('component_type').notNull().default('ALLOWANCE'), // ALLOWANCE | DEDUCTION
    calculationType: text('calculation_type').notNull().default('FIXED'), // FIXED | PERCENT_OF_BASIC
    defaultValue: numeric('default_value', { precision: 19, scale: 4 }).notNull().default('0.0000'),
    isTaxable: boolean('is_taxable').notNull().default(true),
    isActive: boolean('is_active').notNull().default(true),
    description: text('description'),
    createdAt: timestamp('created_at', { withTimezone: true }).defaultNow().notNull(),
  },
  (t) => [uniqueIndex('uq_sal_comp_biz_code').on(t.businessId, t.code)],
);

export const employeeSalaryComponents = pgTable(
  'employee_salary_components',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    businessId: uuid('business_id')
      .notNull()
      .references(() => businesses.id, { onDelete: 'restrict' }),
    employeeId: uuid('employee_id')
      .notNull()
      .references(() => employees.id, { onDelete: 'cascade' }),
    componentId: uuid('component_id')
      .notNull()
      .references(() => salaryComponents.id, { onDelete: 'cascade' }),
    overrideValue: numeric('override_value', { precision: 19, scale: 4 }).notNull(),
    isActive: boolean('is_active').notNull().default(true),
    createdAt: timestamp('created_at', { withTimezone: true }).defaultNow().notNull(),
  },
  (t) => [uniqueIndex('uq_emp_sal_comp').on(t.employeeId, t.componentId)],
);

// -----------------------------------------------------------------------------
// 6. ATTENDANCE RECORDS
// -----------------------------------------------------------------------------
export const attendanceRecords = pgTable(
  'attendance_records',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    businessId: uuid('business_id')
      .notNull()
      .references(() => businesses.id, { onDelete: 'restrict' }),
    employeeId: uuid('employee_id')
      .notNull()
      .references(() => employees.id, { onDelete: 'cascade' }),
    attendanceDate: date('attendance_date').notNull(),
    status: text('status').notNull().default('PRESENT'), // PRESENT | ABSENT | LATE | HALF_DAY | LEAVE | HOLIDAY
    checkInTime: text('check_in_time'), // HH:MM
    checkOutTime: text('check_out_time'), // HH:MM
    hoursWorked: numeric('hours_worked', { precision: 7, scale: 2 }).notNull().default('8.00'),
    overtimeHours: numeric('overtime_hours', { precision: 7, scale: 2 }).notNull().default('0.00'),
    notes: text('notes'),
    recordedBy: uuid('recorded_by').references(() => users.id, { onDelete: 'set null' }),
    createdAt: timestamp('created_at', { withTimezone: true }).defaultNow().notNull(),
  },
  (t) => [
    uniqueIndex('uq_att_emp_date').on(t.employeeId, t.attendanceDate),
    index('idx_att_biz_date').on(t.businessId, t.attendanceDate),
  ],
);

// -----------------------------------------------------------------------------
// 7. LEAVE TYPES & LEAVE REQUESTS
// -----------------------------------------------------------------------------
export const leaveTypes = pgTable(
  'leave_types',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    businessId: uuid('business_id')
      .notNull()
      .references(() => businesses.id, { onDelete: 'restrict' }),
    code: text('code').notNull(),
    name: text('name').notNull(),
    annualDays: integer('annual_days').notNull().default(28),
    isPaid: boolean('is_paid').notNull().default(true),
    isActive: boolean('is_active').notNull().default(true),
    description: text('description'),
    createdAt: timestamp('created_at', { withTimezone: true }).defaultNow().notNull(),
  },
  (t) => [uniqueIndex('uq_leave_type_biz_code').on(t.businessId, t.code)],
);

export const leaveRequests = pgTable(
  'leave_requests',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    businessId: uuid('business_id')
      .notNull()
      .references(() => businesses.id, { onDelete: 'restrict' }),
    employeeId: uuid('employee_id')
      .notNull()
      .references(() => employees.id, { onDelete: 'cascade' }),
    leaveTypeId: uuid('leave_type_id')
      .notNull()
      .references(() => leaveTypes.id, { onDelete: 'restrict' }),
    requestNumber: text('request_number').notNull(),
    startDate: date('start_date').notNull(),
    endDate: date('end_date').notNull(),
    totalDays: numeric('total_days', { precision: 7, scale: 2 }).notNull(),
    reason: text('reason'),
    status: text('status').notNull().default('PENDING'), // PENDING | APPROVED | REJECTED | CANCELLED
    reviewNotes: text('review_notes'),
    requestedBy: uuid('requested_by').references(() => users.id, { onDelete: 'set null' }),
    reviewedBy: uuid('reviewed_by').references(() => users.id, { onDelete: 'set null' }),
    reviewedAt: timestamp('reviewed_at', { withTimezone: true }),
    createdAt: timestamp('created_at', { withTimezone: true }).defaultNow().notNull(),
  },
  (t) => [
    uniqueIndex('uq_leave_req_biz_num').on(t.businessId, t.requestNumber),
    index('idx_leave_req_biz_status').on(t.businessId, t.status),
  ],
);

// -----------------------------------------------------------------------------
// 8. STAFF LOANS & SALARY ADVANCES
// -----------------------------------------------------------------------------
export const employeeLoans = pgTable(
  'employee_loans',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    businessId: uuid('business_id')
      .notNull()
      .references(() => businesses.id, { onDelete: 'restrict' }),
    employeeId: uuid('employee_id')
      .notNull()
      .references(() => employees.id, { onDelete: 'restrict' }),
    loanNumber: text('loan_number').notNull(),
    loanType: text('loan_type').notNull().default('ADVANCE'), // LOAN | ADVANCE
    principalAmount: numeric('principal_amount', { precision: 19, scale: 4 }).notNull(),
    monthlyDeduction: numeric('monthly_deduction', { precision: 19, scale: 4 }).notNull(),
    balanceRemaining: numeric('balance_remaining', { precision: 19, scale: 4 }).notNull(),
    disbursedDate: date('disbursed_date'),
    paidFromAccountId: uuid('paid_from_account_id').references(() => chartOfAccounts.id, { onDelete: 'restrict' }),
    disbursementJournalId: uuid('disbursement_journal_id').references(() => journalEntries.id, { onDelete: 'restrict' }),
    reason: text('reason'),
    status: text('status').notNull().default('PENDING'), // PENDING | APPROVED | DISBURSED | REPAID | CANCELLED
    requestedBy: uuid('requested_by').references(() => users.id, { onDelete: 'set null' }),
    approvedBy: uuid('approved_by').references(() => users.id, { onDelete: 'set null' }),
    createdAt: timestamp('created_at', { withTimezone: true }).defaultNow().notNull(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).defaultNow().notNull(),
  },
  (t) => [
    uniqueIndex('uq_emp_loan_biz_num').on(t.businessId, t.loanNumber),
    index('idx_emp_loan_emp_status').on(t.employeeId, t.status),
  ],
);

// -----------------------------------------------------------------------------
// 9. PAYROLL RUNS & IMMUTABLE PAYSLIP LINES
// -----------------------------------------------------------------------------
export const payrollRuns = pgTable(
  'payroll_runs',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    businessId: uuid('business_id')
      .notNull()
      .references(() => businesses.id, { onDelete: 'restrict' }),
    branchId: uuid('branch_id').references(() => branches.id, { onDelete: 'set null' }),
    runNumber: text('run_number').notNull(),
    periodYear: integer('period_year').notNull(),
    periodMonth: integer('period_month').notNull(), // 1..12
    periodStart: date('period_start').notNull(),
    periodEnd: date('period_end').notNull(),
    payDate: date('pay_date').notNull(),
    employeeCount: integer('employee_count').notNull().default(0),
    totalBasic: numeric('total_basic', { precision: 19, scale: 4 }).notNull().default('0.0000'),
    totalAllowances: numeric('total_allowances', { precision: 19, scale: 4 }).notNull().default('0.0000'),
    totalOvertime: numeric('total_overtime', { precision: 19, scale: 4 }).notNull().default('0.0000'),
    totalCommissions: numeric('total_commissions', { precision: 19, scale: 4 }).notNull().default('0.0000'),
    totalGross: numeric('total_gross', { precision: 19, scale: 4 }).notNull().default('0.0000'),
    totalNssfEmployee: numeric('total_nssf_employee', { precision: 19, scale: 4 }).notNull().default('0.0000'),
    totalPaye: numeric('total_paye', { precision: 19, scale: 4 }).notNull().default('0.0000'),
    totalOtherDeductions: numeric('total_other_deductions', { precision: 19, scale: 4 }).notNull().default('0.0000'),
    totalLoanDeductions: numeric('total_loan_deductions', { precision: 19, scale: 4 }).notNull().default('0.0000'),
    totalNet: numeric('total_net', { precision: 19, scale: 4 }).notNull().default('0.0000'),
    totalNssfEmployer: numeric('total_nssf_employer', { precision: 19, scale: 4 }).notNull().default('0.0000'),
    totalSdlEmployer: numeric('total_sdl_employer', { precision: 19, scale: 4 }).notNull().default('0.0000'),
    totalWcfEmployer: numeric('total_wcf_employer', { precision: 19, scale: 4 }).notNull().default('0.0000'),
    totalEmployerCost: numeric('total_employer_cost', { precision: 19, scale: 4 }).notNull().default('0.0000'),
    status: text('status').notNull().default('DRAFT'), // DRAFT | APPROVED | PAID | CANCELLED
    notes: text('notes'),
    accrualJournalEntryId: uuid('accrual_journal_entry_id').references(() => journalEntries.id, { onDelete: 'restrict' }),
    paymentJournalEntryId: uuid('payment_journal_entry_id').references(() => journalEntries.id, { onDelete: 'restrict' }),
    preparedBy: uuid('prepared_by').references(() => users.id, { onDelete: 'set null' }),
    approvedBy: uuid('approved_by').references(() => users.id, { onDelete: 'set null' }),
    approvedAt: timestamp('approved_at', { withTimezone: true }),
    paidAt: timestamp('paid_at', { withTimezone: true }),
    createdAt: timestamp('created_at', { withTimezone: true }).defaultNow().notNull(),
  },
  (t) => [
    uniqueIndex('uq_payroll_run_biz_num').on(t.businessId, t.runNumber),
    index('idx_payroll_run_biz_period').on(t.businessId, t.periodYear, t.periodMonth),
  ],
);

export const payrollRunLines = pgTable(
  'payroll_run_lines',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    payrollRunId: uuid('payroll_run_id')
      .notNull()
      .references(() => payrollRuns.id, { onDelete: 'cascade' }),
    businessId: uuid('business_id')
      .notNull()
      .references(() => businesses.id, { onDelete: 'restrict' }),
    employeeId: uuid('employee_id')
      .notNull()
      .references(() => employees.id, { onDelete: 'restrict' }),
    payslipNumber: text('payslip_number').notNull(),
    employeeCode: text('employee_code').notNull(),
    employeeName: text('employee_name').notNull(),
    basicSalary: numeric('basic_salary', { precision: 19, scale: 4 }).notNull(),
    allowancesTotal: numeric('allowances_total', { precision: 19, scale: 4 }).notNull().default('0.0000'),
    overtimeHours: numeric('overtime_hours', { precision: 7, scale: 2 }).notNull().default('0.00'),
    overtimePay: numeric('overtime_pay', { precision: 19, scale: 4 }).notNull().default('0.0000'),
    commissionPay: numeric('commission_pay', { precision: 19, scale: 4 }).notNull().default('0.0000'),
    grossSalary: numeric('gross_salary', { precision: 19, scale: 4 }).notNull(),
    nssfEmployee: numeric('nssf_employee', { precision: 19, scale: 4 }).notNull().default('0.0000'),
    taxableIncome: numeric('taxable_income', { precision: 19, scale: 4 }).notNull().default('0.0000'),
    payeTax: numeric('paye_tax', { precision: 19, scale: 4 }).notNull().default('0.0000'),
    otherDeductions: numeric('other_deductions', { precision: 19, scale: 4 }).notNull().default('0.0000'),
    loanDeduction: numeric('loan_deduction', { precision: 19, scale: 4 }).notNull().default('0.0000'),
    netSalary: numeric('net_salary', { precision: 19, scale: 4 }).notNull(),
    nssfEmployer: numeric('nssf_employer', { precision: 19, scale: 4 }).notNull().default('0.0000'),
    sdlEmployer: numeric('sdl_employer', { precision: 19, scale: 4 }).notNull().default('0.0000'),
    wcfEmployer: numeric('wcf_employer', { precision: 19, scale: 4 }).notNull().default('0.0000'),
    breakdownJson: jsonb('breakdown_json').$type<{
      allowances: Array<{ code: string; name: string; amount: string; taxable: boolean }>;
      deductions: Array<{ code: string; name: string; amount: string }>;
      loans: Array<{ loanId: string; loanNumber: string; amount: string }>;
    }>(),
    createdAt: timestamp('created_at', { withTimezone: true }).defaultNow().notNull(),
  },
  (t) => [
    uniqueIndex('uq_pr_line_run_emp').on(t.payrollRunId, t.employeeId),
    uniqueIndex('uq_pr_line_payslip').on(t.businessId, t.payslipNumber),
  ],
);

// -----------------------------------------------------------------------------
// 10. PERFORMANCE REVIEWS & EMPLOYEE HISTORY TIMELINE
// -----------------------------------------------------------------------------
export const performanceReviews = pgTable(
  'performance_reviews',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    businessId: uuid('business_id')
      .notNull()
      .references(() => businesses.id, { onDelete: 'restrict' }),
    employeeId: uuid('employee_id')
      .notNull()
      .references(() => employees.id, { onDelete: 'cascade' }),
    reviewPeriod: text('review_period').notNull(), // e.g. Q4 2026 / FY 2026
    reviewDate: date('review_date').notNull(),
    rating: integer('rating').notNull().default(3), // 1..5
    strengths: text('strengths'),
    improvements: text('improvements'),
    goals: text('goals'),
    status: text('status').notNull().default('COMPLETED'), // DRAFT | COMPLETED
    reviewerUserId: uuid('reviewer_user_id').references(() => users.id, { onDelete: 'set null' }),
    createdAt: timestamp('created_at', { withTimezone: true }).defaultNow().notNull(),
  },
  (t) => [index('idx_perf_rev_biz_emp').on(t.businessId, t.employeeId)],
);

export const employeeHistoryEvents = pgTable(
  'employee_history_events',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    businessId: uuid('business_id')
      .notNull()
      .references(() => businesses.id, { onDelete: 'restrict' }),
    employeeId: uuid('employee_id')
      .notNull()
      .references(() => employees.id, { onDelete: 'cascade' }),
    eventType: text('event_type').notNull(), // HIRED | CONTRACT | PROMOTION | SALARY_CHANGE | STATUS_CHANGE | LOAN | PAYROLL
    eventDate: date('event_date').notNull(),
    summary: text('summary').notNull(),
    metadata: jsonb('metadata'),
    createdBy: uuid('created_by').references(() => users.id, { onDelete: 'set null' }),
    createdAt: timestamp('created_at', { withTimezone: true }).defaultNow().notNull(),
  },
  (t) => [index('idx_emp_hist_emp').on(t.employeeId)],
);

// -----------------------------------------------------------------------------
// 11. HR DOCUMENT TEMPLATES & GENERATED EMPLOYEE DOCUMENTS
// -----------------------------------------------------------------------------
export const hrDocumentTemplates = pgTable(
  'hr_document_templates',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    businessId: uuid('business_id')
      .notNull()
      .references(() => businesses.id, { onDelete: 'restrict' }),
    code: text('code').notNull(),
    name: text('name').notNull(),
    category: text('category').notNull().default('GENERAL'), // OFFER | CONTRACT | ONBOARDING | POLICY | DISCIPLINARY | COMPENSATION | EXIT | CERTIFICATE | GENERAL
    subject: text('subject').notNull(),
    bodyHtml: text('body_html').notNull(),
    description: text('description'),
    version: integer('version').notNull().default(1),
    isActive: boolean('is_active').notNull().default(true),
    createdBy: uuid('created_by').references(() => users.id, { onDelete: 'set null' }),
    updatedBy: uuid('updated_by').references(() => users.id, { onDelete: 'set null' }),
    createdAt: timestamp('created_at', { withTimezone: true }).defaultNow().notNull(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).defaultNow().notNull(),
  },
  (t) => [
    uniqueIndex('uq_hr_doc_tpl_biz_code').on(t.businessId, t.code),
    index('idx_hr_doc_tpl_biz_cat').on(t.businessId, t.category),
  ],
);

export const employeeDocuments = pgTable(
  'employee_documents',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    businessId: uuid('business_id')
      .notNull()
      .references(() => businesses.id, { onDelete: 'restrict' }),
    employeeId: uuid('employee_id')
      .notNull()
      .references(() => employees.id, { onDelete: 'cascade' }),
    templateId: uuid('template_id').references(() => hrDocumentTemplates.id, { onDelete: 'set null' }),
    documentNumber: text('document_number').notNull(),
    category: text('category').notNull().default('GENERAL'),
    title: text('title').notNull(),
    contentHtml: text('content_html').notNull(),
    fileReference: text('file_reference'),
    status: text('status').notNull().default('DRAFT'), // DRAFT | ISSUED | SIGNED | ARCHIVED
    issueDate: date('issue_date').notNull(),
    expiryDate: date('expiry_date'),
    signedAt: timestamp('signed_at', { withTimezone: true }),
    notes: text('notes'),
    createdBy: uuid('created_by').references(() => users.id, { onDelete: 'set null' }),
    createdAt: timestamp('created_at', { withTimezone: true }).defaultNow().notNull(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).defaultNow().notNull(),
  },
  (t) => [
    uniqueIndex('uq_emp_doc_biz_num').on(t.businessId, t.documentNumber),
    index('idx_emp_doc_emp').on(t.employeeId),
    index('idx_emp_doc_biz_status').on(t.businessId, t.status),
  ],
);

