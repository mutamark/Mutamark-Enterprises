import { Router, type Response } from 'express';
import Decimal from 'decimal.js';
import { z } from 'zod';
import { and, asc, desc, eq, sql } from 'drizzle-orm';
import { db } from '../../db/index.ts';
import {
  attendanceRecords,
  businesses,
  departments,
  employeeContracts,
  employeeDocuments,
  employeeHistoryEvents,
  employeeLoans,
  employeeSalaryComponents,
  employees,
  hrDocumentTemplates,
  jobPositions,
  leaveRequests,
  leaveTypes,
  payrollRunLines,
  payrollRuns,
  payrollSettings,
  performanceReviews,
  salaryComponents,
} from '../../db/schema.ts';
import { authorizeBusinessPermission, requireAuth, type AuthRequest } from '../../middleware/auth.ts';
import { sanitizeRichTextServer } from '../../lib/rich-text.ts';
import { writeAuditLog } from '../audit.ts';
import { AccountingError } from '../services/accounting-engine.ts';
import {
  approvePayrollRun,
  createEmployee,
  decideLeaveRequest,
  disburseEmployeeLoan,
  ensurePhase6Defaults,
  generatePayrollRun,
  HrmError,
  payPayrollRun,
} from '../services/hrm-engine.ts';
import {
  buildEmployeeMergeVars,
  ensureHrDocumentTemplates,
  HR_DOCUMENT_CATEGORIES,
  HR_TEMPLATE_MERGE_FIELDS,
  renderHrTemplate,
} from '../services/hr-documents.ts';
import { nextDocumentNumber } from '../services/sequence.ts';
import { generateUpperSnakeCode } from '../../lib/sku-barcode.ts';

const router = Router();
router.use(requireAuth);

const optRichText = z
  .string()
  .max(20000)
  .optional()
  .nullable()
  .transform((v) => {
    if (!v) return null;
    const cleaned = sanitizeRichTextServer(v);
    return cleaned === '' ? null : cleaned;
  });

const dateSchema = z.string().regex(/^\d{4}-\d{2}-\d{2}$/, 'Use YYYY-MM-DD date format.');
const numLike = z.union([z.string(), z.number()]);

function paramStr(req: AuthRequest, key: string): string {
  const val = req.params[key];
  return Array.isArray(val) ? val[0] : val ?? '';
}

function queryStr(req: AuthRequest, key: string, fallback = ''): string {
  const val = req.query[key];
  return typeof val === 'string' ? val.trim() : fallback;
}

function handleError(res: Response, err: unknown) {
  if (err instanceof HrmError || err instanceof AccountingError) {
    res.status(err.status).json({ error: err.message });
    return;
  }
  if (err instanceof z.ZodError) {
    res.status(400).json({ error: err.issues[0]?.message ?? 'Invalid input.' });
    return;
  }
  const pgCode =
    (err as { code?: string; cause?: { code?: string } })?.code ??
    (err as { cause?: { code?: string } })?.cause?.code;
  if (pgCode === '23505') {
    res.status(409).json({ error: 'A record with this code, date or document number already exists.' });
    return;
  }
  if (pgCode === '22P02') {
    res.status(400).json({ error: 'Invalid identifier format.' });
    return;
  }
  console.error('[HRM/Payroll API]', err);
  res.status(500).json({ error: 'An unexpected error occurred while processing the HRM operation.' });
}

// =============================================================================
// 1. HRM SUMMARY KPIs
// =============================================================================
router.get('/businesses/:businessId/hrm/summary', async (req: AuthRequest, res: Response) => {
  try {
    const businessId = paramStr(req, 'businessId');
    const authz = await authorizeBusinessPermission(req, res, businessId, 'hrm.payroll.view');
    if (!authz.ok) return;

    await ensurePhase6Defaults(businessId);
    const today = new Date().toISOString().slice(0, 10);

    const sumRes = await db.execute(sql`
      SELECT
        (SELECT COUNT(*)::int FROM employees WHERE business_id = ${businessId} AND status = 'ACTIVE') AS active_employees,
        (SELECT COALESCE(SUM(base_salary), 0)::text FROM employees WHERE business_id = ${businessId} AND status = 'ACTIVE') AS monthly_base_payroll,
        (SELECT COUNT(*)::int FROM leave_requests WHERE business_id = ${businessId} AND status = 'PENDING') AS pending_leaves,
        (SELECT COUNT(*)::int FROM attendance_records WHERE business_id = ${businessId} AND attendance_date = ${today} AND status IN ('PRESENT','LATE')) AS present_today,
        (SELECT COALESCE(SUM(balance_remaining), 0)::text FROM employee_loans WHERE business_id = ${businessId} AND status = 'DISBURSED') AS outstanding_loans,
        (SELECT total_net::text FROM payroll_runs WHERE business_id = ${businessId} ORDER BY period_year DESC, period_month DESC, created_at DESC LIMIT 1) AS last_payroll_net
    `);
    const r = (sumRes.rows[0] ?? {}) as Record<string, unknown>;

    res.json({
      activeEmployees: Number(r['active_employees'] ?? 0),
      monthlyBasePayroll: String(r['monthly_base_payroll'] ?? '0.0000'),
      pendingLeaves: Number(r['pending_leaves'] ?? 0),
      presentToday: Number(r['present_today'] ?? 0),
      outstandingLoans: String(r['outstanding_loans'] ?? '0.0000'),
      lastPayrollNet: r['last_payroll_net'] ? String(r['last_payroll_net']) : '0.0000',
    });
  } catch (err) {
    handleError(res, err);
  }
});

// =============================================================================
// 2. POSITIONS, LEAVE TYPES, SALARY COMPONENTS & PAYROLL SETTINGS
// =============================================================================
router.get('/businesses/:businessId/hrm/positions', async (req: AuthRequest, res: Response) => {
  try {
    const businessId = paramStr(req, 'businessId');
    const authz = await authorizeBusinessPermission(req, res, businessId, 'hrm.payroll.view');
    if (!authz.ok) return;

    const rowsRes = await db.execute(sql`
      SELECT p.id, p.code, p.title, p.description, p.department_id, p.min_salary::text, p.max_salary::text, p.is_active, d.name AS department_name
      FROM job_positions p
      LEFT JOIN departments d ON d.id = p.department_id
      WHERE p.business_id = ${businessId}
      ORDER BY p.title ASC
    `);
    res.json({
      positions: rowsRes.rows.map((r) => ({
        id: String(r['id']),
        code: String(r['code']),
        title: String(r['title']),
        description: r['description'] ? String(r['description']) : null,
        departmentId: r['department_id'] ? String(r['department_id']) : null,
        departmentName: r['department_name'] ? String(r['department_name']) : null,
        minSalary: String(r['min_salary']),
        maxSalary: String(r['max_salary']),
        isActive: Boolean(r['is_active']),
      })),
    });
  } catch (err) {
    handleError(res, err);
  }
});

