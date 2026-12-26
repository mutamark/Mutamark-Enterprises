import Decimal from 'decimal.js';
import { and, desc, eq, gt, gte, lte, sql } from 'drizzle-orm';
import { db } from '../../db/index.ts';
import {
  attendanceRecords,
  businessSettings,
  chartOfAccounts,
  employeeContracts,
  employeeHistoryEvents,
  employeeLoans,
  employeeSalaryComponents,
  employees,
  leaveRequests,
  leaveTypes,
  payrollRunLines,
  payrollRuns,
  payrollSettings,
  salaryComponents,
} from '../../db/schema.ts';
import { writeAuditLog } from '../audit.ts';
import { ensureBusinessAccountingDefaults, postJournalEntry } from './accounting-engine.ts';
import { ensureHrDocumentTemplatesTx } from './hr-documents.ts';
import { nextDocumentNumber, nextUniqueMasterCode, type DbTx } from './sequence.ts';

Decimal.set({ precision: 28, rounding: Decimal.ROUND_HALF_UP });

export class HrmError extends Error {
  status: number;
  constructor(message: string, status = 400) {
    super(message);
    this.status = status;
  }
}

export interface PayeBracket {
  upTo: number | null;
  rate: number; // percentage e.g. 8, 20, 25, 30
  baseTax: number; // cumulative tax at the floor of this band
}

/**
 * Default configurable Tanzania Mainland monthly PAYE progressive bands (TZS).
 * Editable per business in payroll_settings — never hardcoded in transactions.
 */
export const DEFAULT_TZ_PAYE_BRACKETS: PayeBracket[] = [
  { upTo: 270000, rate: 0, baseTax: 0 },
  { upTo: 520000, rate: 8, baseTax: 0 },
  { upTo: 760000, rate: 20, baseTax: 20000 },
  { upTo: 1000000, rate: 25, baseTax: 68000 },
  { upTo: null, rate: 30, baseTax: 128000 },
];

export function calcProgressivePaye(taxableIncomeInput: string | number | Decimal, brackets: PayeBracket[]): string {
  const income = new Decimal(taxableIncomeInput || 0);
  if (income.lte(0) || brackets.length === 0) return '0.0000';

  let lowerBound = new Decimal(0);
  for (const band of brackets) {
    const rate = new Decimal(band.rate || 0).div(100);
    if (band.upTo === null || income.lte(band.upTo)) {
      const excess = Decimal.max(0, income.minus(lowerBound));
      const tax = new Decimal(band.baseTax || 0).plus(excess.mul(rate));
      return tax.toDecimalPlaces(4).toFixed(4);
    }
    lowerBound = new Decimal(band.upTo);
  }
  return '0.0000';
}

export interface PayslipCalcInput {
  basicSalary: string | number;
  allowances: Array<{ code: string; name: string; amount: string | number; taxable: boolean }>;
  deductions: Array<{ code: string; name: string; amount: string | number }>;
  overtimeHours: string | number;
  commissionPay: string | number;
  loanDeduction: string | number;
  settings: {
    payeBrackets: PayeBracket[];
    nssfEmployeeRate: string | number;
    nssfEmployerRate: string | number;
    sdlEmployerRate: string | number;
    wcfEmployerRate: string | number;
    deductNssfBeforePaye: boolean;
    overtimeMultiplier: string | number;
    standardMonthlyHours: string | number;
  };
}

/**
 * Pure Decimal calculation engine for a single employee monthly payslip.
 * Never uses floating-point math.
 */
