import { useEffect, useState } from 'react';
import { Printer } from 'lucide-react';
import { apiRequest, formatMoney } from '../../../lib/api.ts';
import { generateUpperSnakeCode } from '../../../lib/sku-barcode.ts';
import { Button, Field, Input, Modal, Select, StatusText } from '../../ui/Primitives.tsx';
import { RichTextEditor } from '../../ui/RichTextEditor.tsx';
import { GenerateHrDocumentModal, HrDocumentViewerModal } from './HrDocumentsPanel.tsx';
import type {
  EmployeeDocumentItem,
  EmployeeItem,
  EmployeeLoanItem,
  HrDocumentTemplateItem,
  JobPositionItem,
  LeaveTypeItem,
  PayrollRunItem,
  PayslipItem,
  SalaryComponentItem,
  SimpleBankOption,
  SimpleDepartmentOption,
} from './HrmTypes.ts';

const todayStr = () => new Date().toISOString().slice(0, 10);

export function NewEmployeeModal({
  open,
  businessId,
  departments,
  positions,
  onClose,
  onSaved,
  onNotify,
}: {
  open: boolean;
  businessId: string;
  departments: SimpleDepartmentOption[];
  positions: JobPositionItem[];
  onClose: () => void;
  onSaved: () => void;
  onNotify: (t: 'success' | 'error', m: string) => void;
}) {
  const [firstName, setFirstName] = useState('');
  const [lastName, setLastName] = useState('');
  const [email, setEmail] = useState('');
  const [phone, setPhone] = useState('');
  const [departmentId, setDepartmentId] = useState('');
  const [positionId, setPositionId] = useState('');
  const [employmentType, setEmploymentType] = useState('PERMANENT');
  const [hireDate, setHireDate] = useState(todayStr());
  const [baseSalary, setBaseSalary] = useState('');
  const [nationalId, setNationalId] = useState('');
  const [tinNumber, setTinNumber] = useState('');
  const [socialSecurityNumber, setSocialSecurityNumber] = useState('');
  const [paymentMethod, setPaymentMethod] = useState('BANK_TRANSFER');
  const [bankName, setBankName] = useState('');
  const [bankAccountNumber, setBankAccountNumber] = useState('');
  const [mobileMoneyNumber, setMobileMoneyNumber] = useState('');
  const [notes, setNotes] = useState('');
  const [saving, setSaving] = useState(false);

  const submit = async (e: React.FormEvent) => {
    e.preventDefault();
    setSaving(true);
    try {
      await apiRequest(`/api/v1/businesses/${businessId}/hrm/employees`, {
        method: 'POST',
        body: JSON.stringify({
          firstName,
          lastName,
          email: email || null,
          phone: phone || null,
          departmentId: departmentId || null,
          positionId: positionId || null,
          employmentType,
          hireDate,
          baseSalary,
          nationalId: nationalId || null,
          tinNumber: tinNumber || null,
          socialSecurityNumber: socialSecurityNumber || null,
          paymentMethod,
          bankName: bankName || null,
          bankAccountNumber: bankAccountNumber || null,
          mobileMoneyNumber: mobileMoneyNumber || null,
          notes: notes || null,
        }),
      });
      onNotify('success', `Employee ${firstName} ${lastName} registered with auto-generated code and active contract.`);
      setFirstName('');
      setLastName('');
      setEmail('');
      setPhone('');
      setBaseSalary('');
      setNationalId('');
      setTinNumber('');
      setSocialSecurityNumber('');
      setNotes('');
      onSaved();
      onClose();
    } catch (err) {
      onNotify('error', err instanceof Error ? err.message : 'Unable to register employee.');
    } finally {
      setSaving(false);
    }
  };

  return (
    <Modal open={open} title="Register Employee" subtitle="Auto-generates employee code (EMP-xxxx), active contract, and history record." onClose={onClose} maxWidth="max-w-2xl">
      <form onSubmit={submit} className="space-y-4">
        <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
          <Field label="First Name" required><Input value={firstName} onChange={(e) => setFirstName(e.target.value)} required /></Field>
          <Field label="Last Name" required><Input value={lastName} onChange={(e) => setLastName(e.target.value)} required /></Field>
        </div>
        <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
          <Field label="Email"><Input type="email" value={email} onChange={(e) => setEmail(e.target.value)} placeholder="name@company.co.tz" /></Field>
          <Field label="Phone"><Input value={phone} onChange={(e) => setPhone(e.target.value)} placeholder="+255 7XX..." /></Field>
        </div>
        <div className="grid grid-cols-1 sm:grid-cols-3 gap-4">
          <Field label="Department">
            <Select value={departmentId} onChange={(e) => setDepartmentId(e.target.value)}>
              <option value="">Unassigned</option>
              {departments.map((d) => <option key={d.id} value={d.id}>{d.name}</option>)}
            </Select>
          </Field>
          <Field label="Position">
            <Select value={positionId} onChange={(e) => setPositionId(e.target.value)}>
              <option value="">Unassigned</option>
              {positions.map((p) => <option key={p.id} value={p.id}>{p.title}</option>)}
            </Select>
          </Field>
          <Field label="Employment Type" required>
            <Select value={employmentType} onChange={(e) => setEmploymentType(e.target.value)}>
              <option value="PERMANENT">Permanent</option>
              <option value="CONTRACT">Contract</option>
              <option value="PROBATION">Probation</option>
              <option value="CASUAL">Casual</option>
              <option value="INTERN">Intern</option>
            </Select>
          </Field>
        </div>
        <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
          <Field label="Hire Date" required><Input type="date" value={hireDate} onChange={(e) => setHireDate(e.target.value)} required /></Field>
          <Field label="Monthly Base Salary (TZS)" required><Input type="number" step="0.01" min="0" value={baseSalary} onChange={(e) => setBaseSalary(e.target.value)} placeholder="0.00" required /></Field>
        </div>
        <div className="grid grid-cols-1 sm:grid-cols-3 gap-4">
          <Field label="NIDA / National ID"><Input value={nationalId} onChange={(e) => setNationalId(e.target.value)} /></Field>
          <Field label="TIN"><Input value={tinNumber} onChange={(e) => setTinNumber(e.target.value)} /></Field>
          <Field label="NSSF / PSSSF #"><Input value={socialSecurityNumber} onChange={(e) => setSocialSecurityNumber(e.target.value)} /></Field>
        </div>
        <div className="grid grid-cols-1 sm:grid-cols-3 gap-4">
          <Field label="Payment Method">
            <Select value={paymentMethod} onChange={(e) => setPaymentMethod(e.target.value)}>
              <option value="BANK_TRANSFER">Bank Transfer</option>
              <option value="MOBILE_MONEY">Mobile Money</option>
              <option value="CASH">Cash</option>
            </Select>
          </Field>
          <Field label="Bank Name"><Input value={bankName} onChange={(e) => setBankName(e.target.value)} placeholder="CRDB / NMB" /></Field>
          <Field label={paymentMethod === 'MOBILE_MONEY' ? 'Mobile Number' : 'Bank Account #'}>
            {paymentMethod === 'MOBILE_MONEY' ? (
              <Input value={mobileMoneyNumber} onChange={(e) => setMobileMoneyNumber(e.target.value)} placeholder="2557..." />
            ) : (
              <Input value={bankAccountNumber} onChange={(e) => setBankAccountNumber(e.target.value)} />
            )}
          </Field>
        </div>
        <Field label="Notes / Contract Remarks">
          <RichTextEditor value={notes} onChange={setNotes} placeholder="Optional onboarding or job scope notes..." compact />
        </Field>
        <div className="flex justify-end gap-2 pt-2 border-t border-slate-200">
          <Button variant="secondary" onClick={onClose}>Cancel</Button>
          <Button type="submit" disabled={saving}>{saving ? 'Saving...' : 'Register Employee'}</Button>
        </div>
      </form>
    </Modal>
  );
}