router.post('/businesses/:businessId/hrm/positions', async (req: AuthRequest, res: Response) => {
  try {
    const businessId = paramStr(req, 'businessId');
    const authz = await authorizeBusinessPermission(req, res, businessId, 'hrm.payroll.create');
    if (!authz.ok) return;

    const body = z
      .object({
        code: z
          .string()
          .trim()
          .max(30)
          .optional()
          .default('')
          .transform((v) => v.toUpperCase())
          .refine((v) => !v || (v.length >= 2 && /^[A-Z0-9_-]+$/.test(v)), {
            message: 'Position code must be 2–30 letters, numbers, _ or -.',
          }),
        title: z.string().trim().min(2).max(120),
        departmentId: z.string().uuid().optional().nullable(),
        minSalary: numLike.default(0),
        maxSalary: numLike.default(0),
        description: optRichText,
      })
      .parse(req.body);

    let resolvedCode = body.code;
    if (!resolvedCode) {
      const existing = await db
        .select({ code: jobPositions.code })
        .from(jobPositions)
        .where(eq(jobPositions.businessId, businessId));
      resolvedCode = generateUpperSnakeCode(
        body.title,
        existing.map((r) => r.code),
        30,
      );
    }

    const [created] = await db
      .insert(jobPositions)
      .values({
        businessId,
        code: resolvedCode,
        title: body.title,
        departmentId: body.departmentId ?? null,
        minSalary: new Decimal(body.minSalary || 0).toFixed(4),
        maxSalary: new Decimal(body.maxSalary || 0).toFixed(4),
        description: body.description ?? null,
      })
      .returning();

    res.status(201).json({ position: created });
  } catch (err) {
    handleError(res, err);
  }
});

router.get('/businesses/:businessId/hrm/settings', async (req: AuthRequest, res: Response) => {
  try {
    const businessId = paramStr(req, 'businessId');
    const authz = await authorizeBusinessPermission(req, res, businessId, 'hrm.payroll.view');
    if (!authz.ok) return;

    await ensurePhase6Defaults(businessId);
    const [settings] = await db.select().from(payrollSettings).where(eq(payrollSettings.businessId, businessId)).limit(1);
    const components = await db
      .select()
      .from(salaryComponents)
      .where(eq(salaryComponents.businessId, businessId))
      .orderBy(asc(salaryComponents.componentType), asc(salaryComponents.code));
    const types = await db
      .select()
      .from(leaveTypes)
      .where(eq(leaveTypes.businessId, businessId))
      .orderBy(asc(leaveTypes.code));

    res.json({ settings, salaryComponents: components, leaveTypes: types });
  } catch (err) {
    handleError(res, err);
  }
});

router.put('/businesses/:businessId/hrm/settings', async (req: AuthRequest, res: Response) => {
  try {
    const businessId = paramStr(req, 'businessId');
    const authz = await authorizeBusinessPermission(req, res, businessId, 'hrm.payroll.approve');
    if (!authz.ok) return;

    const body = z
      .object({
        payeBracketsJson: z
          .array(
            z.object({
              upTo: z.number().positive().nullable(),
              rate: z.number().min(0).max(100),
              baseTax: z.number().min(0),
            }),
          )
          .min(1),
        nssfEmployeeRate: numLike,
        nssfEmployerRate: numLike,
        sdlEmployerRate: numLike,
        wcfEmployerRate: numLike,
        deductNssfBeforePaye: z.boolean(),
        overtimeMultiplier: numLike,
        standardMonthlyHours: numLike,
      })
      .parse(req.body);

    const [updated] = await db
      .update(payrollSettings)
      .set({
        payeBracketsJson: body.payeBracketsJson,
        nssfEmployeeRate: new Decimal(body.nssfEmployeeRate).toFixed(4),
        nssfEmployerRate: new Decimal(body.nssfEmployerRate).toFixed(4),
        sdlEmployerRate: new Decimal(body.sdlEmployerRate).toFixed(4),
        wcfEmployerRate: new Decimal(body.wcfEmployerRate).toFixed(4),
        deductNssfBeforePaye: body.deductNssfBeforePaye,
        overtimeMultiplier: new Decimal(body.overtimeMultiplier).toFixed(4),
        standardMonthlyHours: new Decimal(body.standardMonthlyHours).toFixed(2),
        updatedBy: req.authUser!.id,
        updatedAt: new Date(),
      })
      .where(eq(payrollSettings.businessId, businessId))
      .returning();

    await writeAuditLog({
      businessId,
      userId: req.authUser!.id,
      userEmail: req.authUser!.email,
      module: 'hrm',
      entityType: 'payroll_settings',
      entityId: businessId,
      action: 'SETTINGS_CHANGE',
      summary: 'Updated Tanzania statutory payroll rates & PAYE brackets',
      afterData: {
        nssfEmployeeRate: updated?.nssfEmployeeRate,
        sdlEmployerRate: updated?.sdlEmployerRate,
        wcfEmployerRate: updated?.wcfEmployerRate,
      },
    });

    res.json({ settings: updated });
  } catch (err) {
    handleError(res, err);
  }
});

router.post('/businesses/:businessId/hrm/salary-components', async (req: AuthRequest, res: Response) => {
  try {
    const businessId = paramStr(req, 'businessId');
    const authz = await authorizeBusinessPermission(req, res, businessId, 'hrm.payroll.create');
    if (!authz.ok) return;

    const body = z
      .object({
        code: z
          .string()
          .trim()
          .max(30)
          .optional()
          .default('')
          .transform((v) => v.toUpperCase())
          .refine((v) => !v || (v.length >= 2 && /^[A-Z0-9_-]+$/.test(v)), {
            message: 'Component code must be 2–30 letters, numbers, _ or -.',
          }),
        name: z.string().trim().min(2).max(120),
        componentType: z.enum(['ALLOWANCE', 'DEDUCTION']),
        calculationType: z.enum(['FIXED', 'PERCENT_OF_BASIC']).default('FIXED'),
        defaultValue: numLike.default(0),
        isTaxable: z.boolean().default(true),
        description: optRichText,
      })
      .parse(req.body);

    let resolvedCode = body.code;
    if (!resolvedCode) {
      const existing = await db
        .select({ code: salaryComponents.code })
        .from(salaryComponents)
        .where(eq(salaryComponents.businessId, businessId));
      resolvedCode = generateUpperSnakeCode(
        body.name,
        existing.map((r) => r.code),
        30,
      );
    }

    const [created] = await db
      .insert(salaryComponents)
      .values({
        businessId,
        code: resolvedCode,
        name: body.name,
        componentType: body.componentType,
        calculationType: body.calculationType,
        defaultValue: new Decimal(body.defaultValue || 0).toFixed(4),
        isTaxable: body.isTaxable,
        description: body.description ?? null,
      })
      .returning();

    res.status(201).json({ component: created });
  } catch (err) {
    handleError(res, err);
  }
});

// =============================================================================
// 3. EMPLOYEES, CONTRACTS, ALLOWANCES/DEDUCTIONS & HISTORY
// =============================================================================
router.get('/businesses/:businessId/hrm/employees', async (req: AuthRequest, res: Response) => {
  try {
    const businessId = paramStr(req, 'businessId');
    const authz = await authorizeBusinessPermission(req, res, businessId, 'hrm.payroll.view');
    if (!authz.ok) return;

    await ensurePhase6Defaults(businessId);
    const rowsRes = await db.execute(sql`
      SELECT
        e.id,
        e.employee_code,
        e.first_name,
        e.last_name,
        e.full_name,
        e.email,
        e.phone,
        e.national_id,
        e.tin_number,
        e.social_security_number,
        e.employment_type,
        e.hire_date,
        e.contract_end_date,
        e.base_salary::text,
        e.pay_frequency,
        e.payment_method,
        e.bank_name,
        e.bank_account_number,
        e.mobile_money_number,
        e.status,
        e.department_id,
        e.position_id,
        e.branch_id,
        e.notes,
        d.name AS department_name,
        p.title AS position_title
      FROM employees e
      LEFT JOIN departments d ON d.id = e.department_id
      LEFT JOIN job_positions p ON p.id = e.position_id
      WHERE e.business_id = ${businessId}
      ORDER BY e.employee_code ASC
    `);

    res.json({
      employees: rowsRes.rows.map((r) => ({
        id: String(r['id']),
        employeeCode: String(r['employee_code']),
        firstName: String(r['first_name']),
        lastName: String(r['last_name']),
        fullName: String(r['full_name']),
        email: r['email'] ? String(r['email']) : null,
        phone: r['phone'] ? String(r['phone']) : null,
        nationalId: r['national_id'] ? String(r['national_id']) : null,
        tinNumber: r['tin_number'] ? String(r['tin_number']) : null,
        socialSecurityNumber: r['social_security_number'] ? String(r['social_security_number']) : null,
        employmentType: String(r['employment_type']),
        hireDate: String(r['hire_date']),
        contractEndDate: r['contract_end_date'] ? String(r['contract_end_date']) : null,
        baseSalary: String(r['base_salary']),
        payFrequency: String(r['pay_frequency']),
        paymentMethod: String(r['payment_method']),
        bankName: r['bank_name'] ? String(r['bank_name']) : null,
        bankAccountNumber: r['bank_account_number'] ? String(r['bank_account_number']) : null,
        mobileMoneyNumber: r['mobile_money_number'] ? String(r['mobile_money_number']) : null,
        status: String(r['status']),
        departmentId: r['department_id'] ? String(r['department_id']) : null,
        departmentName: r['department_name'] ? String(r['department_name']) : null,
        positionId: r['position_id'] ? String(r['position_id']) : null,
        positionTitle: r['position_title'] ? String(r['position_title']) : null,
        branchId: r['branch_id'] ? String(r['branch_id']) : null,
        notes: r['notes'] ? String(r['notes']) : null,
      })),
    });
  } catch (err) {
    handleError(res, err);
  }
});

