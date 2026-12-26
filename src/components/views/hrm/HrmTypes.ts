export interface HrmSummary {
  activeEmployees: number;
  monthlyBasePayroll: string;
  pendingLeaves: number;
  presentToday: number;
  outstandingLoans: string;
  lastPayrollNet: string;
}

export interface JobPositionItem {
  id: string;
  code: string;
  title: string;
  description: string | null;
  departmentId: string | null;
  departmentName: string | null;
  minSalary: string;
  maxSalary: string;
  isActive: boolean;
}

export interface EmployeeItem {
  id: string;
  employeeCode: string;
  firstName: string;
  lastName: string;
  fullName: string;
  email: string | null;
  phone: string | null;
  nationalId: string | null;
  tinNumber: string | null;
  socialSecurityNumber: string | null;
  employmentType: string;
  hireDate: string;
  contractEndDate: string | null;
  baseSalary: string;
  payFrequency: string;
  paymentMethod: string;
  bankName: string | null;
  bankAccountNumber: string | null;
  mobileMoneyNumber: string | null;
  status: string;
  departmentId: string | null;
  departmentName: string | null;
  positionId: string | null;
  positionTitle: string | null;
  branchId: string | null;
  notes: string | null;
}

export interface SalaryComponentItem {
  id: string;
  code: string;
  name: string;
  componentType: 'ALLOWANCE' | 'DEDUCTION' | string;
  calculationType: 'FIXED' | 'PERCENT_OF_BASIC' | string;
  defaultValue: string;
  isTaxable: boolean;
  isActive: boolean;
  description: string | null;
}

export interface LeaveTypeItem {
  id: string;
  code: string;
  name: string;
  annualDays: number;
  isPaid: boolean;
  isActive: boolean;
}

export interface PayeBracket {
  upTo: number | null;
  rate: number;
  baseTax: number;
}

export interface PayrollSettingsData {
  businessId: string;
  payeBracketsJson: PayeBracket[];
  nssfEmployeeRate: string;
  nssfEmployerRate: string;
  sdlEmployerRate: string;
  wcfEmployerRate: string;
  deductNssfBeforePaye: boolean;
  overtimeMultiplier: string;
  standardMonthlyHours: string;
}

export interface AttendanceRecordItem {
  id: string;
  employeeId: string;
  employeeCode: string;
  employeeName: string;
  attendanceDate: string;
  status: string;
  checkInTime: string | null;
  checkOutTime: string | null;
  hoursWorked: string;
  overtimeHours: string;
  notes: string | null;
}

export interface LeaveRequestItem {
  id: string;
  requestNumber: string;
  startDate: string;
  endDate: string;
  totalDays: string;
  reason: string | null;
  status: string;
  reviewNotes: string | null;
  employeeCode: string;
  employeeName: string;
  leaveTypeName: string;
  isPaid: boolean;
}

export interface EmployeeLoanItem {
  id: string;
  loanNumber: string;
  loanType: string;
  principalAmount: string;
  monthlyDeduction: string;
  balanceRemaining: string;
  disbursedDate: string | null;
  reason: string | null;
  status: string;
  employeeCode: string;
  employeeName: string;
}

export interface PayrollRunItem {
  id: string;
  runNumber: string;
  periodYear: number;
  periodMonth: number;
  periodStart: string;
  periodEnd: string;
  payDate: string;
  employeeCount: number;
  totalBasic: string;
  totalAllowances: string;
  totalOvertime: string;
  totalCommissions: string;
  totalGross: string;
  totalNssfEmployee: string;
  totalPaye: string;
  totalOtherDeductions: string;
  totalLoanDeductions: string;
  totalNet: string;
  totalNssfEmployer: string;
  totalSdlEmployer: string;
  totalWcfEmployer: string;
  totalEmployerCost: string;
  status: string;
  accrualJournalEntryId: string | null;
  paymentJournalEntryId: string | null;
}

export interface PayslipItem {
  id: string;
  payslipNumber: string;
  employeeId: string;
  employeeCode: string;
  employeeName: string;
  basicSalary: string;
  allowancesTotal: string;
  overtimeHours: string;
  overtimePay: string;
  commissionPay: string;
  grossSalary: string;
  nssfEmployee: string;
  taxableIncome: string;
  payeTax: string;
  otherDeductions: string;
  loanDeduction: string;
  netSalary: string;
  nssfEmployer: string;
  sdlEmployer: string;
  wcfEmployer: string;
  breakdownJson?: {
    allowances: Array<{ code: string; name: string; amount: string; taxable: boolean }>;
    deductions: Array<{ code: string; name: string; amount: string }>;
    loans: Array<{ loanId: string; loanNumber: string; amount: string }>;
  } | null;
}

export interface SimpleBankOption {
  id: string;
  name: string;
  glCode: string;
  glAccountId: string;
}

export interface SimpleDepartmentOption {
  id: string;
  name: string;
  code: string;
}

export interface MergeFieldItem {
  key: string;
  label: string;
}

export interface HrDocumentTemplateItem {
  id: string;
  code: string;
  name: string;
  category: string;
  subject: string;
  bodyHtml: string;
  description: string | null;
  version: number;
  isActive: boolean;
  updatedAt: string;
}

export interface EmployeeDocumentItem {
  id: string;
  documentNumber: string;
  employeeId: string;
  employeeCode: string;
  employeeName: string;
  templateId: string | null;
  templateName: string | null;
  category: string;
  title: string;
  contentHtml: string;
  fileReference: string | null;
  status: 'DRAFT' | 'ISSUED' | 'SIGNED' | 'ARCHIVED' | string;
  issueDate: string;
  expiryDate: string | null;
  signedAt: string | null;
  notes: string | null;
  createdAt: string;
}