export function NewPositionModal({
  open,
  businessId,
  departments,
  onClose,
  onSaved,
  onNotify,
}: {
  open: boolean;
  businessId: string;
  departments: SimpleDepartmentOption[];
  onClose: () => void;
  onSaved: () => void;
  onNotify: (t: 'success' | 'error', m: string) => void;
}) {
  const [code, setCode] = useState('');
  const [title, setTitle] = useState('');
  const [departmentId, setDepartmentId] = useState('');
  const [minSalary, setMinSalary] = useState('0');
  const [maxSalary, setMaxSalary] = useState('0');
  const [description, setDescription] = useState('');
  const [autoCode, setAutoCode] = useState(true);
  const [saving, setSaving] = useState(false);

  const submit = async (e: React.FormEvent) => {
    e.preventDefault();
    setSaving(true);
    try {
      await apiRequest(`/api/v1/businesses/${businessId}/hrm/positions`, {
        method: 'POST',
        body: JSON.stringify({ code, title, departmentId: departmentId || null, minSalary, maxSalary, description: description || null }),
      });
      onNotify('success', `Position ${title} created.`);
      setCode('');
      setTitle('');
      setDescription('');
      setAutoCode(true);
      onSaved();
      onClose();
    } catch (err) {
      onNotify('error', err instanceof Error ? err.message : 'Unable to create position.');
    } finally {
      setSaving(false);
    }
  };

  return (
    <Modal open={open} title="New Job Position" onClose={onClose} maxWidth="max-w-lg">
      <form onSubmit={submit} className="space-y-4">
        <div className="grid grid-cols-2 gap-4">
          <Field label="Code" hint={autoCode ? 'Auto from title' : 'Custom code'}>
            <Input
              value={code}
              onChange={(e) => {
                setAutoCode(false);
                setCode(e.target.value.toUpperCase());
              }}
              placeholder="Auto-generated if blank"
            />
          </Field>
          <Field label="Title" required>
            <Input
              value={title}
              onChange={(e) => {
                const nextTitle = e.target.value;
                setTitle(nextTitle);
                if (autoCode) setCode(nextTitle.trim() ? generateUpperSnakeCode(nextTitle, [], 30) : '');
              }}
              placeholder="e.g. Sales Officer"
              required
            />
          </Field>
        </div>
        <Field label="Department">
          <Select value={departmentId} onChange={(e) => setDepartmentId(e.target.value)}>
            <option value="">Any Department</option>
            {departments.map((d) => <option key={d.id} value={d.id}>{d.name}</option>)}
          </Select>
        </Field>
        <div className="grid grid-cols-2 gap-4">
          <Field label="Min Salary"><Input type="number" step="0.01" min="0" value={minSalary} onChange={(e) => setMinSalary(e.target.value)} /></Field>
          <Field label="Max Salary"><Input type="number" step="0.01" min="0" value={maxSalary} onChange={(e) => setMaxSalary(e.target.value)} /></Field>
        </div>
        <Field label="Job Description">
          <RichTextEditor value={description} onChange={setDescription} placeholder="Key duties and requirements..." compact />
        </Field>
        <div className="flex justify-end gap-2 pt-2 border-t border-slate-200">
          <Button variant="secondary" onClick={onClose}>Cancel</Button>
          <Button type="submit" disabled={saving}>{saving ? 'Saving...' : 'Create Position'}</Button>
        </div>
      </form>
    </Modal>
  );
}