router.post('/businesses/:businessId/hrm/employees', async (req: AuthRequest, res: Response) => {
  try {
    const businessId = paramStr(req, 'businessId');
    const authz = await authorizeBusinessPermission(req, res, businessId, 'hrm.payroll.create');
    if (!authz.ok) return;

    const body = z
      .object({
        branchId: z.string().uuid().optional().nullable(),
        departmentId: z.string().uuid().optional().nullable(),
        positionId: z.string().uuid().optional().nullable(),
        firstName: z.string().trim().min(1).max(80),
        lastName: z.string().trim().min(1).max(80),
        email: z.string().trim().email().optional().nullable().or(z.literal('')),
        phone: z.string().trim().max(40).optional().nullable(),
        nationalId: z.string().trim().max(50).optional().nullable(),
        tinNumber: z.string().trim().max(40).optional().nullable(),
        socialSecurityNumber: z.string().trim().max(50).optional().nullable(),
        employmentType: z.enum(['PERMANENT', 'CONTRACT', 'CASUAL', 'PROBATION', 'INTERN']).default('PERMANENT'),
        hireDate: dateSchema,
        contractEndDate: dateSchema.optional().nullable().or(z.literal('')),
        baseSalary: numLike,
        payFrequency: z.enum(['MONTHLY', 'WEEKLY', 'DAILY']).default('MONTHLY'),
        paymentMethod: z.enum(['BANK_TRANSFER', 'MOBILE_MONEY', 'CASH']).default('BANK_TRANSFER'),
        bankName: z.string().trim().max(120).optional().nullable(),
        bankAccountNumber: z.string().trim().max(80).optional().nullable(),
        mobileMoneyNumber: z.string().trim().max(40).optional().nullable(),
        emergencyContactName: z.string().trim().max(120).optional().nullable(),
        emergencyContactPhone: z.string().trim().max(40).optional().nullable(),
        notes: optRichText,
      })
      .parse(req.body);

    const employee = await createEmployee({
      businessId,
      ...body,
      email: body.email || null,
      contractEndDate: body.contractEndDate || null,
      actorUserId: req.authUser!.id,
      actorEmail: req.authUser!.email,
    });
    res.status(201).json({ employee });
  } catch (err) {
    handleError(res, err);
  }
});

router.get('/businesses/:businessId/hrm/employees/:id/detail', async (req: AuthRequest, res: Response) => {
  try {
    const businessId = paramStr(req, 'businessId');
    const employeeId = paramStr(req, 'id');
    const authz = await authorizeBusinessPermission(req, res, businessId, 'hrm.payroll.view');
    if (!authz.ok) return;

    const [employee] = await db
      .select()
      .from(employees)
      .where(and(eq(employees.id, employeeId), eq(employees.businessId, businessId)))
      .limit(1);
    if (!employee) {
      res.status(404).json({ error: 'Employee not found.' });
      return;
    }

    const [contracts, assignedComponents, history, reviews, payslips] = await Promise.all([
      db.select().from(employeeContracts).where(and(eq(employeeContracts.employeeId, employeeId), eq(employeeContracts.businessId, businessId))).orderBy(desc(employeeContracts.startDate)),
      db.execute(sql`
        SELECT esc.id, esc.component_id, esc.override_value::text, sc.code, sc.name, sc.component_type, sc.calculation_type, sc.is_taxable
        FROM employee_salary_components esc
        INNER JOIN salary_components sc ON sc.id = esc.component_id
        WHERE esc.employee_id = ${employeeId} AND esc.business_id = ${businessId} AND esc.is_active = true
      `),
      db.select().from(employeeHistoryEvents).where(and(eq(employeeHistoryEvents.employeeId, employeeId), eq(employeeHistoryEvents.businessId, businessId))).orderBy(desc(employeeHistoryEvents.eventDate), desc(employeeHistoryEvents.createdAt)),
      db.select().from(performanceReviews).where(and(eq(performanceReviews.employeeId, employeeId), eq(performanceReviews.businessId, businessId))).orderBy(desc(performanceReviews.reviewDate)),
      db.select().from(payrollRunLines).where(and(eq(payrollRunLines.employeeId, employeeId), eq(payrollRunLines.businessId, businessId))).orderBy(desc(payrollRunLines.createdAt)),
    ]);

    res.json({
      employee,
      contracts,
      salaryComponents: assignedComponents.rows.map((r) => ({
        id: String(r['id']),
        componentId: String(r['component_id']),
        overrideValue: String(r['override_value']),
        code: String(r['code']),
        name: String(r['name']),
        componentType: String(r['component_type']),
        calculationType: String(r['calculation_type']),
        isTaxable: Boolean(r['is_taxable']),
      })),
      history,
      reviews,
      payslips,
    });
  } catch (err) {
    handleError(res, err);
  }
});

router.post('/businesses/:businessId/hrm/employees/:id/components', async (req: AuthRequest, res: Response) => {
  try {
    const businessId = paramStr(req, 'businessId');
    const employeeId = paramStr(req, 'id');
    const authz = await authorizeBusinessPermission(req, res, businessId, 'hrm.payroll.edit');
    if (!authz.ok) return;

    const body = z
      .object({
        componentId: z.string().uuid(),
        overrideValue: numLike,
      })
      .parse(req.body);

    const val = new Decimal(body.overrideValue || 0).toDecimalPlaces(4);
    if (val.lt(0)) {
      res.status(400).json({ error: 'Value cannot be negative.' });
      return;
    }

    const [row] = await db
      .insert(employeeSalaryComponents)
      .values({
        businessId,
        employeeId,
        componentId: body.componentId,
        overrideValue: val.toFixed(4),
        isActive: true,
      })
      .onConflictDoUpdate({
        target: [employeeSalaryComponents.employeeId, employeeSalaryComponents.componentId],
        set: { overrideValue: val.toFixed(4), isActive: true },
      })
      .returning();

    res.status(201).json({ assignment: row });
  } catch (err) {
    handleError(res, err);
  }
});

