import { useCallback, useEffect, useState } from 'react';
import { Banknote, Check, Download, Eye, Plus, Printer, X } from 'lucide-react';
import { apiRequest, exportToCsv, formatMoney } from '../../lib/api.ts';
import {
  Button,
  EmptyState,
  Field,
  Input,
  SectionHeader,
  SkeletonRows,
  StatusText,
} from '../ui/Primitives.tsx';
import {
  AttendanceModal,
  DisburseLoanModal,
  EmployeeDetailModal,
  GeneratePayrollModal,
  NewEmployeeModal,
  NewLeaveModal,
  NewLoanModal,
  NewPositionModal,
  NewSalaryComponentModal,
  PayPayrollModal,
  PayslipPrintModal,
} from './hrm/HrmModals.tsx';
import { HrDocumentsPanel } from './hrm/HrDocumentsPanel.tsx';
import type {
  AttendanceRecordItem,
  EmployeeItem,
  EmployeeLoanItem,
  HrmSummary,
  JobPositionItem,
  LeaveRequestItem,
  LeaveTypeItem,
  PayrollRunItem,
  PayrollSettingsData,
  PayslipItem,
  SalaryComponentItem,
  SimpleBankOption,
  SimpleDepartmentOption,
} from './hrm/HrmTypes.ts';

type HrmTab = 'employees' | 'documents' | 'attendance' | 'leave' | 'loans' | 'payroll' | 'settings';