export function AttendanceModal({
  open,
  businessId,
  employees,
  onClose,
  onSaved,
  onNotify,
}: {
  open: boolean;
  businessId: string;
  employees: EmployeeItem[];
  onClose: () => void;
  onSaved: () => void;
  onNotify: (t: 'success' | 'error', m: string) => void;
}) {
  const [employeeId, setEmployeeId] = useState('');
  const [attendanceDate, setAttendanceDate] = useState(todayStr());
  const [status, setStatus] = useState('PRESENT');
  const [checkInTime, setCheckInTime] = useState('08:00');
  const [checkOutTime, setCheckOutTime] = useState('17:00');
  const [hoursWorked, setHoursWorked] = useState('8');
  const [overtimeHours, setOvertimeHours] = useState('0');
  const [notes, setNotes] = useState('');
  const [saving, setSaving] = useState(false);

  useEffect(() => {
    if (open && !employeeId && employees.length > 0) setEmployeeId(employees[0].id);
  }, [open, employeeId, employees]);

  const submit = async (e: React.FormEvent) => {
    e.preventDefault();
    setSaving(true);
    try {
      await apiRequest(`/api/v1/businesses/${businessId}/hrm/attendance`, {
        method: 'POST',
        body: JSON.stringify({ employeeId, attendanceDate, status, checkInTime, checkOutTime, hoursWorked, overtimeHours, notes: notes || null }),
      });
      onNotify('success', 'Attendance recorded.');
      setOvertimeHours('0');
      setNotes('');
      onSaved();
      onClose();
    } catch (err) {
      onNotify('error', err instanceof Error ? err.message : 'Unable to save attendance.');
    } finally {
      setSaving(false);
    }
  };

  return (
    <Modal open={open} title="Record Daily Attendance" subtitle="Overtime hours flow automatically into monthly payroll." onClose={onClose} maxWidth="max-w-lg">
      <form onSubmit={submit} className="space-y-4">
        <Field label="Employee" required>
          <Select value={employeeId} onChange={(e) => setEmployeeId(e.target.value)} required>
            {employees.map((e) => <option key={e.id} value={e.id}>{e.employeeCode} — {e.fullName}</option>)}
          </Select>
        </Field>
        <div className="grid grid-cols-2 gap-4">
          <Field label="Date" required><Input type="date" value={attendanceDate} onChange={(e) => setAttendanceDate(e.target.value)} required /></Field>
          <Field label="Status" required>
            <Select value={status} onChange={(e) => setStatus(e.target.value)}>
              <option value="PRESENT">Present</option>
              <option value="LATE">Late</option>
              <option value="HALF_DAY">Half Day</option>
              <option value="ABSENT">Absent</option>
              <option value="LEAVE">On Leave</option>
              <option value="HOLIDAY">Public Holiday</option>
            </Select>
          </Field>
        </div>
        <div className="grid grid-cols-2 sm:grid-cols-4 gap-3">
          <Field label="Check In"><Input type="time" value={checkInTime} onChange={(e) => setCheckInTime(e.target.value)} /></Field>
          <Field label="Check Out"><Input type="time" value={checkOutTime} onChange={(e) => setCheckOutTime(e.target.value)} /></Field>
          <Field label="Hours"><Input type="number" step="0.5" min="0" value={hoursWorked} onChange={(e) => setHoursWorked(e.target.value)} /></Field>
          <Field label="Overtime Hrs"><Input type="number" step="0.5" min="0" value={overtimeHours} onChange={(e) => setOvertimeHours(e.target.value)} /></Field>
        </div>
        <Field label="Notes">
          <RichTextEditor value={notes} onChange={setNotes} placeholder="Shift or exception remarks..." compact />
        </Field>
        <div className="flex justify-end gap-2 pt-2 border-t border-slate-200">
          <Button variant="secondary" onClick={onClose}>Cancel</Button>
          <Button type="submit" disabled={saving}>{saving ? 'Saving...' : 'Save Attendance'}</Button>
        </div>
      </form>
    </Modal>
  );
}

export function NewLeaveModal({
  open,
  businessId,
  employees,
  leaveTypes,
  onClose,
  onSaved,
  onNotify,
}: {
  open: boolean;
  businessId: string;
  employees: EmployeeItem[];
  leaveTypes: LeaveTypeItem[];
  onClose: () => void;
  onSaved: () => void;
  onNotify: (t: 'success' | 'error', m: string) => void;
}) {
  const [employeeId, setEmployeeId] = useState('');
  const [leaveTypeId, setLeaveTypeId] = useState('');
  const [startDate, setStartDate] = useState(todayStr());
  const [endDate, setEndDate] = useState(todayStr());
  const [totalDays, setTotalDays] = useState('1');
  const [reason, setReason] = useState('');
  const [saving, setSaving] = useState(false);

  useEffect(() => {
    if (open) {
      if (!employeeId && employees.length > 0) setEmployeeId(employees[0].id);
      if (!leaveTypeId && leaveTypes.length > 0) setLeaveTypeId(leaveTypes[0].id);
    }
  }, [open, employeeId, employees, leaveTypeId, leaveTypes]);

  const submit = async (e: React.FormEvent) => {
    e.preventDefault();
    setSaving(true);
    try {
      await apiRequest(`/api/v1/businesses/${businessId}/hrm/leaves`, {
        method: 'POST',
        body: JSON.stringify({ employeeId, leaveTypeId, startDate, endDate, totalDays, reason: reason || null }),
      });
      onNotify('success', 'Leave request submitted.');
      setReason('');
      onSaved();
      onClose();
    } catch (err) {
      onNotify('error', err instanceof Error ? err.message : 'Unable to submit leave request.');
    } finally {
      setSaving(false);
    }
  };

  return (
    <Modal open={open} title="Submit Leave Request" onClose={onClose} maxWidth="max-w-lg">
      <form onSubmit={submit} className="space-y-4">
        <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
          <Field label="Employee" required>
            <Select value={employeeId} onChange={(e) => setEmployeeId(e.target.value)} required>
              {employees.map((e) => <option key={e.id} value={e.id}>{e.employeeCode} — {e.fullName}</option>)}
            </Select>
          </Field>
          <Field label="Leave Type" required>
            <Select value={leaveTypeId} onChange={(e) => setLeaveTypeId(e.target.value)} required>
              {leaveTypes.map((lt) => <option key={lt.id} value={lt.id}>{lt.name} ({lt.isPaid ? 'Paid' : 'Unpaid'})</option>)}
            </Select>
          </Field>
        </div>
        <div className="grid grid-cols-3 gap-3">
          <Field label="Start Date" required><Input type="date" value={startDate} onChange={(e) => setStartDate(e.target.value)} required /></Field>
          <Field label="End Date" required><Input type="date" value={endDate} onChange={(e) => setEndDate(e.target.value)} required /></Field>
          <Field label="Days" required><Input type="number" step="0.5" min="0.5" value={totalDays} onChange={(e) => setTotalDays(e.target.value)} required /></Field>
        </div>
        <Field label="Reason">
          <RichTextEditor value={reason} onChange={setReason} placeholder="Brief leave justification or handover plan..." compact />
        </Field>
        <div className="flex justify-end gap-2 pt-2 border-t border-slate-200">
          <Button variant="secondary" onClick={onClose}>Cancel</Button>
          <Button type="submit" disabled={saving}>{saving ? 'Submitting...' : 'Submit Request'}</Button>
        </div>
      </form>
    </Modal>
  );
}