router.post('/businesses/:businessId/hrm/employees/:id/reviews', async (req: AuthRequest, res: Response) => {
  try {
    const businessId = paramStr(req, 'businessId');
    const employeeId = paramStr(req, 'id');
    const authz = await authorizeBusinessPermission(req, res, businessId, 'hrm.payroll.edit');
    if (!authz.ok) return;

    const body = z
      .object({
        reviewPeriod: z.string().trim().min(2).max(60),
        reviewDate: dateSchema,
        rating: z.number().int().min(1).max(5),
        strengths: optRichText,
        improvements: optRichText,
        goals: optRichText,
      })
      .parse(req.body);

    const [created] = await db
      .insert(performanceReviews)
      .values({
        businessId,
        employeeId,
        reviewPeriod: body.reviewPeriod,
        reviewDate: body.reviewDate,
        rating: body.rating,
        strengths: body.strengths ?? null,
        improvements: body.improvements ?? null,
        goals: body.goals ?? null,
        reviewerUserId: req.authUser!.id,
      })
      .returning();

    res.status(201).json({ review: created });
  } catch (err) {
    handleError(res, err);
  }
});

// =============================================================================
// 4. ATTENDANCE
// =============================================================================
router.get('/businesses/:businessId/hrm/attendance', async (req: AuthRequest, res: Response) => {
  try {
    const businessId = paramStr(req, 'businessId');
    const authz = await authorizeBusinessPermission(req, res, businessId, 'hrm.payroll.view');
    if (!authz.ok) return;

    const month = queryStr(req, 'month', new Date().toISOString().slice(0, 7));
    const fromDate = `${month}-01`;
    const [yr, mo] = month.split('-').map(Number);
    const lastDay = new Date(Date.UTC(yr || 2026, mo || 1, 0)).getUTCDate();
    const toDate = `${month}-${String(lastDay).padStart(2, '0')}`;

    const rowsRes = await db.execute(sql`
      SELECT
        a.id,
        a.employee_id,
        a.attendance_date,
        a.status,
        a.check_in_time,
        a.check_out_time,
        a.hours_worked::text,
        a.overtime_hours::text,
        a.notes,
        e.employee_code,
        e.full_name AS employee_name
      FROM attendance_records a
      INNER JOIN employees e ON e.id = a.employee_id
      WHERE a.business_id = ${businessId}
        AND a.attendance_date >= ${fromDate}
        AND a.attendance_date <= ${toDate}
      ORDER BY a.attendance_date DESC, e.employee_code ASC
    `);

    res.json({
      month,
      records: rowsRes.rows.map((r) => ({
        id: String(r['id']),
        employeeId: String(r['employee_id']),
        employeeCode: String(r['employee_code']),
        employeeName: String(r['employee_name']),
        attendanceDate: String(r['attendance_date']),
        status: String(r['status']),
        checkInTime: r['check_in_time'] ? String(r['check_in_time']) : null,
        checkOutTime: r['check_out_time'] ? String(r['check_out_time']) : null,
        hoursWorked: String(r['hours_worked']),
        overtimeHours: String(r['overtime_hours']),
        notes: r['notes'] ? String(r['notes']) : null,
      })),
    });
  } catch (err) {
    handleError(res, err);
  }
});

router.post('/businesses/:businessId/hrm/attendance', async (req: AuthRequest, res: Response) => {
  try {
    const businessId = paramStr(req, 'businessId');
    const authz = await authorizeBusinessPermission(req, res, businessId, 'hrm.payroll.create');
    if (!authz.ok) return;

    const body = z
      .object({
        employeeId: z.string().uuid(),
        attendanceDate: dateSchema,
        status: z.enum(['PRESENT', 'ABSENT', 'LATE', 'HALF_DAY', 'LEAVE', 'HOLIDAY']),
        checkInTime: z.string().trim().max(10).optional().nullable(),
        checkOutTime: z.string().trim().max(10).optional().nullable(),
        hoursWorked: numLike.default(8),
        overtimeHours: numLike.default(0),
        notes: optRichText,
      })
      .parse(req.body);

    const [record] = await db
      .insert(attendanceRecords)
      .values({
        businessId,
        employeeId: body.employeeId,
        attendanceDate: body.attendanceDate,
        status: body.status,
        checkInTime: body.checkInTime ?? null,
        checkOutTime: body.checkOutTime ?? null,
        hoursWorked: new Decimal(body.hoursWorked || 0).toFixed(2),
        overtimeHours: new Decimal(body.overtimeHours || 0).toFixed(2),
        notes: body.notes ?? null,
        recordedBy: req.authUser!.id,
      })
      .onConflictDoUpdate({
        target: [attendanceRecords.employeeId, attendanceRecords.attendanceDate],
        set: {
          status: body.status,
          checkInTime: body.checkInTime ?? null,
          checkOutTime: body.checkOutTime ?? null,
          hoursWorked: new Decimal(body.hoursWorked || 0).toFixed(2),
          overtimeHours: new Decimal(body.overtimeHours || 0).toFixed(2),
          notes: body.notes ?? null,
          recordedBy: req.authUser!.id,
        },
      })
      .returning();

    res.status(201).json({ record });
  } catch (err) {
    handleError(res, err);
  }
});

// =============================================================================
// 5. LEAVE REQUESTS
// =============================================================================
router.get('/businesses/:businessId/hrm/leaves', async (req: AuthRequest, res: Response) => {
  try {
    const businessId = paramStr(req, 'businessId');
    const authz = await authorizeBusinessPermission(req, res, businessId, 'hrm.payroll.view');
    if (!authz.ok) return;

    const rowsRes = await db.execute(sql`
      SELECT
        lr.id,
        lr.request_number,
        lr.start_date,
        lr.end_date,
        lr.total_days::text,
        lr.reason,
        lr.status,
        lr.review_notes,
        lr.created_at,
        e.employee_code,
        e.full_name AS employee_name,
        lt.name AS leave_type_name,
        lt.is_paid
      FROM leave_requests lr
      INNER JOIN employees e ON e.id = lr.employee_id
      INNER JOIN leave_types lt ON lt.id = lr.leave_type_id
      WHERE lr.business_id = ${businessId}
      ORDER BY lr.created_at DESC
    `);

    res.json({
      leaves: rowsRes.rows.map((r) => ({
        id: String(r['id']),
        requestNumber: String(r['request_number']),
        startDate: String(r['start_date']),
        endDate: String(r['end_date']),
        totalDays: String(r['total_days']),
        reason: r['reason'] ? String(r['reason']) : null,
        status: String(r['status']),
        reviewNotes: r['review_notes'] ? String(r['review_notes']) : null,
        employeeCode: String(r['employee_code']),
        employeeName: String(r['employee_name']),
        leaveTypeName: String(r['leave_type_name']),
        isPaid: Boolean(r['is_paid']),
      })),
    });
  } catch (err) {
    handleError(res, err);
  }
});

router.post('/businesses/:businessId/hrm/leaves', async (req: AuthRequest, res: Response) => {
  try {
    const businessId = paramStr(req, 'businessId');
    const authz = await authorizeBusinessPermission(req, res, businessId, 'hrm.payroll.create');
    if (!authz.ok) return;

    const body = z
      .object({
        employeeId: z.string().uuid(),
        leaveTypeId: z.string().uuid(),
        startDate: dateSchema,
        endDate: dateSchema,
        totalDays: numLike,
        reason: optRichText,
      })
      .parse(req.body);

    if (body.endDate < body.startDate) {
      res.status(400).json({ error: 'End date must be on or after the start date.' });
      return;
    }

    const created = await db.transaction(async (tx) => {
      const requestNumber = await nextDocumentNumber(tx, businessId, 'LEAVE_REQ', 'LVR-', 'Leave Request');
      const [row] = await tx
        .insert(leaveRequests)
        .values({
          businessId,
          employeeId: body.employeeId,
          leaveTypeId: body.leaveTypeId,
          requestNumber,
          startDate: body.startDate,
          endDate: body.endDate,
          totalDays: new Decimal(body.totalDays || 1).toFixed(2),
          reason: body.reason ?? null,
          status: 'PENDING',
          requestedBy: req.authUser!.id,
        })
        .returning();
      return row;
    });

    res.status(201).json({ leave: created });
  } catch (err) {
    handleError(res, err);
  }
});