export function calcEmployeePayslip(input: PayslipCalcInput) {
  const basic = new Decimal(input.basicSalary || 0).toDecimalPlaces(4);
  const otHours = new Decimal(input.overtimeHours || 0).toDecimalPlaces(2);
  const stdHours = new Decimal(input.settings.standardMonthlyHours || 195);
  const otMult = new Decimal(input.settings.overtimeMultiplier || 1.5);
  const overtimePay =
    otHours.gt(0) && stdHours.gt(0)
      ? basic.div(stdHours).mul(otMult).mul(otHours).toDecimalPlaces(4)
      : new Decimal(0);
  const commissionPay = new Decimal(input.commissionPay || 0).toDecimalPlaces(4);

  let allowancesTotal = new Decimal(0);
  let taxableAllowances = new Decimal(0);
  const normalizedAllowances = input.allowances.map((a) => {
    const amt = new Decimal(a.amount || 0).toDecimalPlaces(4);
    allowancesTotal = allowancesTotal.plus(amt);
    if (a.taxable) taxableAllowances = taxableAllowances.plus(amt);
    return { code: a.code, name: a.name, amount: amt.toFixed(4), taxable: a.taxable };
  });

  let otherDeductions = new Decimal(0);
  const normalizedDeductions = input.deductions.map((d) => {
    const amt = new Decimal(d.amount || 0).toDecimalPlaces(4);
    otherDeductions = otherDeductions.plus(amt);
    return { code: d.code, name: d.name, amount: amt.toFixed(4) };
  });

  const grossSalary = basic.plus(allowancesTotal).plus(overtimePay).plus(commissionPay).toDecimalPlaces(4);
  const nssfEmployee = grossSalary.mul(new Decimal(input.settings.nssfEmployeeRate || 0).div(100)).toDecimalPlaces(4);
  const nssfEmployer = grossSalary.mul(new Decimal(input.settings.nssfEmployerRate || 0).div(100)).toDecimalPlaces(4);
  const sdlEmployer = grossSalary.mul(new Decimal(input.settings.sdlEmployerRate || 0).div(100)).toDecimalPlaces(4);
  const wcfEmployer = grossSalary.mul(new Decimal(input.settings.wcfEmployerRate || 0).div(100)).toDecimalPlaces(4);

  const taxableGross = basic.plus(taxableAllowances).plus(overtimePay).plus(commissionPay);
  const taxableIncome = Decimal.max(
    0,
    input.settings.deductNssfBeforePaye ? taxableGross.minus(nssfEmployee) : taxableGross,
  ).toDecimalPlaces(4);
  const payeTax = new Decimal(calcProgressivePaye(taxableIncome, input.settings.payeBrackets));

  const maxRecoverable = Decimal.max(0, grossSalary.minus(nssfEmployee).minus(payeTax).minus(otherDeductions));
  const loanDeduction = Decimal.min(new Decimal(input.loanDeduction || 0), maxRecoverable).toDecimalPlaces(4);
  const netSalary = grossSalary
    .minus(nssfEmployee)
    .minus(payeTax)
    .minus(otherDeductions)
    .minus(loanDeduction)
    .toDecimalPlaces(4);

  const employerCost = grossSalary.plus(nssfEmployer).plus(sdlEmployer).plus(wcfEmployer).toDecimalPlaces(4);

  return {
    basicSalary: basic.toFixed(4),
    allowancesTotal: allowancesTotal.toFixed(4),
    overtimeHours: otHours.toFixed(2),
    overtimePay: overtimePay.toFixed(4),
    commissionPay: commissionPay.toFixed(4),
    grossSalary: grossSalary.toFixed(4),
    nssfEmployee: nssfEmployee.toFixed(4),
    taxableIncome: taxableIncome.toFixed(4),
    payeTax: payeTax.toFixed(4),
    otherDeductions: otherDeductions.toFixed(4),
    loanDeduction: loanDeduction.toFixed(4),
    netSalary: netSalary.toFixed(4),
    nssfEmployer: nssfEmployer.toFixed(4),
    sdlEmployer: sdlEmployer.toFixed(4),
    wcfEmployer: wcfEmployer.toFixed(4),
    employerCost: employerCost.toFixed(4),
    allowances: normalizedAllowances,
    deductions: normalizedDeductions,
  };
}

async function getAccountByCode(tx: DbTx, businessId: string, code: string) {
  const [acc] = await tx
    .select()
    .from(chartOfAccounts)
    .where(and(eq(chartOfAccounts.businessId, businessId), eq(chartOfAccounts.code, code)))
    .limit(1);
  if (!acc) throw new HrmError(`Required GL account ${code} is missing.`, 409);
  return acc;
}

const DEFAULT_LEAVE_TYPES = [
  { code: 'ANNUAL', name: 'Annual Leave', annualDays: 28, isPaid: true, description: 'Statutory annual paid leave (28 consecutive days).' },
  { code: 'SICK', name: 'Sick Leave', annualDays: 126, isPaid: true, description: 'Medical / sick leave with doctor certificate.' },
  { code: 'MATERNITY', name: 'Maternity Leave', annualDays: 84, isPaid: true, description: 'Paid maternity leave.' },
  { code: 'PATERNITY', name: 'Paternity Leave', annualDays: 3, isPaid: true, description: 'Paid paternity leave.' },
  { code: 'COMPASSIONATE', name: 'Compassionate Leave', annualDays: 4, isPaid: true, description: 'Bereavement / urgent family leave.' },
  { code: 'UNPAID', name: 'Unpaid Leave', annualDays: 0, isPaid: false, description: 'Approved leave without pay.' },
];

const DEFAULT_SALARY_COMPONENTS = [
  { code: 'HOUSING', name: 'Housing Allowance', componentType: 'ALLOWANCE', calculationType: 'FIXED', defaultValue: '0.0000', isTaxable: true, description: 'Monthly housing support allowance.' },
  { code: 'TRANSPORT', name: 'Transport Allowance', componentType: 'ALLOWANCE', calculationType: 'FIXED', defaultValue: '0.0000', isTaxable: true, description: 'Daily commute / transport allowance.' },
  { code: 'MEAL', name: 'Meal Allowance', componentType: 'ALLOWANCE', calculationType: 'FIXED', defaultValue: '0.0000', isTaxable: true, description: 'Monthly lunch / meal allowance.' },
  { code: 'AIRTIME', name: 'Airtime / Responsibility', componentType: 'ALLOWANCE', calculationType: 'FIXED', defaultValue: '0.0000', isTaxable: true, description: 'Communication and role allowance.' },
  { code: 'MEDICAL', name: 'Medical / NHIF Contribution', componentType: 'DEDUCTION', calculationType: 'PERCENT_OF_BASIC', defaultValue: '3.0000', isTaxable: false, description: 'Optional employee health insurance deduction.' },
  { code: 'UNION', name: 'Trade Union / Staff Welfare', componentType: 'DEDUCTION', calculationType: 'FIXED', defaultValue: '0.0000', isTaxable: false, description: 'Monthly staff welfare or union contribution.' },
];