export function NewLoanModal({
  open,
  businessId,
  employees,
  onClose,
  onSaved,
  onNotify,
}: {
  open: boolean;
  businessId: string;
  employees: EmployeeItem[];
  onClose: () => void;
  onSaved: () => void;
  onNotify: (t: 'success' | 'error', m: string) => void;
}) {
  const [employeeId, setEmployeeId] = useState('');
  const [loanType, setLoanType] = useState<'ADVANCE' | 'LOAN'>('ADVANCE');
  const [principalAmount, setPrincipalAmount] = useState('');
  const [monthlyDeduction, setMonthlyDeduction] = useState('');
  const [reason, setReason] = useState('');
  const [saving, setSaving] = useState(false);

  useEffect(() => {
    if (open && !employeeId && employees.length > 0) setEmployeeId(employees[0].id);
  }, [open, employeeId, employees]);

  const submit = async (e: React.FormEvent) => {
    e.preventDefault();
    setSaving(true);
    try {
      await apiRequest(`/api/v1/businesses/${businessId}/hrm/loans`, {
        method: 'POST',
        body: JSON.stringify({ employeeId, loanType, principalAmount, monthlyDeduction, reason: reason || null }),
      });
      onNotify('success', 'Staff loan / advance request recorded.');
      setPrincipalAmount('');
      setMonthlyDeduction('');
      setReason('');
      onSaved();
      onClose();
    } catch (err) {
      onNotify('error', err instanceof Error ? err.message : 'Unable to save loan request.');
    } finally {
      setSaving(false);
    }
  };

  return (
    <Modal open={open} title="New Staff Loan or Salary Advance" subtitle="Automatically deducted across payroll runs once disbursed." onClose={onClose} maxWidth="max-w-lg">
      <form onSubmit={submit} className="space-y-4">
        <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
          <Field label="Employee" required>
            <Select value={employeeId} onChange={(e) => setEmployeeId(e.target.value)} required>
              {employees.map((e) => <option key={e.id} value={e.id}>{e.employeeCode} — {e.fullName}</option>)}
            </Select>
          </Field>
          <Field label="Type" required>
            <Select value={loanType} onChange={(e) => setLoanType(e.target.value as 'ADVANCE' | 'LOAN')}>
              <option value="ADVANCE">Salary Advance</option>
              <option value="LOAN">Staff Loan</option>
            </Select>
          </Field>
        </div>
        <div className="grid grid-cols-2 gap-4">
          <Field label="Principal Amount" required><Input type="number" step="0.01" min="0.01" value={principalAmount} onChange={(e) => setPrincipalAmount(e.target.value)} required /></Field>
          <Field label="Monthly Payroll Deduction" required><Input type="number" step="0.01" min="0.01" value={monthlyDeduction} onChange={(e) => setMonthlyDeduction(e.target.value)} required /></Field>
        </div>
        <Field label="Purpose / Terms">
          <RichTextEditor value={reason} onChange={setReason} placeholder="Repayment agreement or request reason..." compact />
        </Field>
        <div className="flex justify-end gap-2 pt-2 border-t border-slate-200">
          <Button variant="secondary" onClick={onClose}>Cancel</Button>
          <Button type="submit" disabled={saving}>{saving ? 'Saving...' : 'Create Request'}</Button>
        </div>
      </form>
    </Modal>
  );
}

export function DisburseLoanModal({
  loan,
  businessId,
  currency,
  bankAccounts,
  onClose,
  onSaved,
  onNotify,
}: {
  loan: EmployeeLoanItem | null;
  businessId: string;
  currency: string;
  bankAccounts: SimpleBankOption[];
  onClose: () => void;
  onSaved: () => void;
  onNotify: (t: 'success' | 'error', m: string) => void;
}) {
  const [paidFromAccountId, setPaidFromAccountId] = useState('');
  const [disbursedDate, setDisbursedDate] = useState(todayStr());
  const [saving, setSaving] = useState(false);

  useEffect(() => {
    if (loan && bankAccounts.length > 0) setPaidFromAccountId(bankAccounts[0].glAccountId);
  }, [loan, bankAccounts]);

  if (!loan) return null;

  const submit = async (e: React.FormEvent) => {
    e.preventDefault();
    setSaving(true);
    try {
      await apiRequest(`/api/v1/businesses/${businessId}/hrm/loans/${loan.id}/disburse`, {
        method: 'POST',
        body: JSON.stringify({ paidFromAccountId, disbursedDate }),
      });
      onNotify('success', `Disbursed ${loan.loanNumber} and posted to GL 1150 Staff Loans & Advances.`);
      onSaved();
      onClose();
    } catch (err) {
      onNotify('error', err instanceof Error ? err.message : 'Unable to disburse loan.');
    } finally {
      setSaving(false);
    }
  };

  return (
    <Modal open={Boolean(loan)} title={`Disburse ${loan.loanNumber}`} subtitle={`${loan.employeeName} — ${formatMoney(loan.principalAmount, currency)}`} onClose={onClose} maxWidth="max-w-md">
      <form onSubmit={submit} className="space-y-4">
        <Field label="Disburse From Account" required>
          <Select value={paidFromAccountId} onChange={(e) => setPaidFromAccountId(e.target.value)} required>
            {bankAccounts.map((b) => <option key={b.id} value={b.glAccountId}>{b.name} ({b.glCode})</option>)}
          </Select>
        </Field>
        <Field label="Disbursement Date" required><Input type="date" value={disbursedDate} onChange={(e) => setDisbursedDate(e.target.value)} required /></Field>
        <div className="flex justify-end gap-2 pt-2 border-t border-slate-200">
          <Button variant="secondary" onClick={onClose}>Cancel</Button>
          <Button type="submit" disabled={saving}>{saving ? 'Posting...' : 'Disburse & Post GL'}</Button>
        </div>
      </form>
    </Modal>
  );
}