export function HrmView({
  businessId,
  currency,
  canCreate,
  canEdit,
  canApprove,
  canPay,
  canDelete = false,
  onNotify,
}: {
  businessId: string;
  currency: string;
  canCreate: boolean;
  canEdit: boolean;
  canApprove: boolean;
  canPay: boolean;
  canDelete?: boolean;
  onNotify: (t: 'success' | 'error', m: string) => void;
}) {
  const [tab, setTab] = useState<HrmTab>('employees');
  const [loading, setLoading] = useState(true);

  const [summary, setSummary] = useState<HrmSummary | null>(null);
  const [employees, setEmployees] = useState<EmployeeItem[]>([]);
  const [positions, setPositions] = useState<JobPositionItem[]>([]);
  const [departments, setDepartments] = useState<SimpleDepartmentOption[]>([]);
  const [bankAccounts, setBankAccounts] = useState<SimpleBankOption[]>([]);
  const [salaryComponents, setSalaryComponents] = useState<SalaryComponentItem[]>([]);
  const [leaveTypes, setLeaveTypes] = useState<LeaveTypeItem[]>([]);
  const [payrollSettings, setPayrollSettings] = useState<PayrollSettingsData | null>(null);

  const [attendanceMonth, setAttendanceMonth] = useState(new Date().toISOString().slice(0, 7));
  const [attendance, setAttendance] = useState<AttendanceRecordItem[]>([]);
  const [leaves, setLeaves] = useState<LeaveRequestItem[]>([]);
  const [loans, setLoans] = useState<EmployeeLoanItem[]>([]);
  const [payrollRuns, setPayrollRuns] = useState<PayrollRunItem[]>([]);
  const [selectedRun, setSelectedRun] = useState<PayrollRunItem | null>(null);
  const [runPayslips, setRunPayslips] = useState<PayslipItem[]>([]);

  // Settings form state
  const [nssfEmp, setNssfEmp] = useState('10');
  const [nssfEr, setNssfEr] = useState('10');
  const [sdlEr, setSdlEr] = useState('3.5');
  const [wcfEr, setWcfEr] = useState('0.5');
  const [otMult, setOtMult] = useState('1.5');
  const [stdHrs, setStdHrs] = useState('195');
  const [savingSettings, setSavingSettings] = useState(false);

  // Modals
  const [openNewEmp, setOpenNewEmp] = useState(false);
  const [detailEmp, setDetailEmp] = useState<EmployeeItem | null>(null);
  const [openNewPos, setOpenNewPos] = useState(false);
  const [openAttendance, setOpenAttendance] = useState(false);
  const [openNewLeave, setOpenNewLeave] = useState(false);
  const [openNewLoan, setOpenNewLoan] = useState(false);
  const [disburseTarget, setDisburseTarget] = useState<EmployeeLoanItem | null>(null);
  const [openGenPayroll, setOpenGenPayroll] = useState(false);
  const [payRunTarget, setPayRunTarget] = useState<PayrollRunItem | null>(null);
  const [viewPayslip, setViewPayslip] = useState<PayslipItem | null>(null);
  const [openNewComp, setOpenNewComp] = useState(false);

  const loadCore = useCallback(async () => {
    setLoading(true);
    try {
      const [sumRes, empRes, posRes, setRes, deptRes, bankRes] = await Promise.all([
        apiRequest<HrmSummary>(`/api/v1/businesses/${businessId}/hrm/summary`),
        apiRequest<{ employees: EmployeeItem[] }>(`/api/v1/businesses/${businessId}/hrm/employees`),
        apiRequest<{ positions: JobPositionItem[] }>(`/api/v1/businesses/${businessId}/hrm/positions`),
        apiRequest<{ settings: PayrollSettingsData; salaryComponents: SalaryComponentItem[]; leaveTypes: LeaveTypeItem[] }>(
          `/api/v1/businesses/${businessId}/hrm/settings`,
        ),
        apiRequest<{ departments: SimpleDepartmentOption[] }>(`/api/v1/businesses/${businessId}/departments`).catch(() => ({ departments: [] })),
        apiRequest<{ bankAccounts: SimpleBankOption[] }>(`/api/v1/businesses/${businessId}/finance/bank-accounts`).catch(() => ({ bankAccounts: [] })),
      ]);
      setSummary(sumRes);
      setEmployees(empRes.employees);
      setPositions(posRes.positions);
      setSalaryComponents(setRes.salaryComponents);
      setLeaveTypes(setRes.leaveTypes);
      setPayrollSettings(setRes.settings);
      setDepartments(deptRes.departments);
      setBankAccounts(bankRes.bankAccounts);
      if (setRes.settings) {
        setNssfEmp(String(Number(setRes.settings.nssfEmployeeRate)));
        setNssfEr(String(Number(setRes.settings.nssfEmployerRate)));
        setSdlEr(String(Number(setRes.settings.sdlEmployerRate)));
        setWcfEr(String(Number(setRes.settings.wcfEmployerRate)));
        setOtMult(String(Number(setRes.settings.overtimeMultiplier)));
        setStdHrs(String(Number(setRes.settings.standardMonthlyHours)));
      }
    } catch (err) {
      onNotify('error', err instanceof Error ? err.message : 'Unable to load HRM data.');
    } finally {
      setLoading(false);
    }
  }, [businessId, onNotify]);

  const loadTab = useCallback(async () => {
    try {
      if (tab === 'attendance') {
        const res = await apiRequest<{ records: AttendanceRecordItem[] }>(
          `/api/v1/businesses/${businessId}/hrm/attendance?month=${attendanceMonth}`,
        );
        setAttendance(res.records);
      } else if (tab === 'leave') {
        const res = await apiRequest<{ leaves: LeaveRequestItem[] }>(`/api/v1/businesses/${businessId}/hrm/leaves`);
        setLeaves(res.leaves);
      } else if (tab === 'loans') {
        const res = await apiRequest<{ loans: EmployeeLoanItem[] }>(`/api/v1/businesses/${businessId}/hrm/loans`);
        setLoans(res.loans);
      } else if (tab === 'payroll') {
        const res = await apiRequest<{ payrollRuns: PayrollRunItem[] }>(`/api/v1/businesses/${businessId}/hrm/payroll-runs`);
        setPayrollRuns(res.payrollRuns);
      }
    } catch (err) {
      onNotify('error', err instanceof Error ? err.message : 'Unable to load tab records.');
    }
  }, [tab, businessId, attendanceMonth, onNotify]);

  useEffect(() => {
    loadCore();
  }, [businessId]); // eslint-disable-line react-hooks/exhaustive-deps

  useEffect(() => {
    if (!loading) loadTab();
  }, [tab, attendanceMonth, loading, loadTab]);

  const refreshAll = async () => {
    await loadCore();
    await loadTab();
  };

  const inspectPayrollRun = async (runId: string) => {
    try {
      const res = await apiRequest<{ payrollRun: PayrollRunItem; payslips: PayslipItem[] }>(
        `/api/v1/businesses/${businessId}/hrm/payroll-runs/${runId}`,
      );
      setSelectedRun(res.payrollRun);
      setRunPayslips(res.payslips);
    } catch (err) {
      onNotify('error', err instanceof Error ? err.message : 'Unable to load payslips.');
    }
  };

  const handleLeaveDecision = async (id: string, decision: 'approve' | 'reject') => {
    try {
      await apiRequest(`/api/v1/businesses/${businessId}/hrm/leaves/${id}/${decision}`, { method: 'POST', body: JSON.stringify({}) });
      onNotify('success', `Leave request ${decision === 'approve' ? 'approved' : 'rejected'}.`);
      await refreshAll();
    } catch (err) {
      onNotify('error', err instanceof Error ? err.message : 'Unable to update leave request.');
    }
  };

  const handleApproveRun = async (run: PayrollRunItem) => {
    try {
      await apiRequest(`/api/v1/businesses/${businessId}/hrm/payroll-runs/${run.id}/approve`, { method: 'POST' });
      onNotify('success', `Payroll ${run.runNumber} approved and accrued to GL 6100 / 2200 / 1150.`);
      await refreshAll();
      if (selectedRun?.id === run.id) await inspectPayrollRun(run.id);
    } catch (err) {
      onNotify('error', err instanceof Error ? err.message : 'Unable to approve payroll run.');
    }
  };

  const saveStatutorySettings = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!payrollSettings) return;
    setSavingSettings(true);
    try {
      await apiRequest(`/api/v1/businesses/${businessId}/hrm/settings`, {
        method: 'PUT',
        body: JSON.stringify({
          payeBracketsJson: payrollSettings.payeBracketsJson,
          nssfEmployeeRate: nssfEmp,
          nssfEmployerRate: nssfEr,
          sdlEmployerRate: sdlEr,
          wcfEmployerRate: wcfEr,
          deductNssfBeforePaye: payrollSettings.deductNssfBeforePaye,
          overtimeMultiplier: otMult,
          standardMonthlyHours: stdHrs,
        }),
      });
      onNotify('success', 'Tanzania statutory payroll settings saved.');
      await loadCore();
    } catch (err) {
      onNotify('error', err instanceof Error ? err.message : 'Unable to save settings.');
    } finally {
      setSavingSettings(false);
    }
  };

  const TABS: Array<{ id: HrmTab; label: string }> = [
    { id: 'employees', label: 'Employees' },
    { id: 'documents', label: 'Documents & Templates' },
    { id: 'attendance', label: 'Attendance' },
    { id: 'leave', label: 'Leave' },
    { id: 'loans', label: 'Loans & Advances' },
    { id: 'payroll', label: 'Payroll & Payslips' },
    { id: 'settings', label: 'Positions & Statutory' },
  ];

  return (
    <div className="space-y-6">
      <SectionHeader
        title="HRM, Attendance & Payroll"
        subtitle="Employee records, contracts, daily attendance, leave workflows, loans & advances, and configurable Tanzania statutory payroll (PAYE, NSSF, SDL, WCF)."
        actions={
          canCreate ? (
            <div className="flex items-center gap-2 no-print">
              <Button size="sm" variant="secondary" onClick={() => setOpenGenPayroll(true)}>
                Run Payroll
              </Button>
              <Button size="sm" onClick={() => setOpenNewEmp(true)}>
                <Plus className="h-3.5 w-3.5" /> Add Employee
              </Button>
            </div>
          ) : undefined
        }
      />

      {/* KPI Strip */}
      <div className="grid grid-cols-2 lg:grid-cols-5 gap-4">
        {[
          { label: 'Active Staff', value: String(summary?.activeEmployees ?? 0), sub: `${summary?.presentToday ?? 0} present today` },
          { label: 'Monthly Base Payroll', value: formatMoney(summary?.monthlyBasePayroll, currency), sub: 'Active contracts' },
          { label: 'Pending Leave Requests', value: String(summary?.pendingLeaves ?? 0), sub: 'Awaiting review' },
          { label: 'Outstanding Staff Loans', value: formatMoney(summary?.outstandingLoans, currency), sub: 'GL 1150 balance' },
          { label: 'Last Payroll Net', value: formatMoney(summary?.lastPayrollNet, currency), sub: 'Most recent run' },
        ].map((k) => (
          <div key={k.label} className="rounded-lg border border-slate-200 bg-white px-4 py-3.5">
            <p className="text-[11px] font-medium text-slate-500">{k.label}</p>
            <p className="mt-1 text-base font-semibold font-mono tabular-nums text-slate-900 truncate">{k.value}</p>
            <p className="mt-0.5 text-[11px] text-slate-400">{k.sub}</p>
          </div>
        ))}
      </div>

      {/* Tab Bar */}
      <div className="border-b border-slate-200 flex items-center gap-1 overflow-x-auto no-print">
        {TABS.map((t) => (
          <button
            key={t.id}
            type="button"
            onClick={() => setTab(t.id)}
            className={`px-3.5 py-2.5 text-sm font-medium border-b-2 whitespace-nowrap cursor-pointer transition-colors ${
              tab === t.id ? 'border-[#112240] text-[#112240]' : 'border-transparent text-slate-500 hover:text-slate-900'
            }`}
          >
            {t.label}
          </button>
        ))}
      </div>

      {loading ? (
        <SkeletonRows rows={6} cols={5} />
      ) : (
        <>
          {/* EMPLOYEES */}
          {tab === 'employees' && (
            <div className="space-y-4">
              {employees.length === 0 ? (
                <EmptyState
                  title="No employees registered yet"
                  description="Add employees to manage contracts, daily attendance, leave requests, staff advances, and Tanzania monthly payroll."
                  action={canCreate ? <Button onClick={() => setOpenNewEmp(true)}><Plus className="h-4 w-4" /> Add Employee</Button> : undefined}
                />
              ) : (
                <div className="rounded-lg border border-slate-200 bg-white overflow-x-auto">
                  <div className="px-4 py-3 border-b border-slate-200 flex justify-end">
                    <Button
                      size="sm"
                      variant="secondary"
                      onClick={() =>
                        exportToCsv(
                          'employees.csv',
                          ['Code', 'Name', 'Department', 'Position', 'Type', 'Hire Date', 'Base Salary', 'Status'],
                          employees.map((e) => [e.employeeCode, e.fullName, e.departmentName, e.positionTitle, e.employmentType, e.hireDate, e.baseSalary, e.status]),
                        )
                      }
                    >
                      <Download className="h-3.5 w-3.5" /> CSV
                    </Button>
                  </div>
                  <table className="w-full text-sm">
                    <thead className="bg-slate-50 border-b border-slate-200 text-xs text-slate-600">
                      <tr>
                        <th className="px-4 py-2.5 text-left">Code</th>
                        <th className="px-4 py-2.5 text-left">Employee</th>
                        <th className="px-4 py-2.5 text-left">Dept / Position</th>
                        <th className="px-4 py-2.5 text-left">Type</th>
                        <th className="px-4 py-2.5 text-right">Base Salary</th>
                        <th className="px-4 py-2.5 text-left">Status</th>
                        <th className="px-4 py-2.5 text-right">Profile</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-slate-100">
                      {employees.map((emp) => (
                        <tr key={emp.id} className="hover:bg-slate-50/70">
                          <td className="px-4 py-3 font-mono text-xs text-slate-700">{emp.employeeCode}</td>
                          <td className="px-4 py-3">
                            <p className="font-medium text-slate-900">{emp.fullName}</p>
                            <p className="text-xs text-slate-500">{emp.email || emp.phone || '—'}</p>
                          </td>
                          <td className="px-4 py-3 text-xs text-slate-700">{emp.departmentName || '—'} · {emp.positionTitle || '—'}</td>
                          <td className="px-4 py-3 text-xs text-slate-600">{emp.employmentType}</td>
                          <td className="px-4 py-3 text-right font-mono font-semibold tabular-nums">{formatMoney(emp.baseSalary, currency)}</td>
                          <td className="px-4 py-3"><StatusText status={emp.status} /></td>
                          <td className="px-4 py-3 text-right">
                            <Button size="sm" variant="ghost" onClick={() => setDetailEmp(emp)}>
                              <Eye className="h-3.5 w-3.5" /> View
                            </Button>
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              )}
            </div>
          )}

          {/* ATTENDANCE */}
          {tab === 'attendance' && (
            <div className="space-y-4">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <Input type="month" value={attendanceMonth} onChange={(e) => setAttendanceMonth(e.target.value)} className="w-44" />
                {canCreate && employees.length > 0 && (
                  <Button size="sm" onClick={() => setOpenAttendance(true)}><Plus className="h-3.5 w-3.5" /> Record Attendance</Button>
                )}
              </div>
              <div className="rounded-lg border border-slate-200 bg-white overflow-x-auto">
                <table className="w-full text-sm">
                  <thead className="bg-slate-50 border-b border-slate-200 text-xs text-slate-600">
                    <tr>
                      <th className="px-4 py-2.5 text-left">Date</th>
                      <th className="px-4 py-2.5 text-left">Employee</th>
                      <th className="px-4 py-2.5 text-left">Status</th>
                      <th className="px-4 py-2.5 text-left">In / Out</th>
                      <th className="px-4 py-2.5 text-right">Hours</th>
                      <th className="px-4 py-2.5 text-right">Overtime</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-100">
                    {attendance.length === 0 ? (
                      <tr><td colSpan={6} className="px-4 py-6 text-center text-xs text-slate-400">No attendance records for {attendanceMonth}.</td></tr>
                    ) : (
                      attendance.map((a) => (
                        <tr key={a.id}>
                          <td className="px-4 py-2.5 font-mono text-xs">{a.attendanceDate}</td>
                          <td className="px-4 py-2.5 text-slate-800">{a.employeeCode} — {a.employeeName}</td>
                          <td className="px-4 py-2.5"><StatusText status={a.status} /></td>
                          <td className="px-4 py-2.5 font-mono text-xs text-slate-600">{a.checkInTime || '—'} / {a.checkOutTime || '—'}</td>
                          <td className="px-4 py-2.5 text-right font-mono tabular-nums">{a.hoursWorked}</td>
                          <td className="px-4 py-2.5 text-right font-mono tabular-nums font-semibold">{a.overtimeHours}</td>
                        </tr>
                      ))
                    )}
                  </tbody>
                </table>
              </div>
            </div>
          )}

          {/* LEAVE */}
          {tab === 'leave' && (
            <div className="space-y-4">
              <div className="flex justify-end">
                {canCreate && employees.length > 0 && (
                  <Button size="sm" onClick={() => setOpenNewLeave(true)}><Plus className="h-3.5 w-3.5" /> New Leave Request</Button>
                )}
              </div>
              <div className="rounded-lg border border-slate-200 bg-white overflow-x-auto">
                <table className="w-full text-sm">
                  <thead className="bg-slate-50 border-b border-slate-200 text-xs text-slate-600">
                    <tr>
                      <th className="px-4 py-2.5 text-left">Request #</th>
                      <th className="px-4 py-2.5 text-left">Employee</th>
                      <th className="px-4 py-2.5 text-left">Leave Type</th>
                      <th className="px-4 py-2.5 text-left">Dates</th>
                      <th className="px-4 py-2.5 text-right">Days</th>
                      <th className="px-4 py-2.5 text-left">Status</th>
                      <th className="px-4 py-2.5 text-right">Actions</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-100">
                    {leaves.length === 0 ? (
                      <tr><td colSpan={7} className="px-4 py-6 text-center text-xs text-slate-400">No leave requests submitted yet.</td></tr>
                    ) : (
                      leaves.map((l) => (
                        <tr key={l.id}>
                          <td className="px-4 py-2.5 font-mono text-xs">{l.requestNumber}</td>
                          <td className="px-4 py-2.5">{l.employeeCode} — {l.employeeName}</td>
                          <td className="px-4 py-2.5 text-xs">{l.leaveTypeName}</td>
                          <td className="px-4 py-2.5 font-mono text-xs">{l.startDate} → {l.endDate}</td>
                          <td className="px-4 py-2.5 text-right font-mono tabular-nums">{l.totalDays}</td>
                          <td className="px-4 py-2.5"><StatusText status={l.status} /></td>
                          <td className="px-4 py-2.5 text-right space-x-1 whitespace-nowrap">
                            {canApprove && l.status === 'PENDING' && (
                              <>
                                <Button size="sm" variant="secondary" onClick={() => handleLeaveDecision(l.id, 'approve')}><Check className="h-3.5 w-3.5" /> Approve</Button>
                                <Button size="sm" variant="ghost" onClick={() => handleLeaveDecision(l.id, 'reject')}><X className="h-3.5 w-3.5" /> Reject</Button>
                              </>
                            )}
                          </td>
                        </tr>
                      ))
                    )}
                  </tbody>
                </table>
              </div>
            </div>
          )}

          {/* LOANS & ADVANCES */}
          {tab === 'loans' && (
            <div className="space-y-4">
              <div className="flex justify-end">
                {canCreate && employees.length > 0 && (
                  <Button size="sm" onClick={() => setOpenNewLoan(true)}><Plus className="h-3.5 w-3.5" /> New Loan / Advance</Button>
                )}
              </div>
              <div className="rounded-lg border border-slate-200 bg-white overflow-x-auto">
                <table className="w-full text-sm">
                  <thead className="bg-slate-50 border-b border-slate-200 text-xs text-slate-600">
                    <tr>
                      <th className="px-4 py-2.5 text-left">Loan #</th>
                      <th className="px-4 py-2.5 text-left">Employee</th>
                      <th className="px-4 py-2.5 text-left">Type</th>
                      <th className="px-4 py-2.5 text-right">Principal</th>
                      <th className="px-4 py-2.5 text-right">Monthly Ded.</th>
                      <th className="px-4 py-2.5 text-right">Balance</th>
                      <th className="px-4 py-2.5 text-left">Status</th>
                      <th className="px-4 py-2.5 text-right">Action</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-100">
                    {loans.length === 0 ? (
                      <tr><td colSpan={8} className="px-4 py-6 text-center text-xs text-slate-400">No staff loans or advances recorded.</td></tr>
                    ) : (
                      loans.map((l) => (
                        <tr key={l.id}>
                          <td className="px-4 py-2.5 font-mono text-xs">{l.loanNumber}</td>
                          <td className="px-4 py-2.5">{l.employeeCode} — {l.employeeName}</td>
                          <td className="px-4 py-2.5 text-xs">{l.loanType}</td>
                          <td className="px-4 py-2.5 text-right font-mono tabular-nums">{formatMoney(l.principalAmount, currency)}</td>
                          <td className="px-4 py-2.5 text-right font-mono tabular-nums">{formatMoney(l.monthlyDeduction, currency)}</td>
                          <td className="px-4 py-2.5 text-right font-mono font-semibold tabular-nums">{formatMoney(l.balanceRemaining, currency)}</td>
                          <td className="px-4 py-2.5"><StatusText status={l.status} /></td>
                          <td className="px-4 py-2.5 text-right">
                            {canPay && ['PENDING', 'APPROVED'].includes(l.status) && (
                              <Button size="sm" onClick={() => setDisburseTarget(l)}><Banknote className="h-3.5 w-3.5" /> Disburse</Button>
                            )}
                          </td>
                        </tr>
                      ))
                    )}
                  </tbody>
                </table>
              </div>
            </div>
          )}

          {/* PAYROLL & PAYSLIPS */}
          {tab === 'payroll' && (
            <div className="space-y-6">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <p className="text-xs text-slate-500">Approve posts accrual journal (Dr 6100 / Cr 2200 & 1150 Loans). Disburse settles Net Salaries (Dr 2200 / Cr Bank).</p>
                {canCreate && (
                  <Button size="sm" onClick={() => setOpenGenPayroll(true)}><Plus className="h-3.5 w-3.5" /> Generate Payroll Run</Button>
                )}
              </div>

              <div className="rounded-lg border border-slate-200 bg-white overflow-x-auto">
                <table className="w-full text-sm">
                  <thead className="bg-slate-50 border-b border-slate-200 text-xs text-slate-600">
                    <tr>
                      <th className="px-4 py-2.5 text-left">Run #</th>
                      <th className="px-4 py-2.5 text-left">Period</th>
                      <th className="px-4 py-2.5 text-right">Staff</th>
                      <th className="px-4 py-2.5 text-right">Gross</th>
                      <th className="px-4 py-2.5 text-right">PAYE</th>
                      <th className="px-4 py-2.5 text-right">NSSF (Emp)</th>
                      <th className="px-4 py-2.5 text-right">Net Pay</th>
                      <th className="px-4 py-2.5 text-left">Status</th>
                      <th className="px-4 py-2.5 text-right">Actions</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-100">
                    {payrollRuns.length === 0 ? (
                      <tr><td colSpan={9} className="px-4 py-6 text-center text-xs text-slate-400">No payroll runs generated yet.</td></tr>
                    ) : (
                      payrollRuns.map((run) => (
                        <tr key={run.id} className="hover:bg-slate-50/70">
                          <td className="px-4 py-3 font-mono text-xs">{run.runNumber}</td>
                          <td className="px-4 py-3 font-mono text-xs">{run.periodYear}-{String(run.periodMonth).padStart(2, '0')}</td>
                          <td className="px-4 py-3 text-right font-mono">{run.employeeCount}</td>
                          <td className="px-4 py-3 text-right font-mono tabular-nums">{formatMoney(run.totalGross, currency)}</td>
                          <td className="px-4 py-3 text-right font-mono tabular-nums">{formatMoney(run.totalPaye, currency)}</td>
                          <td className="px-4 py-3 text-right font-mono tabular-nums">{formatMoney(run.totalNssfEmployee, currency)}</td>
                          <td className="px-4 py-3 text-right font-mono font-semibold tabular-nums">{formatMoney(run.totalNet, currency)}</td>
                          <td className="px-4 py-3"><StatusText status={run.status} /></td>
                          <td className="px-4 py-3 text-right whitespace-nowrap space-x-1">
                            <Button size="sm" variant="ghost" onClick={() => inspectPayrollRun(run.id)}>Payslips</Button>
                            {canApprove && run.status === 'DRAFT' && (
                              <Button size="sm" variant="secondary" onClick={() => handleApproveRun(run)}>Approve & Post</Button>
                            )}
                            {canPay && run.status === 'APPROVED' && (
                              <Button size="sm" onClick={() => setPayRunTarget(run)}>Disburse</Button>
                            )}
                          </td>
                        </tr>
                      ))
                    )}
                  </tbody>
                </table>
              </div>

              {selectedRun && (
                <div className="rounded-lg border border-slate-200 bg-white overflow-x-auto">
                  <div className="px-5 py-3.5 border-b border-slate-200 flex items-center justify-between">
                    <div>
                      <h3 className="text-sm font-semibold text-slate-900">Payroll Register — {selectedRun.runNumber}</h3>
                      <p className="text-xs text-slate-500">
                        Employer Statutory: NSSF {formatMoney(selectedRun.totalNssfEmployer, currency)} · SDL {formatMoney(selectedRun.totalSdlEmployer, currency)} · WCF {formatMoney(selectedRun.totalWcfEmployer, currency)} · Total Cost {formatMoney(selectedRun.totalEmployerCost, currency)}
                      </p>
                    </div>
                    <Button
                      size="sm"
                      variant="secondary"
                      onClick={() =>
                        exportToCsv(
                          `payroll_${selectedRun.runNumber}.csv`,
                          ['Payslip #', 'Code', 'Employee', 'Basic', 'Allowances', 'Overtime', 'Gross', 'NSSF Emp', 'PAYE', 'Loans', 'Net Pay'],
                          runPayslips.map((p) => [p.payslipNumber, p.employeeCode, p.employeeName, p.basicSalary, p.allowancesTotal, p.overtimePay, p.grossSalary, p.nssfEmployee, p.payeTax, p.loanDeduction, p.netSalary]),
                        )
                      }
                    >
                      <Download className="h-3.5 w-3.5" /> CSV
                    </Button>
                  </div>
                  <table className="w-full text-sm">
                    <thead className="bg-slate-50 border-b border-slate-200 text-xs text-slate-600">
                      <tr>
                        <th className="px-4 py-2 text-left">Payslip #</th>
                        <th className="px-4 py-2 text-left">Employee</th>
                        <th className="px-4 py-2 text-right">Basic</th>
                        <th className="px-4 py-2 text-right">Gross</th>
                        <th className="px-4 py-2 text-right">NSSF</th>
                        <th className="px-4 py-2 text-right">PAYE</th>
                        <th className="px-4 py-2 text-right">Loan Ded.</th>
                        <th className="px-4 py-2 text-right">Net Pay</th>
                        <th className="px-4 py-2 text-right">Print</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-slate-100">
                      {runPayslips.map((p) => (
                        <tr key={p.id}>
                          <td className="px-4 py-2.5 font-mono text-xs">{p.payslipNumber}</td>
                          <td className="px-4 py-2.5 text-xs">{p.employeeCode} — {p.employeeName}</td>
                          <td className="px-4 py-2.5 text-right font-mono text-xs tabular-nums">{formatMoney(p.basicSalary, currency)}</td>
                          <td className="px-4 py-2.5 text-right font-mono text-xs tabular-nums">{formatMoney(p.grossSalary, currency)}</td>
                          <td className="px-4 py-2.5 text-right font-mono text-xs tabular-nums">{formatMoney(p.nssfEmployee, currency)}</td>
                          <td className="px-4 py-2.5 text-right font-mono text-xs tabular-nums">{formatMoney(p.payeTax, currency)}</td>
                          <td className="px-4 py-2.5 text-right font-mono text-xs tabular-nums">{formatMoney(p.loanDeduction, currency)}</td>
                          <td className="px-4 py-2.5 text-right font-mono text-xs font-semibold tabular-nums">{formatMoney(p.netSalary, currency)}</td>
                          <td className="px-4 py-2.5 text-right">
                            <Button size="sm" variant="ghost" onClick={() => setViewPayslip(p)}><Printer className="h-3.5 w-3.5" /></Button>
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              )}
            </div>
          )}

          {/* POSITIONS, COMPONENTS & TANZANIA STATUTORY SETTINGS */}
          {tab === 'settings' && (
            <div className="space-y-6">
              <div className="rounded-lg border border-slate-200 bg-white p-5 space-y-4">
                <h3 className="text-sm font-semibold text-slate-900">Configurable Tanzania Statutory Payroll Rates</h3>
                <form onSubmit={saveStatutorySettings} className="space-y-4">
                  <div className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-6 gap-3">
                    <Field label="NSSF Emp (%)"><Input type="number" step="0.01" value={nssfEmp} onChange={(e) => setNssfEmp(e.target.value)} /></Field>
                    <Field label="NSSF Er (%)"><Input type="number" step="0.01" value={nssfEr} onChange={(e) => setNssfEr(e.target.value)} /></Field>
                    <Field label="SDL Er (%)"><Input type="number" step="0.01" value={sdlEr} onChange={(e) => setSdlEr(e.target.value)} /></Field>
                    <Field label="WCF Er (%)"><Input type="number" step="0.01" value={wcfEr} onChange={(e) => setWcfEr(e.target.value)} /></Field>
                    <Field label="OT Multiplier"><Input type="number" step="0.05" value={otMult} onChange={(e) => setOtMult(e.target.value)} /></Field>
                    <Field label="Monthly Hours"><Input type="number" step="1" value={stdHrs} onChange={(e) => setStdHrs(e.target.value)} /></Field>
                  </div>
                  {canApprove && (
                    <Button size="sm" type="submit" disabled={savingSettings}>{savingSettings ? 'Saving...' : 'Save Statutory Rules'}</Button>
                  )}
                </form>
                {payrollSettings && (
                  <div className="pt-2 border-t border-slate-100">
                    <p className="text-xs font-semibold text-slate-700 mb-2">Active Progressive PAYE Brackets (Monthly TZS)</p>
                    <div className="grid grid-cols-1 sm:grid-cols-5 gap-2 text-xs font-mono">
                      {payrollSettings.payeBracketsJson.map((b, idx) => (
                        <div key={idx} className="border border-slate-200 rounded px-3 py-2 bg-slate-50">
                          <span className="block text-slate-500">{b.upTo === null ? 'Above prev.' : `Up to ${b.upTo.toLocaleString()}`}</span>
                          <span className="font-semibold text-slate-900">{b.rate}% (base {b.baseTax.toLocaleString()})</span>
                        </div>
                      ))}
                    </div>
                  </div>
                )}
              </div>

              <div className="grid grid-cols-1 lg:grid-cols-2 gap-6">
                <div className="rounded-lg border border-slate-200 bg-white overflow-hidden">
                  <div className="px-4 py-3 border-b border-slate-200 flex items-center justify-between">
                    <h3 className="text-sm font-semibold text-slate-900">Job Positions</h3>
                    {canCreate && <Button size="sm" variant="secondary" onClick={() => setOpenNewPos(true)}><Plus className="h-3.5 w-3.5" /> Add Position</Button>}
                  </div>
                  <table className="w-full text-xs">
                    <tbody className="divide-y divide-slate-100">
                      {positions.length === 0 ? (
                        <tr><td className="px-4 py-5 text-center text-slate-400">No job positions added yet.</td></tr>
                      ) : (
                        positions.map((p) => (
                          <tr key={p.id}>
                            <td className="px-4 py-2.5 font-mono text-slate-500">{p.code}</td>
                            <td className="px-2 py-2.5 font-medium text-slate-900">{p.title}</td>
                            <td className="px-4 py-2.5 text-right text-slate-500">{p.departmentName || 'General'}</td>
                          </tr>
                        ))
                      )}
                    </tbody>
                  </table>
                </div>

                <div className="rounded-lg border border-slate-200 bg-white overflow-hidden">
                  <div className="px-4 py-3 border-b border-slate-200 flex items-center justify-between">
                    <h3 className="text-sm font-semibold text-slate-900">Allowances & Deductions</h3>
                    {canCreate && <Button size="sm" variant="secondary" onClick={() => setOpenNewComp(true)}><Plus className="h-3.5 w-3.5" /> Add Component</Button>}
                  </div>
                  <table className="w-full text-xs">
                    <tbody className="divide-y divide-slate-100">
                      {salaryComponents.map((sc) => (
                        <tr key={sc.id}>
                          <td className="px-4 py-2.5 font-mono text-slate-500">{sc.code}</td>
                          <td className="px-2 py-2.5 font-medium text-slate-900">{sc.name}</td>
                          <td className="px-4 py-2.5 text-right text-slate-600">{sc.componentType} · {sc.calculationType === 'PERCENT_OF_BASIC' ? `${Number(sc.defaultValue)}%` : formatMoney(sc.defaultValue, currency)}</td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              </div>
            </div>
          )}
          {/* HR DOCUMENTS & TEMPLATES */}
          {tab === 'documents' && (
            <HrDocumentsPanel
              businessId={businessId}
              employees={employees}
              canCreate={canCreate}
              canEdit={canEdit}
              canApprove={canApprove}
              canDelete={canDelete}
              onNotify={onNotify}
            />
          )}
        </>
      )}

      {/* Modals */}
      <NewEmployeeModal open={openNewEmp} businessId={businessId} departments={departments} positions={positions} onClose={() => setOpenNewEmp(false)} onSaved={refreshAll} onNotify={onNotify} />
      <EmployeeDetailModal
        employee={detailEmp}
        employees={employees}
        businessId={businessId}
        currency={currency}
        salaryComponents={salaryComponents}
        canCreate={canCreate}
        canEdit={canEdit}
        canApprove={canApprove}
        onClose={() => setDetailEmp(null)}
        onNotify={onNotify}
      />
      <NewPositionModal open={openNewPos} businessId={businessId} departments={departments} onClose={() => setOpenNewPos(false)} onSaved={loadCore} onNotify={onNotify} />
      <AttendanceModal open={openAttendance} businessId={businessId} employees={employees} onClose={() => setOpenAttendance(false)} onSaved={refreshAll} onNotify={onNotify} />
      <NewLeaveModal open={openNewLeave} businessId={businessId} employees={employees} leaveTypes={leaveTypes} onClose={() => setOpenNewLeave(false)} onSaved={refreshAll} onNotify={onNotify} />
      <NewLoanModal open={openNewLoan} businessId={businessId} employees={employees} onClose={() => setOpenNewLoan(false)} onSaved={refreshAll} onNotify={onNotify} />
      <DisburseLoanModal loan={disburseTarget} businessId={businessId} currency={currency} bankAccounts={bankAccounts} onClose={() => setDisburseTarget(null)} onSaved={refreshAll} onNotify={onNotify} />
      <GeneratePayrollModal open={openGenPayroll} businessId={businessId} onClose={() => setOpenGenPayroll(false)} onSaved={refreshAll} onNotify={onNotify} />
      <PayPayrollModal run={payRunTarget} businessId={businessId} currency={currency} bankAccounts={bankAccounts} onClose={() => setPayRunTarget(null)} onSaved={refreshAll} onNotify={onNotify} />
      <PayslipPrintModal payslip={viewPayslip} run={selectedRun} currency={currency} onClose={() => setViewPayslip(null)} />
      <NewSalaryComponentModal open={openNewComp} businessId={businessId} onClose={() => setOpenNewComp(false)} onSaved={loadCore} onNotify={onNotify} />
    </div>
  );
}