router.post('/businesses/:businessId/hrm/leaves/:id/approve', async (req: AuthRequest, res: Response) => {
  try {
    const businessId = paramStr(req, 'businessId');
    const authz = await authorizeBusinessPermission(req, res, businessId, 'hrm.payroll.approve');
    if (!authz.ok) return;

    const leave = await decideLeaveRequest({
      businessId,
      leaveRequestId: paramStr(req, 'id'),
      decision: 'APPROVE',
      actorUserId: req.authUser!.id,
      actorEmail: req.authUser!.email,
    });
    res.json({ leave });
  } catch (err) {
    handleError(res, err);
  }
});

router.post('/businesses/:businessId/hrm/leaves/:id/reject', async (req: AuthRequest, res: Response) => {
  try {
    const businessId = paramStr(req, 'businessId');
    const authz = await authorizeBusinessPermission(req, res, businessId, 'hrm.payroll.reject');
    if (!authz.ok) return;

    const body = z.object({ reviewNotes: z.string().trim().max(300).optional().nullable() }).parse(req.body ?? {});
    const leave = await decideLeaveRequest({
      businessId,
      leaveRequestId: paramStr(req, 'id'),
      decision: 'REJECT',
      reviewNotes: body.reviewNotes ?? null,
      actorUserId: req.authUser!.id,
      actorEmail: req.authUser!.email,
    });
    res.json({ leave });
  } catch (err) {
    handleError(res, err);
  }
});

// =============================================================================
// 6. LOANS & SALARY ADVANCES
// =============================================================================
router.get('/businesses/:businessId/hrm/loans', async (req: AuthRequest, res: Response) => {
  try {
    const businessId = paramStr(req, 'businessId');
    const authz = await authorizeBusinessPermission(req, res, businessId, 'hrm.payroll.view');
    if (!authz.ok) return;

    const rowsRes = await db.execute(sql`
      SELECT
        l.id,
        l.loan_number,
        l.loan_type,
        l.principal_amount::text,
        l.monthly_deduction::text,
        l.balance_remaining::text,
        l.disbursed_date,
        l.reason,
        l.status,
        e.employee_code,
        e.full_name AS employee_name
      FROM employee_loans l
      INNER JOIN employees e ON e.id = l.employee_id
      WHERE l.business_id = ${businessId}
      ORDER BY l.created_at DESC
    `);

    res.json({
      loans: rowsRes.rows.map((r) => ({
        id: String(r['id']),
        loanNumber: String(r['loan_number']),
        loanType: String(r['loan_type']),
        principalAmount: String(r['principal_amount']),
        monthlyDeduction: String(r['monthly_deduction']),
        balanceRemaining: String(r['balance_remaining']),
        disbursedDate: r['disbursed_date'] ? String(r['disbursed_date']) : null,
        reason: r['reason'] ? String(r['reason']) : null,
        status: String(r['status']),
        employeeCode: String(r['employee_code']),
        employeeName: String(r['employee_name']),
      })),
    });
  } catch (err) {
    handleError(res, err);
  }
});

router.post('/businesses/:businessId/hrm/loans', async (req: AuthRequest, res: Response) => {
  try {
    const businessId = paramStr(req, 'businessId');
    const authz = await authorizeBusinessPermission(req, res, businessId, 'hrm.payroll.create');
    if (!authz.ok) return;

    const body = z
      .object({
        employeeId: z.string().uuid(),
        loanType: z.enum(['LOAN', 'ADVANCE']).default('ADVANCE'),
        principalAmount: numLike,
        monthlyDeduction: numLike,
        reason: optRichText,
      })
      .parse(req.body);

    const principal = new Decimal(body.principalAmount || 0).toDecimalPlaces(4);
    const monthly = new Decimal(body.monthlyDeduction || 0).toDecimalPlaces(4);
    if (principal.lte(0) || monthly.lte(0)) {
      res.status(400).json({ error: 'Principal and monthly deduction must be greater than zero.' });
      return;
    }

    const loan = await db.transaction(async (tx) => {
      const loanNumber = await nextDocumentNumber(tx, businessId, 'EMP_LOAN', 'LN-', 'Employee Loan/Advance');
      const [created] = await tx
        .insert(employeeLoans)
        .values({
          businessId,
          employeeId: body.employeeId,
          loanNumber,
          loanType: body.loanType,
          principalAmount: principal.toFixed(4),
          monthlyDeduction: monthly.toFixed(4),
          balanceRemaining: principal.toFixed(4),
          reason: body.reason ?? null,
          status: 'PENDING',
          requestedBy: req.authUser!.id,
        })
        .returning();
      return created;
    });

    res.status(201).json({ loan });
  } catch (err) {
    handleError(res, err);
  }
});

router.post('/businesses/:businessId/hrm/loans/:id/disburse', async (req: AuthRequest, res: Response) => {
  try {
    const businessId = paramStr(req, 'businessId');
    const authz = await authorizeBusinessPermission(req, res, businessId, 'hrm.payroll.pay');
    if (!authz.ok) return;

    const body = z
      .object({
        paidFromAccountId: z.string().uuid(),
        disbursedDate: dateSchema,
      })
      .parse(req.body);

    const result = await disburseEmployeeLoan({
      businessId,
      loanId: paramStr(req, 'id'),
      ...body,
      actorUserId: req.authUser!.id,
      actorEmail: req.authUser!.email,
    });
    res.json(result);
  } catch (err) {
    handleError(res, err);
  }
});

// =============================================================================
// 7. PAYROLL RUNS & PAYSLIPS
// =============================================================================
router.get('/businesses/:businessId/hrm/payroll-runs', async (req: AuthRequest, res: Response) => {
  try {
    const businessId = paramStr(req, 'businessId');
    const authz = await authorizeBusinessPermission(req, res, businessId, 'hrm.payroll.view');
    if (!authz.ok) return;

    const runs = await db
      .select()
      .from(payrollRuns)
      .where(eq(payrollRuns.businessId, businessId))
      .orderBy(desc(payrollRuns.periodYear), desc(payrollRuns.periodMonth), desc(payrollRuns.createdAt));

    res.json({ payrollRuns: runs });
  } catch (err) {
    handleError(res, err);
  }
});

router.get('/businesses/:businessId/hrm/payroll-runs/:id', async (req: AuthRequest, res: Response) => {
  try {
    const businessId = paramStr(req, 'businessId');
    const runId = paramStr(req, 'id');
    const authz = await authorizeBusinessPermission(req, res, businessId, 'hrm.payroll.view');
    if (!authz.ok) return;

    const [run] = await db
      .select()
      .from(payrollRuns)
      .where(and(eq(payrollRuns.id, runId), eq(payrollRuns.businessId, businessId)))
      .limit(1);
    if (!run) {
      res.status(404).json({ error: 'Payroll run not found.' });
      return;
    }

    const lines = await db
      .select()
      .from(payrollRunLines)
      .where(and(eq(payrollRunLines.payrollRunId, runId), eq(payrollRunLines.businessId, businessId)))
      .orderBy(asc(payrollRunLines.employeeCode));

    res.json({ payrollRun: run, payslips: lines });
  } catch (err) {
    handleError(res, err);
  }
});