export function GeneratePayrollModal({
  open,
  businessId,
  onClose,
  onSaved,
  onNotify,
}: {
  open: boolean;
  businessId: string;
  onClose: () => void;
  onSaved: () => void;
  onNotify: (t: 'success' | 'error', m: string) => void;
}) {
  const now = new Date();
  const [periodYear, setPeriodYear] = useState(String(now.getFullYear()));
  const [periodMonth, setPeriodMonth] = useState(String(now.getMonth() + 1));
  const [payDate, setPayDate] = useState(todayStr());
  const [notes, setNotes] = useState('');
  const [saving, setSaving] = useState(false);

  const submit = async (e: React.FormEvent) => {
    e.preventDefault();
    setSaving(true);
    try {
      await apiRequest(`/api/v1/businesses/${businessId}/hrm/payroll-runs`, {
        method: 'POST',
        body: JSON.stringify({ periodYear: Number(periodYear), periodMonth: Number(periodMonth), payDate, notes: notes || null }),
      });
      onNotify('success', 'Draft payroll run generated with PAYE, NSSF, SDL, WCF and loan deductions.');
      setNotes('');
      onSaved();
      onClose();
    } catch (err) {
      onNotify('error', err instanceof Error ? err.message : 'Unable to generate payroll run.');
    } finally {
      setSaving(false);
    }
  };

  return (
    <Modal open={open} title="Generate Monthly Payroll Run" subtitle="Calculates progressive Tanzania PAYE, NSSF, SDL, WCF, attendance overtime and active loans." onClose={onClose} maxWidth="max-w-md">
      <form onSubmit={submit} className="space-y-4">
        <div className="grid grid-cols-2 gap-4">
          <Field label="Year" required><Input type="number" min="2020" max="2100" value={periodYear} onChange={(e) => setPeriodYear(e.target.value)} required /></Field>
          <Field label="Month" required>
            <Select value={periodMonth} onChange={(e) => setPeriodMonth(e.target.value)}>
              {['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'].map((m, i) => (
                <option key={m} value={String(i + 1)}>{i + 1} — {m}</option>
              ))}
            </Select>
          </Field>
        </div>
        <Field label="Pay Date" required><Input type="date" value={payDate} onChange={(e) => setPayDate(e.target.value)} required /></Field>
        <Field label="Payroll Notes">
          <RichTextEditor value={notes} onChange={setNotes} placeholder="Optional batch notes..." compact />
        </Field>
        <div className="flex justify-end gap-2 pt-2 border-t border-slate-200">
          <Button variant="secondary" onClick={onClose}>Cancel</Button>
          <Button type="submit" disabled={saving}>{saving ? 'Calculating...' : 'Generate Draft Run'}</Button>
        </div>
      </form>
    </Modal>
  );
}

export function PayPayrollModal({
  run,
  businessId,
  currency,
  bankAccounts,
  onClose,
  onSaved,
  onNotify,
}: {
  run: PayrollRunItem | null;
  businessId: string;
  currency: string;
  bankAccounts: SimpleBankOption[];
  onClose: () => void;
  onSaved: () => void;
  onNotify: (t: 'success' | 'error', m: string) => void;
}) {
  const [paidFromAccountId, setPaidFromAccountId] = useState('');
  const [paymentDate, setPaymentDate] = useState(todayStr());
  const [paymentReference, setPaymentReference] = useState('');
  const [saving, setSaving] = useState(false);

  useEffect(() => {
    if (run && bankAccounts.length > 0) setPaidFromAccountId(bankAccounts[0].glAccountId);
  }, [run, bankAccounts]);

  if (!run) return null;

  const submit = async (e: React.FormEvent) => {
    e.preventDefault();
    setSaving(true);
    try {
      await apiRequest(`/api/v1/businesses/${businessId}/hrm/payroll-runs/${run.id}/pay`, {
        method: 'POST',
        body: JSON.stringify({ paidFromAccountId, paymentDate, paymentReference: paymentReference.trim() }),
      });
      onNotify('success', `Net salaries disbursed for ${run.runNumber} and posted to GL.`);
      setPaymentReference('');
      onSaved();
      onClose();
    } catch (err) {
      onNotify('error', err instanceof Error ? err.message : 'Unable to disburse payroll.');
    } finally {
      setSaving(false);
    }
  };

  return (
    <Modal open={Boolean(run)} title={`Disburse Payroll ${run.runNumber}`} subtitle={`Net Payout: ${formatMoney(run.totalNet, currency)} (Dr 2200 / Cr Bank)`} onClose={onClose} maxWidth="max-w-md">
      <form onSubmit={submit} className="space-y-4">
        <Field label="Disburse From Account" required>
          <Select value={paidFromAccountId} onChange={(e) => setPaidFromAccountId(e.target.value)} required>
            {bankAccounts.map((b) => <option key={b.id} value={b.glAccountId}>{b.name} ({b.glCode})</option>)}
          </Select>
        </Field>
        <div className="grid grid-cols-2 gap-4">
          <Field label="Payment Date" required><Input type="date" value={paymentDate} onChange={(e) => setPaymentDate(e.target.value)} required /></Field>
          <Field label="Batch / Bank Ref #" required><Input value={paymentReference} onChange={(e) => setPaymentReference(e.target.value)} placeholder="EFT-SAL-..." required /></Field>
        </div>
        <div className="flex justify-end gap-2 pt-2 border-t border-slate-200">
          <Button variant="secondary" onClick={onClose}>Cancel</Button>
          <Button type="submit" disabled={saving}>{saving ? 'Posting...' : 'Confirm Salary Payout'}</Button>
        </div>
      </form>
    </Modal>
  );
}