export async function ensurePhase6Defaults(businessId: string): Promise<void> {
  await db.transaction(async (tx) => {
    await ensurePhase6DefaultsTx(tx, businessId);
  });
}

export async function ensurePhase6DefaultsTx(tx: DbTx, businessId: string): Promise<void> {
  await ensureBusinessAccountingDefaults(tx, businessId);

  // Ensure dedicated 1150 Staff Loans & Advances asset account exists
  await tx
    .insert(chartOfAccounts)
    .values({
      businessId,
      code: '1150',
      name: 'Staff Loans & Advances',
      accountType: 'ASSET',
      subType: 'AR',
      normalBalance: 'DEBIT',
      isControlAccount: true,
      isSystemAccount: true,
      isActive: true,
      description: 'Recoverable salary advances and loans issued to employees.',
    })
    .onConflictDoNothing();

  // Seed default Tanzania payroll statutory settings
  await tx
    .insert(payrollSettings)
    .values({
      businessId,
      payeBracketsJson: DEFAULT_TZ_PAYE_BRACKETS,
      nssfEmployeeRate: '10.0000',
      nssfEmployerRate: '10.0000',
      sdlEmployerRate: '3.5000',
      wcfEmployerRate: '0.5000',
      deductNssfBeforePaye: true,
      overtimeMultiplier: '1.5000',
      standardMonthlyHours: '195.00',
    })
    .onConflictDoNothing();

  const existingLeaves = await tx
    .select({ code: leaveTypes.code })
    .from(leaveTypes)
    .where(eq(leaveTypes.businessId, businessId));
  if (existingLeaves.length === 0) {
    await tx
      .insert(leaveTypes)
      .values(DEFAULT_LEAVE_TYPES.map((lt) => ({ businessId, ...lt })))
      .onConflictDoNothing();
  }

  const existingComps = await tx
    .select({ code: salaryComponents.code })
    .from(salaryComponents)
    .where(eq(salaryComponents.businessId, businessId));
  if (existingComps.length === 0) {
    await tx
      .insert(salaryComponents)
      .values(DEFAULT_SALARY_COMPONENTS.map((c) => ({ businessId, ...c })))
      .onConflictDoNothing();
  }

  await ensureHrDocumentTemplatesTx(tx, businessId);
}

export async function createEmployee(params: {
  businessId: string;
  branchId?: string | null;
  departmentId?: string | null;
  positionId?: string | null;
  firstName: string;
  lastName: string;
  email?: string | null;
  phone?: string | null;
  nationalId?: string | null;
  tinNumber?: string | null;
  socialSecurityNumber?: string | null;
  employmentType: string;
  hireDate: string;
  contractEndDate?: string | null;
  baseSalary: string | number;
  payFrequency?: string;
  paymentMethod?: string;
  bankName?: string | null;
  bankAccountNumber?: string | null;
  mobileMoneyNumber?: string | null;
  emergencyContactName?: string | null;
  emergencyContactPhone?: string | null;
  notes?: string | null;
  actorUserId: string;
  actorEmail: string;
}) {
  const baseSalary = new Decimal(params.baseSalary || 0).toDecimalPlaces(4);
  if (baseSalary.lt(0)) throw new HrmError('Base salary cannot be negative.');

  return db.transaction(async (tx) => {
    await ensurePhase6DefaultsTx(tx, params.businessId);

    const employeeCode = await nextUniqueMasterCode(
      tx,
      params.businessId,
      'EMPLOYEE',
      'EMP-',
      'Employee Code',
      { padding: 4, includeYear: false, resetFrequency: 'NEVER' },
      async (candidate) => {
        const [found] = await tx
          .select({ id: employees.id })
          .from(employees)
          .where(and(eq(employees.businessId, params.businessId), eq(employees.employeeCode, candidate)))
          .limit(1);
        return Boolean(found);
      },
    );

    const fullName = `${params.firstName.trim()} ${params.lastName.trim()}`.trim();
    const [emp] = await tx
      .insert(employees)
      .values({
        businessId: params.businessId,
        branchId: params.branchId ?? null,
        departmentId: params.departmentId ?? null,
        positionId: params.positionId ?? null,
        employeeCode,
        firstName: params.firstName.trim(),
        lastName: params.lastName.trim(),
        fullName,
        email: params.email ?? null,
        phone: params.phone ?? null,
        nationalId: params.nationalId ?? null,
        tinNumber: params.tinNumber ?? null,
        socialSecurityNumber: params.socialSecurityNumber ?? null,
        employmentType: params.employmentType,
        hireDate: params.hireDate,
        contractEndDate: params.contractEndDate ?? null,
        baseSalary: baseSalary.toFixed(4),
        payFrequency: params.payFrequency ?? 'MONTHLY',
        paymentMethod: params.paymentMethod ?? 'BANK_TRANSFER',
        bankName: params.bankName ?? null,
        bankAccountNumber: params.bankAccountNumber ?? null,
        mobileMoneyNumber: params.mobileMoneyNumber ?? null,
        emergencyContactName: params.emergencyContactName ?? null,
        emergencyContactPhone: params.emergencyContactPhone ?? null,
        status: 'ACTIVE',
        notes: params.notes ?? null,
        createdBy: params.actorUserId,
      })
      .returning();

    const contractNumber = await nextDocumentNumber(tx, params.businessId, 'EMP_CONTRACT', 'CTR-', 'Employment Contract');
    await tx.insert(employeeContracts).values({
      businessId: params.businessId,
      employeeId: emp.id,
      contractNumber,
      contractType: params.employmentType,
      startDate: params.hireDate,
      endDate: params.contractEndDate ?? null,
      baseSalary: baseSalary.toFixed(4),
      status: 'ACTIVE',
      createdBy: params.actorUserId,
    });

    await tx.insert(employeeHistoryEvents).values({
      businessId: params.businessId,
      employeeId: emp.id,
      eventType: 'HIRED',
      eventDate: params.hireDate,
      summary: `Hired as ${params.employmentType} employee (${employeeCode}) with base salary ${baseSalary.toFixed(2)}.`,
      createdBy: params.actorUserId,
    });

    await writeAuditLog(
      {
        businessId: params.businessId,
        branchId: params.branchId ?? null,
        userId: params.actorUserId,
        userEmail: params.actorEmail,
        module: 'hrm',
        entityType: 'employee',
        entityId: emp.id,
        action: 'CREATE',
        summary: `Registered employee ${employeeCode} — ${fullName}`,
        afterData: { employeeCode, fullName, baseSalary: baseSalary.toFixed(4) },
      },
      tx,
    );

    return emp;
  });
}