router.post('/businesses/:businessId/hrm/payroll-runs', async (req: AuthRequest, res: Response) => {
  try {
    const businessId = paramStr(req, 'businessId');
    const authz = await authorizeBusinessPermission(req, res, businessId, 'hrm.payroll.create');
    if (!authz.ok) return;

    const body = z
      .object({
        periodYear: z.number().int().min(2020).max(2100),
        periodMonth: z.number().int().min(1).max(12),
        payDate: dateSchema,
        notes: optRichText,
        commissionsByEmployeeId: z.record(z.string(), numLike).optional(),
      })
      .parse(req.body);

    const payrollRun = await generatePayrollRun({
      businessId,
      ...body,
      actorUserId: req.authUser!.id,
      actorEmail: req.authUser!.email,
    });
    res.status(201).json({ payrollRun });
  } catch (err) {
    handleError(res, err);
  }
});

router.post('/businesses/:businessId/hrm/payroll-runs/:id/approve', async (req: AuthRequest, res: Response) => {
  try {
    const businessId = paramStr(req, 'businessId');
    const authz = await authorizeBusinessPermission(req, res, businessId, 'hrm.payroll.approve');
    if (!authz.ok) return;

    const result = await approvePayrollRun({
      businessId,
      payrollRunId: paramStr(req, 'id'),
      actorUserId: req.authUser!.id,
      actorEmail: req.authUser!.email,
    });
    res.json(result);
  } catch (err) {
    handleError(res, err);
  }
});

router.post('/businesses/:businessId/hrm/payroll-runs/:id/pay', async (req: AuthRequest, res: Response) => {
  try {
    const businessId = paramStr(req, 'businessId');
    const authz = await authorizeBusinessPermission(req, res, businessId, 'hrm.payroll.pay');
    if (!authz.ok) return;

    const body = z
      .object({
        paidFromAccountId: z.string().uuid(),
        paymentDate: dateSchema,
        paymentReference: z.string().trim().min(2).max(120),
      })
      .parse(req.body);

    const result = await payPayrollRun({
      businessId,
      payrollRunId: paramStr(req, 'id'),
      ...body,
      actorUserId: req.authUser!.id,
      actorEmail: req.authUser!.email,
    });
    res.json(result);
  } catch (err) {
    handleError(res, err);
  }
});

// =============================================================================
// 10. HR DOCUMENT TEMPLATES & GENERATED EMPLOYEE DOCUMENTS
// =============================================================================
const hrTemplateCategorySchema = z.enum(HR_DOCUMENT_CATEGORIES);

async function loadEmployeeMergeContext(businessId: string, employeeId: string) {
  const [biz] = await db
    .select({
      legalName: businesses.legalName,
      tradingName: businesses.tradingName,
      physicalAddress: businesses.physicalAddress,
      tinNumber: businesses.tinNumber,
      baseCurrency: businesses.baseCurrency,
    })
    .from(businesses)
    .where(eq(businesses.id, businessId))
    .limit(1);
  if (!biz) throw new HrmError('Business not found.', 404);

  const [empRow] = await db
    .select({
      id: employees.id,
      employeeCode: employees.employeeCode,
      firstName: employees.firstName,
      lastName: employees.lastName,
      fullName: employees.fullName,
      email: employees.email,
      phone: employees.phone,
      nationalId: employees.nationalId,
      tinNumber: employees.tinNumber,
      socialSecurityNumber: employees.socialSecurityNumber,
      employmentType: employees.employmentType,
      hireDate: employees.hireDate,
      contractEndDate: employees.contractEndDate,
      baseSalary: employees.baseSalary,
      payFrequency: employees.payFrequency,
      paymentMethod: employees.paymentMethod,
      bankName: employees.bankName,
      bankAccountNumber: employees.bankAccountNumber,
      mobileMoneyNumber: employees.mobileMoneyNumber,
      departmentName: departments.name,
      positionTitle: jobPositions.title,
    })
    .from(employees)
    .leftJoin(departments, eq(departments.id, employees.departmentId))
    .leftJoin(jobPositions, eq(jobPositions.id, employees.positionId))
    .where(and(eq(employees.id, employeeId), eq(employees.businessId, businessId)))
    .limit(1);
  if (!empRow) throw new HrmError('Employee not found in this business.', 404);
  return { biz, empRow };
}

router.get('/businesses/:businessId/hrm/document-templates', async (req: AuthRequest, res: Response) => {
  try {
    const businessId = paramStr(req, 'businessId');
    const authz = await authorizeBusinessPermission(req, res, businessId, 'hrm.payroll.view');
    if (!authz.ok) return;

    await ensureHrDocumentTemplates(businessId);
    const includeInactive = queryStr(req, 'includeInactive') === 'true';

    const rows = await db
      .select({
        id: hrDocumentTemplates.id,
        code: hrDocumentTemplates.code,
        name: hrDocumentTemplates.name,
        category: hrDocumentTemplates.category,
        subject: hrDocumentTemplates.subject,
        bodyHtml: hrDocumentTemplates.bodyHtml,
        description: hrDocumentTemplates.description,
        version: hrDocumentTemplates.version,
        isActive: hrDocumentTemplates.isActive,
        updatedAt: hrDocumentTemplates.updatedAt,
      })
      .from(hrDocumentTemplates)
      .where(
        includeInactive
          ? eq(hrDocumentTemplates.businessId, businessId)
          : and(eq(hrDocumentTemplates.businessId, businessId), eq(hrDocumentTemplates.isActive, true)),
      )
      .orderBy(asc(hrDocumentTemplates.category), asc(hrDocumentTemplates.name));

    res.json({ templates: rows, mergeFields: HR_TEMPLATE_MERGE_FIELDS });
  } catch (err) {
    handleError(res, err);
  }
});

router.post('/businesses/:businessId/hrm/document-templates', async (req: AuthRequest, res: Response) => {
  try {
    const businessId = paramStr(req, 'businessId');
    const authz = await authorizeBusinessPermission(req, res, businessId, 'hrm.payroll.create');
    if (!authz.ok) return;

    const body = z
      .object({
        code: z
          .string()
          .trim()
          .max(40)
          .optional()
          .default('')
          .transform((v) => v.toUpperCase())
          .refine((v) => !v || (v.length >= 2 && /^[A-Z0-9_-]+$/.test(v)), {
            message: 'Code may contain letters, numbers, _ or - (2–40 chars).',
          }),
        name: z.string().trim().min(2).max(160),
        category: hrTemplateCategorySchema.default('GENERAL'),
        subject: z.string().trim().min(2).max(200),
        bodyHtml: z.string().trim().min(5).max(50000),
        description: z.string().trim().max(500).optional().nullable(),
      })
      .parse(req.body);

    const cleanBody = sanitizeRichTextServer(body.bodyHtml);
    if (!cleanBody) throw new HrmError('Template body content cannot be empty.', 400);

    let resolvedCode = body.code;
    if (!resolvedCode) {
      const existing = await db
        .select({ code: hrDocumentTemplates.code })
        .from(hrDocumentTemplates)
        .where(eq(hrDocumentTemplates.businessId, businessId));
      resolvedCode = generateUpperSnakeCode(
        body.name,
        existing.map((r) => r.code),
        40,
      );
    }

    const [created] = await db
      .insert(hrDocumentTemplates)
      .values({
        businessId,
        code: resolvedCode,
        name: body.name,
        category: body.category,
        subject: body.subject,
        bodyHtml: cleanBody,
        description: body.description || null,
        version: 1,
        isActive: true,
        createdBy: req.authUser!.id,
        updatedBy: req.authUser!.id,
      })
      .returning();

    await writeAuditLog({
      businessId,
      userId: req.authUser!.id,
      userEmail: req.authUser!.email,
      module: 'hrm',
      entityType: 'hr_document_template',
      entityId: created.id,
      action: 'CREATE',
      summary: `Created HR document template ${created.code} — ${created.name}`,
      afterData: { code: created.code, category: created.category, version: created.version },
    });

    res.status(201).json({ template: created });
  } catch (err) {
    handleError(res, err);
  }
});