export function PayslipPrintModal({
  payslip,
  run,
  currency,
  onClose,
}: {
  payslip: PayslipItem | null;
  run: PayrollRunItem | null;
  currency: string;
  onClose: () => void;
}) {
  if (!payslip) return null;
  return (
    <Modal open={Boolean(payslip)} title={`Payslip ${payslip.payslipNumber}`} subtitle={`${payslip.employeeCode} — ${payslip.employeeName}`} onClose={onClose} maxWidth="max-w-lg">
      <div className="space-y-4 text-sm">
        <div className="flex justify-between items-center border-b border-slate-200 pb-3">
          <div>
            <p className="font-semibold text-slate-900">{payslip.employeeName}</p>
            <p className="text-xs font-mono text-slate-500">{payslip.employeeCode}{run ? ` · Period ${run.periodYear}-${String(run.periodMonth).padStart(2, '0')}` : ''}</p>
          </div>
          <Button size="sm" variant="secondary" className="no-print" onClick={() => window.print()}>
            <Printer className="h-3.5 w-3.5" /> Print
          </Button>
        </div>
        <div className="space-y-1.5 text-xs">
          <p className="font-semibold text-slate-700">Earnings</p>
          <div className="flex justify-between"><span>Basic Salary</span><span className="font-mono tabular-nums">{formatMoney(payslip.basicSalary, currency)}</span></div>
          {Number(payslip.allowancesTotal) > 0 && <div className="flex justify-between"><span>Allowances</span><span className="font-mono tabular-nums">{formatMoney(payslip.allowancesTotal, currency)}</span></div>}
          {Number(payslip.overtimePay) > 0 && <div className="flex justify-between"><span>Overtime ({payslip.overtimeHours} hrs)</span><span className="font-mono tabular-nums">{formatMoney(payslip.overtimePay, currency)}</span></div>}
          {Number(payslip.commissionPay) > 0 && <div className="flex justify-between"><span>Commissions</span><span className="font-mono tabular-nums">{formatMoney(payslip.commissionPay, currency)}</span></div>}
          <div className="flex justify-between font-semibold border-t border-slate-200 pt-1"><span>Gross Salary</span><span className="font-mono tabular-nums">{formatMoney(payslip.grossSalary, currency)}</span></div>
        </div>
        <div className="space-y-1.5 text-xs">
          <p className="font-semibold text-slate-700">Deductions</p>
          <div className="flex justify-between"><span>NSSF (Employee)</span><span className="font-mono tabular-nums text-red-700">-{formatMoney(payslip.nssfEmployee, currency)}</span></div>
          <div className="flex justify-between"><span>Taxable Income</span><span className="font-mono tabular-nums text-slate-500">{formatMoney(payslip.taxableIncome, currency)}</span></div>
          <div className="flex justify-between"><span>PAYE Tax</span><span className="font-mono tabular-nums text-red-700">-{formatMoney(payslip.payeTax, currency)}</span></div>
          {Number(payslip.otherDeductions) > 0 && <div className="flex justify-between"><span>Other Deductions</span><span className="font-mono tabular-nums text-red-700">-{formatMoney(payslip.otherDeductions, currency)}</span></div>}
          {Number(payslip.loanDeduction) > 0 && <div className="flex justify-between"><span>Loan / Advance Recovery</span><span className="font-mono tabular-nums text-red-700">-{formatMoney(payslip.loanDeduction, currency)}</span></div>}
        </div>
        <div className="flex justify-between items-center rounded-lg bg-slate-50 border border-slate-200 px-4 py-3 font-bold">
          <span>Net Pay</span>
          <span className="font-mono text-base tabular-nums text-emerald-800">{formatMoney(payslip.netSalary, currency)}</span>
        </div>
        <div className="text-[11px] text-slate-500 border-t border-slate-100 pt-2 space-y-0.5">
          <p>Employer Contributions: NSSF {formatMoney(payslip.nssfEmployer, currency)} · SDL {formatMoney(payslip.sdlEmployer, currency)} · WCF {formatMoney(payslip.wcfEmployer, currency)}</p>
        </div>
      </div>
    </Modal>
  );
}