export async function decideLeaveRequest(params: {
  businessId: string;
  leaveRequestId: string;
  decision: 'APPROVE' | 'REJECT';
  reviewNotes?: string | null;
  actorUserId: string;
  actorEmail: string;
}) {
  return db.transaction(async (tx) => {
    const [req] = await tx
      .select()
      .from(leaveRequests)
      .where(and(eq(leaveRequests.id, params.leaveRequestId), eq(leaveRequests.businessId, params.businessId)))
      .limit(1);
    if (!req) throw new HrmError('Leave request not found.', 404);
    if (req.status !== 'PENDING') {
      throw new HrmError(`Leave request ${req.requestNumber} is already ${req.status}.`, 409);
    }

    const nextStatus = params.decision === 'APPROVE' ? 'APPROVED' : 'REJECTED';
    const [updated] = await tx
      .update(leaveRequests)
      .set({
        status: nextStatus,
        reviewNotes: params.reviewNotes ?? null,
        reviewedBy: params.actorUserId,
        reviewedAt: new Date(),
      })
      .where(eq(leaveRequests.id, req.id))
      .returning();

    await writeAuditLog(
      {
        businessId: params.businessId,
        userId: params.actorUserId,
        userEmail: params.actorEmail,
        module: 'hrm',
        entityType: 'leave_request',
        entityId: req.id,
        action: params.decision === 'APPROVE' ? 'APPROVE' : 'REJECT',
        summary: `${params.decision === 'APPROVE' ? 'Approved' : 'Rejected'} leave request ${req.requestNumber}`,
      },
      tx,
    );

    return updated;
  });
}