router.put('/businesses/:businessId/hrm/document-templates/:id', async (req: AuthRequest, res: Response) => {
  try {
    const businessId = paramStr(req, 'businessId');
    const authz = await authorizeBusinessPermission(req, res, businessId, 'hrm.payroll.edit');
    if (!authz.ok) return;

    const id = paramStr(req, 'id');
    const body = z
      .object({
        name: z.string().trim().min(2).max(160),
        category: hrTemplateCategorySchema,
        subject: z.string().trim().min(2).max(200),
        bodyHtml: z.string().trim().min(5).max(50000),
        description: z.string().trim().max(500).optional().nullable(),
        isActive: z.boolean().optional(),
      })
      .parse(req.body);

    const cleanBody = sanitizeRichTextServer(body.bodyHtml);
    if (!cleanBody) throw new HrmError('Template body content cannot be empty.', 400);

    const [existing] = await db
      .select()
      .from(hrDocumentTemplates)
      .where(and(eq(hrDocumentTemplates.id, id), eq(hrDocumentTemplates.businessId, businessId)))
      .limit(1);
    if (!existing) throw new HrmError('HR document template not found.', 404);

    const [updated] = await db
      .update(hrDocumentTemplates)
      .set({
        name: body.name,
        category: body.category,
        subject: body.subject,
        bodyHtml: cleanBody,
        description: body.description ?? null,
        isActive: body.isActive ?? existing.isActive,
        version: existing.version + 1,
        updatedBy: req.authUser!.id,
        updatedAt: new Date(),
      })
      .where(eq(hrDocumentTemplates.id, id))
      .returning();

    await writeAuditLog({
      businessId,
      userId: req.authUser!.id,
      userEmail: req.authUser!.email,
      module: 'hrm',
      entityType: 'hr_document_template',
      entityId: updated.id,
      action: 'EDIT',
      summary: `Updated HR document template ${updated.code} to v${updated.version}`,
      afterData: { version: updated.version, isActive: updated.isActive },
    });

    res.json({ template: updated });
  } catch (err) {
    handleError(res, err);
  }
});

router.delete('/businesses/:businessId/hrm/document-templates/:id', async (req: AuthRequest, res: Response) => {
  try {
    const businessId = paramStr(req, 'businessId');
    const authz = await authorizeBusinessPermission(req, res, businessId, 'hrm.payroll.delete');
    if (!authz.ok) return;

    const id = paramStr(req, 'id');
    const [updated] = await db
      .update(hrDocumentTemplates)
      .set({ isActive: false, updatedBy: req.authUser!.id, updatedAt: new Date() })
      .where(and(eq(hrDocumentTemplates.id, id), eq(hrDocumentTemplates.businessId, businessId)))
      .returning();
    if (!updated) throw new HrmError('HR document template not found.', 404);

    await writeAuditLog({
      businessId,
      userId: req.authUser!.id,
      userEmail: req.authUser!.email,
      module: 'hrm',
      entityType: 'hr_document_template',
      entityId: updated.id,
      action: 'DELETE',
      summary: `Archived HR document template ${updated.code}`,
    });

    res.json({ ok: true, template: updated });
  } catch (err) {
    handleError(res, err);
  }
});

router.post('/businesses/:businessId/hrm/documents/preview-merge', async (req: AuthRequest, res: Response) => {
  try {
    const businessId = paramStr(req, 'businessId');
    const authz = await authorizeBusinessPermission(req, res, businessId, 'hrm.payroll.view');
    if (!authz.ok) return;

    const body = z
      .object({
        templateId: z.string().uuid(),
        employeeId: z.string().uuid(),
        issueDate: dateSchema.optional(),
      })
      .parse(req.body);

    const [tpl] = await db
      .select()
      .from(hrDocumentTemplates)
      .where(and(eq(hrDocumentTemplates.id, body.templateId), eq(hrDocumentTemplates.businessId, businessId)))
      .limit(1);
    if (!tpl) throw new HrmError('HR document template not found.', 404);

    const { biz, empRow } = await loadEmployeeMergeContext(businessId, body.employeeId);
    const vars = buildEmployeeMergeVars({
      company: biz,
      employee: empRow,
      departmentName: empRow.departmentName,
      positionTitle: empRow.positionTitle,
      issueDate: body.issueDate,
      documentNumber: 'HRD-PREVIEW',
    });

    res.json({
      title: renderHrTemplate(tpl.subject, vars, false),
      category: tpl.category,
      contentHtml: renderHrTemplate(tpl.bodyHtml, vars, true),
    });
  } catch (err) {
    handleError(res, err);
  }
});

router.get('/businesses/:businessId/hrm/documents', async (req: AuthRequest, res: Response) => {
  try {
    const businessId = paramStr(req, 'businessId');
    const authz = await authorizeBusinessPermission(req, res, businessId, 'hrm.payroll.view');
    if (!authz.ok) return;

    const employeeId = queryStr(req, 'employeeId');
    const category = queryStr(req, 'category');
    const status = queryStr(req, 'status');
    const q = queryStr(req, 'q').toLowerCase();

    const conditions = [eq(employeeDocuments.businessId, businessId)];
    if (employeeId) conditions.push(eq(employeeDocuments.employeeId, employeeId));
    if (category) conditions.push(eq(employeeDocuments.category, category));
    if (status) conditions.push(eq(employeeDocuments.status, status));

    const rows = await db
      .select({
        id: employeeDocuments.id,
        documentNumber: employeeDocuments.documentNumber,
        employeeId: employeeDocuments.employeeId,
        employeeCode: employees.employeeCode,
        employeeName: employees.fullName,
        templateId: employeeDocuments.templateId,
        templateName: hrDocumentTemplates.name,
        category: employeeDocuments.category,
        title: employeeDocuments.title,
        contentHtml: employeeDocuments.contentHtml,
        fileReference: employeeDocuments.fileReference,
        status: employeeDocuments.status,
        issueDate: employeeDocuments.issueDate,
        expiryDate: employeeDocuments.expiryDate,
        signedAt: employeeDocuments.signedAt,
        notes: employeeDocuments.notes,
        createdAt: employeeDocuments.createdAt,
      })
      .from(employeeDocuments)
      .innerJoin(employees, eq(employees.id, employeeDocuments.employeeId))
      .leftJoin(hrDocumentTemplates, eq(hrDocumentTemplates.id, employeeDocuments.templateId))
      .where(and(...conditions))
      .orderBy(desc(employeeDocuments.createdAt));

    const filtered = q
      ? rows.filter(
          (r) =>
            r.title.toLowerCase().includes(q) ||
            r.documentNumber.toLowerCase().includes(q) ||
            r.employeeName.toLowerCase().includes(q) ||
            r.employeeCode.toLowerCase().includes(q),
        )
      : rows;

    res.json({ documents: filtered });
  } catch (err) {
    handleError(res, err);
  }
});