export function NewSalaryComponentModal({
  open,
  businessId,
  onClose,
  onSaved,
  onNotify,
}: {
  open: boolean;
  businessId: string;
  onClose: () => void;
  onSaved: () => void;
  onNotify: (t: 'success' | 'error', m: string) => void;
}) {
  const [code, setCode] = useState('');
  const [name, setName] = useState('');
  const [componentType, setComponentType] = useState<'ALLOWANCE' | 'DEDUCTION'>('ALLOWANCE');
  const [calculationType, setCalculationType] = useState<'FIXED' | 'PERCENT_OF_BASIC'>('FIXED');
  const [defaultValue, setDefaultValue] = useState('0');
  const [isTaxable, setIsTaxable] = useState(true);
  const [autoCode, setAutoCode] = useState(true);
  const [saving, setSaving] = useState(false);

  const submit = async (e: React.FormEvent) => {
    e.preventDefault();
    setSaving(true);
    try {
      await apiRequest(`/api/v1/businesses/${businessId}/hrm/salary-components`, {
        method: 'POST',
        body: JSON.stringify({ code, name, componentType, calculationType, defaultValue, isTaxable }),
      });
      onNotify('success', `Salary component ${name} added.`);
      setCode('');
      setName('');
      setAutoCode(true);
      onSaved();
      onClose();
    } catch (err) {
      onNotify('error', err instanceof Error ? err.message : 'Unable to save component.');
    } finally {
      setSaving(false);
    }
  };

  return (
    <Modal open={open} title="New Allowance / Deduction Component" onClose={onClose} maxWidth="max-w-md">
      <form onSubmit={submit} className="space-y-4">
        <div className="grid grid-cols-2 gap-4">
          <Field label="Code" hint={autoCode ? 'Auto from name' : 'Custom code'}>
            <Input
              value={code}
              onChange={(e) => {
                setAutoCode(false);
                setCode(e.target.value.toUpperCase());
              }}
              placeholder="Auto-generated if blank"
            />
          </Field>
          <Field label="Type" required>
            <Select value={componentType} onChange={(e) => setComponentType(e.target.value as 'ALLOWANCE' | 'DEDUCTION')}>
              <option value="ALLOWANCE">Allowance</option>
              <option value="DEDUCTION">Deduction</option>
            </Select>
          </Field>
        </div>
        <Field label="Name" required>
          <Input
            value={name}
            onChange={(e) => {
              const nextName = e.target.value;
              setName(nextName);
              if (autoCode) setCode(nextName.trim() ? generateUpperSnakeCode(nextName, [], 30) : '');
            }}
            placeholder="e.g. Performance Bonus"
            required
          />
        </Field>
        <div className="grid grid-cols-2 gap-4">
          <Field label="Calculation">
            <Select value={calculationType} onChange={(e) => setCalculationType(e.target.value as 'FIXED' | 'PERCENT_OF_BASIC')}>
              <option value="FIXED">Fixed Amount</option>
              <option value="PERCENT_OF_BASIC">% of Basic</option>
            </Select>
          </Field>
          <Field label="Default Value"><Input type="number" step="0.01" min="0" value={defaultValue} onChange={(e) => setDefaultValue(e.target.value)} /></Field>
        </div>
        <label className="flex items-center gap-2 text-xs text-slate-700 cursor-pointer">
          <input type="checkbox" checked={isTaxable} onChange={(e) => setIsTaxable(e.target.checked)} />
          Include in PAYE taxable income
        </label>
        <div className="flex justify-end gap-2 pt-2 border-t border-slate-200">
          <Button variant="secondary" onClick={onClose}>Cancel</Button>
          <Button type="submit" disabled={saving}>{saving ? 'Saving...' : 'Create Component'}</Button>
        </div>
      </form>
    </Modal>
  );
}