export async function disburseEmployeeLoan(params: {
  businessId: string;
  loanId: string;
  paidFromAccountId: string;
  disbursedDate: string;
  actorUserId: string;
  actorEmail: string;
}) {
  return db.transaction(async (tx) => {
    await ensurePhase6DefaultsTx(tx, params.businessId);
    const [loan] = await tx
      .select()
      .from(employeeLoans)
      .where(and(eq(employeeLoans.id, params.loanId), eq(employeeLoans.businessId, params.businessId)))
      .limit(1);
    if (!loan) throw new HrmError('Loan / advance record not found.', 404);
    if (!['PENDING', 'APPROVED'].includes(loan.status)) {
      throw new HrmError(`Loan ${loan.loanNumber} is ${loan.status} and cannot be disbursed.`, 409);
    }

    const [settings] = await tx
      .select({ enforceMakerChecker: businessSettings.enforceMakerChecker })
      .from(businessSettings)
      .where(eq(businessSettings.businessId, params.businessId))
      .limit(1);
    if (settings?.enforceMakerChecker && loan.requestedBy === params.actorUserId) {
      throw new HrmError('Maker-checker policy: another authorized officer must approve/disburse this loan.', 403);
    }

    const [emp] = await tx
      .select({ fullName: employees.fullName, employeeCode: employees.employeeCode })
      .from(employees)
      .where(eq(employees.id, loan.employeeId))
      .limit(1);
    const staffLoanAcc = await getAccountByCode(tx, params.businessId, '1150');
    const principal = new Decimal(loan.principalAmount);

    const je = await postJournalEntry(tx, {
      businessId: params.businessId,
      entryDate: params.disbursedDate,
      sourceModule: 'PAYROLL',
      sourceType: 'STAFF_LOAN_DISBURSE',
      sourceId: loan.id,
      reference: loan.loanNumber,
      description: `${loan.loanType} disbursement ${loan.loanNumber} to ${emp?.fullName ?? 'Employee'}`,
      idempotencyKey: `emp-loan-disb-${loan.id}`,
      actorUserId: params.actorUserId,
      actorEmail: params.actorEmail,
      lines: [
        { accountId: staffLoanAcc.id, description: `Staff ${loan.loanType.toLowerCase()} ${loan.loanNumber}`, debit: principal, credit: 0 },
        { accountId: params.paidFromAccountId, description: `Disburse ${loan.loanNumber}`, debit: 0, credit: principal },
      ],
    });

    const [updated] = await tx
      .update(employeeLoans)
      .set({
        status: 'DISBURSED',
        disbursedDate: params.disbursedDate,
        paidFromAccountId: params.paidFromAccountId,
        disbursementJournalId: je.id,
        approvedBy: params.actorUserId,
        updatedAt: new Date(),
      })
      .where(eq(employeeLoans.id, loan.id))
      .returning();

    await tx.insert(employeeHistoryEvents).values({
      businessId: params.businessId,
      employeeId: loan.employeeId,
      eventType: 'LOAN',
      eventDate: params.disbursedDate,
      summary: `Disbursed ${loan.loanType} ${loan.loanNumber}: ${principal.toFixed(2)} (monthly deduction ${loan.monthlyDeduction}).`,
      createdBy: params.actorUserId,
    });

    await writeAuditLog(
      {
        businessId: params.businessId,
        userId: params.actorUserId,
        userEmail: params.actorEmail,
        module: 'hrm',
        entityType: 'employee_loan',
        entityId: loan.id,
        action: 'PAY',
        summary: `Disbursed ${loan.loanType} ${loan.loanNumber} (${principal.toFixed(2)})`,
        afterData: { journalEntryId: je.id, status: 'DISBURSED' },
      },
      tx,
    );

    return { loan: updated, journalEntry: je };
  });
}