router.post('/businesses/:businessId/hrm/documents', async (req: AuthRequest, res: Response) => {
  try {
    const businessId = paramStr(req, 'businessId');
    const authz = await authorizeBusinessPermission(req, res, businessId, 'hrm.payroll.create');
    if (!authz.ok) return;

    const body = z
      .object({
        employeeId: z.string().uuid(),
        templateId: z.string().uuid().optional().nullable(),
        category: hrTemplateCategorySchema.optional(),
        title: z.string().trim().min(2).max(200).optional(),
        contentHtml: z.string().trim().max(60000).optional(),
        issueDate: dateSchema,
        expiryDate: dateSchema.optional().nullable(),
        fileReference: z.string().trim().max(255).optional().nullable(),
        notes: optRichText,
        status: z.enum(['DRAFT', 'ISSUED']).default('DRAFT'),
      })
      .parse(req.body);

    const { biz, empRow } = await loadEmployeeMergeContext(businessId, body.employeeId);

    const result = await db.transaction(async (tx) => {
      const documentNumber = await nextDocumentNumber(tx, businessId, 'HR_DOCUMENT', 'HRD-', 'HR Employee Document', {
        padding: 4,
        includeYear: true,
        resetFrequency: 'YEARLY',
      });

      let tplRow: typeof hrDocumentTemplates.$inferSelect | null = null;
      if (body.templateId) {
        const [tpl] = await tx
          .select()
          .from(hrDocumentTemplates)
          .where(and(eq(hrDocumentTemplates.id, body.templateId), eq(hrDocumentTemplates.businessId, businessId)))
          .limit(1);
        if (!tpl) throw new HrmError('HR document template not found.', 404);
        tplRow = tpl;
      }

      const vars = buildEmployeeMergeVars({
        company: biz,
        employee: empRow,
        departmentName: empRow.departmentName,
        positionTitle: empRow.positionTitle,
        issueDate: body.issueDate,
        documentNumber,
      });

      const finalTitle = body.title
        ? renderHrTemplate(body.title, vars, false)
        : tplRow
          ? renderHrTemplate(tplRow.subject, vars, false)
          : '';
      const rawContent = body.contentHtml || tplRow?.bodyHtml || '';
      const finalContent = renderHrTemplate(rawContent, vars, true);

      if (!finalTitle || !finalContent) {
        throw new HrmError('Select a template or provide both document title and body content.', 400);
      }

      const [created] = await tx
        .insert(employeeDocuments)
        .values({
          businessId,
          employeeId: empRow.id,
          templateId: tplRow?.id ?? null,
          documentNumber,
          category: body.category ?? tplRow?.category ?? 'GENERAL',
          title: finalTitle,
          contentHtml: finalContent,
          fileReference: body.fileReference || null,
          status: body.status,
          issueDate: body.issueDate,
          expiryDate: body.expiryDate || null,
          notes: body.notes ?? null,
          createdBy: req.authUser!.id,
        })
        .returning();

      if (body.status === 'ISSUED') {
        await tx.insert(employeeHistoryEvents).values({
          businessId,
          employeeId: empRow.id,
          eventType: 'DOCUMENT',
          eventDate: body.issueDate,
          summary: `Issued HR document ${documentNumber}: ${finalTitle}`,
          metadata: { documentId: created.id, category: created.category },
          createdBy: req.authUser!.id,
        });
      }

      await writeAuditLog(
        {
          businessId,
          userId: req.authUser!.id,
          userEmail: req.authUser!.email,
          module: 'hrm',
          entityType: 'employee_document',
          entityId: created.id,
          action: 'CREATE',
          summary: `Created HR document ${documentNumber} (${finalTitle}) for ${empRow.fullName} [${body.status}]`,
          afterData: { documentNumber, status: body.status, templateId: tplRow?.id ?? null },
        },
        tx,
      );

      return created;
    });

    res.status(201).json({ document: result });
  } catch (err) {
    handleError(res, err);
  }
});

router.put('/businesses/:businessId/hrm/documents/:id', async (req: AuthRequest, res: Response) => {
  try {
    const businessId = paramStr(req, 'businessId');
    const authz = await authorizeBusinessPermission(req, res, businessId, 'hrm.payroll.edit');
    if (!authz.ok) return;

    const id = paramStr(req, 'id');
    const body = z
      .object({
        title: z.string().trim().min(2).max(200),
        contentHtml: z.string().trim().min(5).max(60000),
        expiryDate: dateSchema.optional().nullable(),
        fileReference: z.string().trim().max(255).optional().nullable(),
        notes: optRichText,
      })
      .parse(req.body);

    const [existing] = await db
      .select()
      .from(employeeDocuments)
      .where(and(eq(employeeDocuments.id, id), eq(employeeDocuments.businessId, businessId)))
      .limit(1);
    if (!existing) throw new HrmError('Employee document not found.', 404);
    if (existing.status !== 'DRAFT') {
      throw new HrmError('Only DRAFT documents can be edited. Issued/signed documents are immutable.', 409);
    }

    const cleanBody = sanitizeRichTextServer(body.contentHtml);
    if (!cleanBody) throw new HrmError('Document content cannot be empty.', 400);

    const [updated] = await db
      .update(employeeDocuments)
      .set({
        title: body.title,
        contentHtml: cleanBody,
        expiryDate: body.expiryDate ?? null,
        fileReference: body.fileReference ?? null,
        notes: body.notes ?? null,
        updatedAt: new Date(),
      })
      .where(eq(employeeDocuments.id, id))
      .returning();

    await writeAuditLog({
      businessId,
      userId: req.authUser!.id,
      userEmail: req.authUser!.email,
      module: 'hrm',
      entityType: 'employee_document',
      entityId: updated.id,
      action: 'EDIT',
      summary: `Updated draft HR document ${updated.documentNumber}`,
    });

    res.json({ document: updated });
  } catch (err) {
    handleError(res, err);
  }
});

router.post('/businesses/:businessId/hrm/documents/:id/status', async (req: AuthRequest, res: Response) => {
  try {
    const businessId = paramStr(req, 'businessId');
    const authz = await authorizeBusinessPermission(req, res, businessId, 'hrm.payroll.approve');
    if (!authz.ok) return;

    const id = paramStr(req, 'id');
    const body = z.object({ status: z.enum(['ISSUED', 'SIGNED', 'ARCHIVED']) }).parse(req.body);

    const updated = await db.transaction(async (tx) => {
      const [existing] = await tx
        .select()
        .from(employeeDocuments)
        .where(and(eq(employeeDocuments.id, id), eq(employeeDocuments.businessId, businessId)))
        .limit(1);
      if (!existing) throw new HrmError('Employee document not found.', 404);

      const allowed: Record<string, string[]> = {
        DRAFT: ['ISSUED', 'ARCHIVED'],
        ISSUED: ['SIGNED', 'ARCHIVED'],
        SIGNED: ['ARCHIVED'],
        ARCHIVED: [],
      };
      if (!(allowed[existing.status] ?? []).includes(body.status)) {
        throw new HrmError(`Cannot transition document from ${existing.status} to ${body.status}.`, 409);
      }

      const [row] = await tx
        .update(employeeDocuments)
        .set({
          status: body.status,
          signedAt: body.status === 'SIGNED' ? new Date() : existing.signedAt,
          updatedAt: new Date(),
        })
        .where(eq(employeeDocuments.id, id))
        .returning();

      await tx.insert(employeeHistoryEvents).values({
        businessId,
        employeeId: existing.employeeId,
        eventType: 'DOCUMENT',
        eventDate: new Date().toISOString().slice(0, 10),
        summary: `HR document ${existing.documentNumber} (${existing.title}) marked ${body.status}`,
        metadata: { documentId: existing.id, previousStatus: existing.status, status: body.status },
        createdBy: req.authUser!.id,
      });

      await writeAuditLog(
        {
          businessId,
          userId: req.authUser!.id,
          userEmail: req.authUser!.email,
          module: 'hrm',
          entityType: 'employee_document',
          entityId: existing.id,
          action: 'APPROVE',
          summary: `Transitioned HR document ${existing.documentNumber} to ${body.status}`,
          afterData: { status: body.status },
        },
        tx,
      );

      return row;
    });

    res.json({ document: updated });
  } catch (err) {
    handleError(res, err);
  }
});

export default router;