export function EmployeeDetailModal({
  employee,
  employees,
  businessId,
  currency,
  salaryComponents,
  canCreate = false,
  canEdit,
  canApprove = false,
  onClose,
  onNotify,
}: {
  employee: EmployeeItem | null;
  employees: EmployeeItem[];
  businessId: string;
  currency: string;
  salaryComponents: SalaryComponentItem[];
  canCreate?: boolean;
  canEdit: boolean;
  canApprove?: boolean;
  onClose: () => void;
  onNotify: (t: 'success' | 'error', m: string) => void;
}) {
  const [detail, setDetail] = useState<{
    contracts: Array<{ id: string; contractNumber: string; contractType: string; startDate: string; baseSalary: string; status: string }>;
    salaryComponents: Array<{ id: string; code: string; name: string; componentType: string; calculationType: string; overrideValue: string }>;
    history: Array<{ id: string; eventType: string; eventDate: string; summary: string }>;
    reviews: Array<{ id: string; reviewPeriod: string; reviewDate: string; rating: number }>;
    payslips: PayslipItem[];
  } | null>(null);
  const [empDocs, setEmpDocs] = useState<EmployeeDocumentItem[]>([]);
  const [tpls, setTpls] = useState<HrDocumentTemplateItem[]>([]);
  const [openGenDoc, setOpenGenDoc] = useState(false);
  const [viewDoc, setViewDoc] = useState<EmployeeDocumentItem | null>(null);
  const [compId, setCompId] = useState('');
  const [compVal, setCompVal] = useState('');
  const [revPeriod, setRevPeriod] = useState('Q4 2026');
  const [revRating, setRevRating] = useState('4');

  const load = async () => {
    if (!employee) return;
    try {
      const [data, docRes, tplRes] = await Promise.all([
        apiRequest<NonNullable<typeof detail>>(`/api/v1/businesses/${businessId}/hrm/employees/${employee.id}/detail`),
        apiRequest<{ documents: EmployeeDocumentItem[] }>(`/api/v1/businesses/${businessId}/hrm/documents?employeeId=${employee.id}`).catch(() => ({ documents: [] })),
        apiRequest<{ templates: HrDocumentTemplateItem[] }>(`/api/v1/businesses/${businessId}/hrm/document-templates`).catch(() => ({ templates: [] })),
      ]);
      setDetail(data);
      setEmpDocs(docRes.documents);
      setTpls(tplRes.templates);
    } catch (err) {
      onNotify('error', err instanceof Error ? err.message : 'Unable to load employee profile.');
    }
  };

  useEffect(() => {
    if (employee) {
      load();
      if (salaryComponents.length > 0 && !compId) setCompId(salaryComponents[0].id);
    }
  }, [employee?.id]); // eslint-disable-line react-hooks/exhaustive-deps

  if (!employee) return null;

  const assignComp = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!compId || !compVal) return;
    try {
      await apiRequest(`/api/v1/businesses/${businessId}/hrm/employees/${employee.id}/components`, {
        method: 'POST',
        body: JSON.stringify({ componentId: compId, overrideValue: compVal }),
      });
      onNotify('success', 'Recurring salary component updated.');
      setCompVal('');
      await load();
    } catch (err) {
      onNotify('error', err instanceof Error ? err.message : 'Unable to assign component.');
    }
  };

  const addReview = async (e: React.FormEvent) => {
    e.preventDefault();
    try {
      await apiRequest(`/api/v1/businesses/${businessId}/hrm/employees/${employee.id}/reviews`, {
        method: 'POST',
        body: JSON.stringify({ reviewPeriod: revPeriod, reviewDate: todayStr(), rating: Number(revRating) }),
      });
      onNotify('success', 'Performance review logged.');
      await load();
    } catch (err) {
      onNotify('error', err instanceof Error ? err.message : 'Unable to log review.');
    }
  };

  return (
    <Modal open={Boolean(employee)} title={`${employee.fullName}`} subtitle={`${employee.employeeCode} · ${employee.positionTitle || employee.employmentType} · Base ${formatMoney(employee.baseSalary, currency)}`} onClose={onClose} maxWidth="max-w-3xl">
      <div className="space-y-5 text-xs">
        <div className="grid grid-cols-2 sm:grid-cols-4 gap-3 bg-slate-50 border border-slate-200 rounded-lg p-3">
          <div><span className="text-slate-500 block">NIDA</span><span className="font-mono">{employee.nationalId || '—'}</span></div>
          <div><span className="text-slate-500 block">TIN</span><span className="font-mono">{employee.tinNumber || '—'}</span></div>
          <div><span className="text-slate-500 block">NSSF / PSSSF</span><span className="font-mono">{employee.socialSecurityNumber || '—'}</span></div>
          <div><span className="text-slate-500 block">Bank / Mobile</span><span className="font-mono">{employee.bankAccountNumber || employee.mobileMoneyNumber || '—'}</span></div>
        </div>

        <div className="space-y-2">
          <h4 className="font-semibold text-slate-900">Recurring Allowances & Deductions</h4>
          {detail?.salaryComponents.length ? (
            <div className="divide-y divide-slate-100 border border-slate-200 rounded-lg">
              {detail.salaryComponents.map((c) => (
                <div key={c.id} className="px-3 py-2 flex justify-between">
                  <span>{c.name} ({c.componentType})</span>
                  <span className="font-mono">{c.calculationType === 'PERCENT_OF_BASIC' ? `${Number(c.overrideValue)}%` : formatMoney(c.overrideValue, currency)}</span>
                </div>
              ))}
            </div>
          ) : <p className="text-slate-400">No recurring allowances or deductions assigned yet.</p>}
          {canEdit && salaryComponents.length > 0 && (
            <form onSubmit={assignComp} className="flex flex-wrap gap-2 items-end pt-1">
              <Select value={compId} onChange={(e) => setCompId(e.target.value)} className="w-56">
                {salaryComponents.map((sc) => <option key={sc.id} value={sc.id}>{sc.name} ({sc.componentType})</option>)}
              </Select>
              <Input type="number" step="0.01" min="0" value={compVal} onChange={(e) => setCompVal(e.target.value)} placeholder="Amount or %" className="w-36" />
              <Button size="sm" type="submit" variant="secondary">Assign</Button>
            </form>
          )}
        </div>

        <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
          <div className="space-y-2">
            <h4 className="font-semibold text-slate-900">Performance Reviews</h4>
            {detail?.reviews.length ? (
              <div className="divide-y divide-slate-100 border border-slate-200 rounded-lg">
                {detail.reviews.map((r) => (
                  <div key={r.id} className="px-3 py-2 flex justify-between">
                    <span>{r.reviewPeriod} ({r.reviewDate})</span>
                    <span className="font-semibold">{r.rating} / 5</span>
                  </div>
                ))}
              </div>
            ) : <p className="text-slate-400">No performance reviews yet.</p>}
            {canEdit && (
              <form onSubmit={addReview} className="flex gap-2">
                <Input value={revPeriod} onChange={(e) => setRevPeriod(e.target.value)} placeholder="Period" className="w-28" />
                <Select value={revRating} onChange={(e) => setRevRating(e.target.value)} className="w-20">
                  {[1, 2, 3, 4, 5].map((n) => <option key={n} value={String(n)}>{n}/5</option>)}
                </Select>
                <Button size="sm" type="submit" variant="secondary">Log</Button>
              </form>
            )}
          </div>
          <div className="space-y-2">
            <h4 className="font-semibold text-slate-900">Employee History Timeline</h4>
            <div className="max-h-40 overflow-y-auto divide-y divide-slate-100 border border-slate-200 rounded-lg">
              {(detail?.history ?? []).map((h) => (
                <div key={h.id} className="px-3 py-2">
                  <span className="font-mono text-[10px] text-slate-400 mr-2">{h.eventDate}</span>
                  <span className="text-slate-700">{h.summary}</span>
                </div>
              ))}
            </div>
          </div>
        </div>

        <div className="space-y-2">
          <div className="flex items-center justify-between">
            <h4 className="font-semibold text-slate-900">HR Documents &amp; Letters</h4>
            {canCreate && (
              <Button size="sm" variant="secondary" onClick={() => setOpenGenDoc(true)}>
                Generate from Template
              </Button>
            )}
          </div>
          {empDocs.length > 0 ? (
            <div className="divide-y divide-slate-100 border border-slate-200 rounded-lg">
              {empDocs.map((d) => (
                <div key={d.id} className="px-3 py-2 flex items-center justify-between gap-2">
                  <div className="min-w-0">
                    <span className="font-medium text-slate-900">{d.title}</span>
                    <span className="block font-mono text-[10px] text-slate-400">{d.documentNumber} · {d.issueDate}</span>
                  </div>
                  <div className="flex items-center gap-2 shrink-0">
                    <StatusText status={d.status} />
                    <Button size="sm" variant="ghost" onClick={() => setViewDoc(d)}>View</Button>
                  </div>
                </div>
              ))}
            </div>
          ) : (
            <p className="text-slate-400">No HR documents issued for this employee yet.</p>
          )}
        </div>
      </div>

      <GenerateHrDocumentModal
        open={openGenDoc}
        businessId={businessId}
        employees={employees}
        templates={tpls}
        presetEmployeeId={employee.id}
        onClose={() => setOpenGenDoc(false)}
        onSaved={load}
        onNotify={onNotify}
      />
      <HrDocumentViewerModal
        document={viewDoc}
        businessId={businessId}
        canApprove={canApprove}
        canEdit={canEdit}
        onClose={() => setViewDoc(null)}
        onChanged={load}
        onNotify={onNotify}
      />
    </Modal>
  );
}