export async function generatePayrollRun(params: {
  businessId: string;
  periodYear: number;
  periodMonth: number;
  payDate: string;
  notes?: string | null;
  commissionsByEmployeeId?: Record<string, string | number>;
  actorUserId: string;
  actorEmail: string;
}) {
  return db.transaction(async (tx) => {
    await ensurePhase6DefaultsTx(tx, params.businessId);

    const periodStart = `${params.periodYear}-${String(params.periodMonth).padStart(2, '0')}-01`;
    const lastDay = new Date(Date.UTC(params.periodYear, params.periodMonth, 0)).getUTCDate();
    const periodEnd = `${params.periodYear}-${String(params.periodMonth).padStart(2, '0')}-${String(lastDay).padStart(2, '0')}`;

    const [pSettings] = await tx
      .select()
      .from(payrollSettings)
      .where(eq(payrollSettings.businessId, params.businessId))
      .limit(1);
    if (!pSettings) throw new HrmError('Payroll statutory settings are missing.', 409);

    const activeEmployees = await tx
      .select()
      .from(employees)
      .where(and(eq(employees.businessId, params.businessId), eq(employees.status, 'ACTIVE')));
    if (activeEmployees.length === 0) {
      throw new HrmError('No active employees found to generate payroll for.');
    }

    const empComponents = await tx
      .select({
        employeeId: employeeSalaryComponents.employeeId,
        overrideValue: employeeSalaryComponents.overrideValue,
        code: salaryComponents.code,
        name: salaryComponents.name,
        componentType: salaryComponents.componentType,
        calculationType: salaryComponents.calculationType,
        isTaxable: salaryComponents.isTaxable,
      })
      .from(employeeSalaryComponents)
      .innerJoin(salaryComponents, eq(salaryComponents.id, employeeSalaryComponents.componentId))
      .where(and(eq(employeeSalaryComponents.businessId, params.businessId), eq(employeeSalaryComponents.isActive, true)));

    const attRows = await tx
      .select({
        employeeId: attendanceRecords.employeeId,
        overtimeHours: attendanceRecords.overtimeHours,
      })
      .from(attendanceRecords)
      .where(
        and(
          eq(attendanceRecords.businessId, params.businessId),
          gte(attendanceRecords.attendanceDate, periodStart),
          lte(attendanceRecords.attendanceDate, periodEnd),
        ),
      );

    const otByEmp = new Map<string, Decimal>();
    for (const a of attRows) {
      const prev = otByEmp.get(a.employeeId) ?? new Decimal(0);
      otByEmp.set(a.employeeId, prev.plus(new Decimal(a.overtimeHours || 0)));
    }

    const activeLoans = await tx
      .select()
      .from(employeeLoans)
      .where(
        and(
          eq(employeeLoans.businessId, params.businessId),
          eq(employeeLoans.status, 'DISBURSED'),
          gt(employeeLoans.balanceRemaining, '0.0000'),
        ),
      );

    const runNumber = await nextDocumentNumber(tx, params.businessId, 'PAYROLL_RUN', 'PRUN-', 'Payroll Run');

    const [run] = await tx
      .insert(payrollRuns)
      .values({
        businessId: params.businessId,
        runNumber,
        periodYear: params.periodYear,
        periodMonth: params.periodMonth,
        periodStart,
        periodEnd,
        payDate: params.payDate,
        status: 'DRAFT',
        notes: params.notes ?? null,
        preparedBy: params.actorUserId,
      })
      .returning();

    let totalBasic = new Decimal(0);
    let totalAllowances = new Decimal(0);
    let totalOvertime = new Decimal(0);
    let totalCommissions = new Decimal(0);
    let totalGross = new Decimal(0);
    let totalNssfEmp = new Decimal(0);
    let totalPaye = new Decimal(0);
    let totalOtherDed = new Decimal(0);
    let totalLoanDed = new Decimal(0);
    let totalNet = new Decimal(0);
    let totalNssfEr = new Decimal(0);
    let totalSdlEr = new Decimal(0);
    let totalWcfEr = new Decimal(0);
    let totalEmployerCost = new Decimal(0);

    for (const emp of activeEmployees) {
      const basic = new Decimal(emp.baseSalary || 0);
      const myComps = empComponents.filter((c) => c.employeeId === emp.id);
      const allowances = myComps
        .filter((c) => c.componentType === 'ALLOWANCE')
        .map((c) => ({
          code: c.code,
          name: c.name,
          amount:
            c.calculationType === 'PERCENT_OF_BASIC'
              ? basic.mul(new Decimal(c.overrideValue).div(100)).toDecimalPlaces(4).toFixed(4)
              : new Decimal(c.overrideValue).toFixed(4),
          taxable: c.isTaxable,
        }));
      const deductions = myComps
        .filter((c) => c.componentType === 'DEDUCTION')
        .map((c) => ({
          code: c.code,
          name: c.name,
          amount:
            c.calculationType === 'PERCENT_OF_BASIC'
              ? basic.mul(new Decimal(c.overrideValue).div(100)).toDecimalPlaces(4).toFixed(4)
              : new Decimal(c.overrideValue).toFixed(4),
        }));

      const myLoans = activeLoans.filter((l) => l.employeeId === emp.id);
      const plannedLoanSum = myLoans.reduce(
        (acc, l) => acc.plus(Decimal.min(new Decimal(l.monthlyDeduction), new Decimal(l.balanceRemaining))),
        new Decimal(0),
      );

      const commissionVal = params.commissionsByEmployeeId?.[emp.id] ?? 0;
      const calc = calcEmployeePayslip({
        basicSalary: basic.toString(),
        allowances,
        deductions,
        overtimeHours: (otByEmp.get(emp.id) ?? new Decimal(0)).toString(),
        commissionPay: commissionVal,
        loanDeduction: plannedLoanSum.toString(),
        settings: {
          payeBrackets: pSettings.payeBracketsJson,
          nssfEmployeeRate: pSettings.nssfEmployeeRate,
          nssfEmployerRate: pSettings.nssfEmployerRate,
          sdlEmployerRate: pSettings.sdlEmployerRate,
          wcfEmployerRate: pSettings.wcfEmployerRate,
          deductNssfBeforePaye: pSettings.deductNssfBeforePaye,
          overtimeMultiplier: pSettings.overtimeMultiplier,
          standardMonthlyHours: pSettings.standardMonthlyHours,
        },
      });

      // Allocate actual recovered loan amount across employee loans
      let remainingLoanBudget = new Decimal(calc.loanDeduction);
      const loanBreakdown: Array<{ loanId: string; loanNumber: string; amount: string }> = [];
      for (const l of myLoans) {
        if (remainingLoanBudget.lte(0)) break;
        const cap = Decimal.min(new Decimal(l.monthlyDeduction), new Decimal(l.balanceRemaining));
        const take = Decimal.min(cap, remainingLoanBudget).toDecimalPlaces(4);
        if (take.gt(0)) {
          loanBreakdown.push({ loanId: l.id, loanNumber: l.loanNumber, amount: take.toFixed(4) });
          remainingLoanBudget = remainingLoanBudget.minus(take);
        }
      }

      const payslipNumber = await nextDocumentNumber(tx, params.businessId, 'PAYSLIP', 'PAY-', 'Payroll Payslip');

      await tx.insert(payrollRunLines).values({
        payrollRunId: run.id,
        businessId: params.businessId,
        employeeId: emp.id,
        payslipNumber,
        employeeCode: emp.employeeCode,
        employeeName: emp.fullName,
        basicSalary: calc.basicSalary,
        allowancesTotal: calc.allowancesTotal,
        overtimeHours: calc.overtimeHours,
        overtimePay: calc.overtimePay,
        commissionPay: calc.commissionPay,
        grossSalary: calc.grossSalary,
        nssfEmployee: calc.nssfEmployee,
        taxableIncome: calc.taxableIncome,
        payeTax: calc.payeTax,
        otherDeductions: calc.otherDeductions,
        loanDeduction: calc.loanDeduction,
        netSalary: calc.netSalary,
        nssfEmployer: calc.nssfEmployer,
        sdlEmployer: calc.sdlEmployer,
        wcfEmployer: calc.wcfEmployer,
        breakdownJson: {
          allowances: calc.allowances,
          deductions: calc.deductions,
          loans: loanBreakdown,
        },
      });

      totalBasic = totalBasic.plus(calc.basicSalary);
      totalAllowances = totalAllowances.plus(calc.allowancesTotal);
      totalOvertime = totalOvertime.plus(calc.overtimePay);
      totalCommissions = totalCommissions.plus(calc.commissionPay);
      totalGross = totalGross.plus(calc.grossSalary);
      totalNssfEmp = totalNssfEmp.plus(calc.nssfEmployee);
      totalPaye = totalPaye.plus(calc.payeTax);
      totalOtherDed = totalOtherDed.plus(calc.otherDeductions);
      totalLoanDed = totalLoanDed.plus(calc.loanDeduction);
      totalNet = totalNet.plus(calc.netSalary);
      totalNssfEr = totalNssfEr.plus(calc.nssfEmployer);
      totalSdlEr = totalSdlEr.plus(calc.sdlEmployer);
      totalWcfEr = totalWcfEr.plus(calc.wcfEmployer);
      totalEmployerCost = totalEmployerCost.plus(calc.employerCost);
    }

    const [updatedRun] = await tx
      .update(payrollRuns)
      .set({
        employeeCount: activeEmployees.length,
        totalBasic: totalBasic.toFixed(4),
        totalAllowances: totalAllowances.toFixed(4),
        totalOvertime: totalOvertime.toFixed(4),
        totalCommissions: totalCommissions.toFixed(4),
        totalGross: totalGross.toFixed(4),
        totalNssfEmployee: totalNssfEmp.toFixed(4),
        totalPaye: totalPaye.toFixed(4),
        totalOtherDeductions: totalOtherDed.toFixed(4),
        totalLoanDeductions: totalLoanDed.toFixed(4),
        totalNet: totalNet.toFixed(4),
        totalNssfEmployer: totalNssfEr.toFixed(4),
        totalSdlEmployer: totalSdlEr.toFixed(4),
        totalWcfEmployer: totalWcfEr.toFixed(4),
        totalEmployerCost: totalEmployerCost.toFixed(4),
      })
      .where(eq(payrollRuns.id, run.id))
      .returning();

    await writeAuditLog(
      {
        businessId: params.businessId,
        userId: params.actorUserId,
        userEmail: params.actorEmail,
        module: 'hrm',
        entityType: 'payroll_run',
        entityId: run.id,
        action: 'CREATE',
        summary: `Generated draft payroll run ${runNumber} for ${params.periodYear}-${String(params.periodMonth).padStart(2, '0')} (${activeEmployees.length} staff, Net ${totalNet.toFixed(2)})`,
        afterData: { runNumber, employeeCount: activeEmployees.length, totalGross: totalGross.toFixed(4), totalNet: totalNet.toFixed(4) },
      },
      tx,
    );

    return updatedRun;
  });
}

export async function approvePayrollRun(params: {
  businessId: string;
  payrollRunId: string;
  actorUserId: string;
  actorEmail: string;
}) {
  return db.transaction(async (tx) => {
    await ensurePhase6DefaultsTx(tx, params.businessId);
    const [run] = await tx
      .select()
      .from(payrollRuns)
      .where(and(eq(payrollRuns.id, params.payrollRunId), eq(payrollRuns.businessId, params.businessId)))
      .limit(1);
    if (!run) throw new HrmError('Payroll run not found.', 404);
    if (run.status !== 'DRAFT') throw new HrmError(`Payroll run ${run.runNumber} is already ${run.status}.`, 409);

    const [settings] = await tx
      .select({ enforceMakerChecker: businessSettings.enforceMakerChecker })
      .from(businessSettings)
      .where(eq(businessSettings.businessId, params.businessId))
      .limit(1);
    if (settings?.enforceMakerChecker && run.preparedBy === params.actorUserId) {
      throw new HrmError('Maker-checker policy: a different authorized officer must approve this payroll run.', 403);
    }

    const lines = await tx.select().from(payrollRunLines).where(eq(payrollRunLines.payrollRunId, run.id));
    if (lines.length === 0) throw new HrmError('Payroll run contains no payslips.', 409);

    const salExpAcc = await getAccountByCode(tx, params.businessId, '6100');
    const statPayAcc = await getAccountByCode(tx, params.businessId, '2200');
    const totalLoanDed = new Decimal(run.totalLoanDeductions);
    const totalEmployerCost = new Decimal(run.totalEmployerCost);
    const totalPayable = totalEmployerCost.minus(totalLoanDed).toDecimalPlaces(4);

    const journalLines: Array<{ accountId: string; description: string; debit: Decimal | number; credit: Decimal | number }> = [
      {
        accountId: salExpAcc.id,
        description: `Salaries, wages & employer statutory (${run.runNumber})`,
        debit: totalEmployerCost,
        credit: 0,
      },
      {
        accountId: statPayAcc.id,
        description: `Net salaries, PAYE, NSSF, SDL & WCF payable (${run.runNumber})`,
        debit: 0,
        credit: totalPayable,
      },
    ];
    if (totalLoanDed.gt(0)) {
      const loanAcc = await getAccountByCode(tx, params.businessId, '1150');
      journalLines.push({
        accountId: loanAcc.id,
        description: `Payroll loan & advance recoveries (${run.runNumber})`,
        debit: 0,
        credit: totalLoanDed,
      });
    }

    const je = await postJournalEntry(tx, {
      businessId: params.businessId,
      entryDate: run.periodEnd,
      sourceModule: 'PAYROLL',
      sourceType: 'PAYROLL_ACCRUAL',
      sourceId: run.id,
      reference: run.runNumber,
      description: `Payroll accrual ${run.runNumber} (${run.periodYear}-${String(run.periodMonth).padStart(2, '0')})`,
      idempotencyKey: `payroll-accrual-${run.id}`,
      actorUserId: params.actorUserId,
      actorEmail: params.actorEmail,
      lines: journalLines,
    });

    // Apply loan recoveries atomically
    for (const line of lines) {
      const loanItems = line.breakdownJson?.loans ?? [];
      for (const li of loanItems) {
        const [loan] = await tx
          .select()
          .from(employeeLoans)
          .where(and(eq(employeeLoans.id, li.loanId), eq(employeeLoans.businessId, params.businessId)))
          .limit(1);
        if (!loan) continue;
        const nextBal = Decimal.max(0, new Decimal(loan.balanceRemaining).minus(li.amount)).toDecimalPlaces(4);
        await tx
          .update(employeeLoans)
          .set({
            balanceRemaining: nextBal.toFixed(4),
            status: nextBal.eq(0) ? 'REPAID' : loan.status,
            updatedAt: new Date(),
          })
          .where(eq(employeeLoans.id, loan.id));
      }

      await tx.insert(employeeHistoryEvents).values({
        businessId: params.businessId,
        employeeId: line.employeeId,
        eventType: 'PAYROLL',
        eventDate: run.periodEnd,
        summary: `Payslip ${line.payslipNumber} approved: Gross ${line.grossSalary}, Net ${line.netSalary}.`,
        createdBy: params.actorUserId,
      });
    }

    const [updated] = await tx
      .update(payrollRuns)
      .set({
        status: 'APPROVED',
        accrualJournalEntryId: je.id,
        approvedBy: params.actorUserId,
        approvedAt: new Date(),
      })
      .where(eq(payrollRuns.id, run.id))
      .returning();

    await writeAuditLog(
      {
        businessId: params.businessId,
        userId: params.actorUserId,
        userEmail: params.actorEmail,
        module: 'hrm',
        entityType: 'payroll_run',
        entityId: run.id,
        action: 'APPROVE',
        summary: `Approved payroll run ${run.runNumber} and posted accrual journal ${je.entryNumber}`,
        afterData: { status: 'APPROVED', accrualJournalEntryId: je.id },
      },
      tx,
    );

    return { payrollRun: updated, journalEntry: je };
  });
}

export async function payPayrollRun(params: {
  businessId: string;
  payrollRunId: string;
  paidFromAccountId: string;
  paymentDate: string;
  paymentReference: string;
  actorUserId: string;
  actorEmail: string;
}) {
  return db.transaction(async (tx) => {
    const [run] = await tx
      .select()
      .from(payrollRuns)
      .where(and(eq(payrollRuns.id, params.payrollRunId), eq(payrollRuns.businessId, params.businessId)))
      .limit(1);
    if (!run) throw new HrmError('Payroll run not found.', 404);
    if (run.status !== 'APPROVED') {
      throw new HrmError(`Payroll run ${run.runNumber} must be APPROVED before disbursement (currently ${run.status}).`, 409);
    }

    const statPayAcc = await getAccountByCode(tx, params.businessId, '2200');
    const totalNet = new Decimal(run.totalNet);

    const je = await postJournalEntry(tx, {
      businessId: params.businessId,
      entryDate: params.paymentDate,
      sourceModule: 'PAYROLL',
      sourceType: 'PAYROLL_DISBURSEMENT',
      sourceId: run.id,
      reference: params.paymentReference,
      description: `Net salary disbursement ${run.runNumber} (Ref: ${params.paymentReference})`,
      idempotencyKey: `payroll-pay-${run.id}`,
      actorUserId: params.actorUserId,
      actorEmail: params.actorEmail,
      lines: [
        { accountId: statPayAcc.id, description: `Settle net salaries (${run.runNumber})`, debit: totalNet, credit: 0 },
        { accountId: params.paidFromAccountId, description: `Salary bank/cash payout (${run.runNumber})`, debit: 0, credit: totalNet },
      ],
    });

    const [updated] = await tx
      .update(payrollRuns)
      .set({
        status: 'PAID',
        paymentJournalEntryId: je.id,
        paidAt: new Date(),
      })
      .where(eq(payrollRuns.id, run.id))
      .returning();

    await writeAuditLog(
      {
        businessId: params.businessId,
        userId: params.actorUserId,
        userEmail: params.actorEmail,
        module: 'hrm',
        entityType: 'payroll_run',
        entityId: run.id,
        action: 'PAY',
        summary: `Disbursed net salaries for ${run.runNumber} (${totalNet.toFixed(2)}) via journal ${je.entryNumber}`,
        afterData: { status: 'PAID', paymentJournalEntryId: je.id },
      },
      tx,
    );

    return { payrollRun: updated, journalEntry: je };
  });
}

export { desc, sql };
