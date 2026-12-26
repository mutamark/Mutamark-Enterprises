import { eq } from 'drizzle-orm';
import Decimal from 'decimal.js';
import { db } from '../../db/index.ts';
import { hrDocumentTemplates } from '../../db/schema.ts';
import { sanitizeRichTextServer } from '../../lib/rich-text.ts';
import type { DbTx } from './sequence.ts';

export const HR_DOCUMENT_CATEGORIES = [
  'OFFER',
  'CONTRACT',
  'ONBOARDING',
  'POLICY',
  'COMPENSATION',
  'DISCIPLINARY',
  'CERTIFICATE',
  'EXIT',
  'GENERAL',
] as const;

export const HR_TEMPLATE_MERGE_FIELDS = [
  { key: 'companyName', label: 'Company Name' },
  { key: 'companyAddress', label: 'Company Address' },
  { key: 'companyTin', label: 'Company TIN' },
  { key: 'currency', label: 'Currency' },
  { key: 'today', label: 'Today Date' },
  { key: 'issueDate', label: 'Issue Date' },
  { key: 'documentNumber', label: 'Document #' },
  { key: 'employeeCode', label: 'Employee Code' },
  { key: 'fullName', label: 'Full Name' },
  { key: 'firstName', label: 'First Name' },
  { key: 'lastName', label: 'Last Name' },
  { key: 'email', label: 'Email' },
  { key: 'phone', label: 'Phone' },
  { key: 'nationalId', label: 'NIDA Number' },
  { key: 'tinNumber', label: 'Employee TIN' },
  { key: 'socialSecurityNumber', label: 'NSSF / PSSSF #' },
  { key: 'position', label: 'Position / Title' },
  { key: 'department', label: 'Department' },
  { key: 'employmentType', label: 'Employment Type' },
  { key: 'hireDate', label: 'Hire / Start Date' },
  { key: 'contractEndDate', label: 'Contract End Date' },
  { key: 'baseSalary', label: 'Basic Salary' },
  { key: 'payFrequency', label: 'Pay Frequency' },
  { key: 'paymentMethod', label: 'Payment Method' },
  { key: 'bankName', label: 'Bank Name' },
  { key: 'bankAccountNumber', label: 'Bank Account #' },
  { key: 'mobileMoneyNumber', label: 'Mobile Money #' },
] as const;

export const DEFAULT_HR_DOCUMENT_TEMPLATES: Array<{
  code: string;
  name: string;
  category: (typeof HR_DOCUMENT_CATEGORIES)[number];
  subject: string;
  description: string;
  bodyHtml: string;
}> = [
  {
    code: 'OFFER_LETTER',
    name: 'Offer of Employment Letter',
    category: 'OFFER',
    subject: 'Offer of Employment — {{position}}',
    description: 'Standard conditional or unconditional employment offer letter with compensation summary.',
    bodyHtml: `<h2>{{companyName}}</h2>
<p><strong>Date:</strong> {{issueDate}} &nbsp;|&nbsp; <strong>Ref:</strong> {{documentNumber}}</p>
<p><strong>To:</strong> {{fullName}} ({{employeeCode}})<br/><strong>Phone:</strong> {{phone}} &nbsp;|&nbsp; <strong>Email:</strong> {{email}}</p>
<h3>Subject: Offer of Employment — {{position}}</h3>
<p>Dear {{firstName}},</p>
<p>We are pleased to offer you the position of <strong>{{position}}</strong> in the <strong>{{department}}</strong> department at <strong>{{companyName}}</strong>, on a <strong>{{employmentType}}</strong> basis commencing on <strong>{{hireDate}}</strong>.</p>
<table><thead><tr><th>Term</th><th>Details</th></tr></thead><tbody>
<tr><td>Position / Title</td><td>{{position}}</td></tr>
<tr><td>Department</td><td>{{department}}</td></tr>
<tr><td>Employment Type</td><td>{{employmentType}}</td></tr>
<tr><td>Commencement Date</td><td>{{hireDate}}</td></tr>
<tr><td>Basic Monthly Salary</td><td>{{currency}} {{baseSalary}} (subject to applicable Tanzania statutory deductions: PAYE &amp; NSSF)</td></tr>
<tr><td>Payment Method</td><td>{{paymentMethod}}</td></tr>
</tbody></table>
<p>This offer is contingent upon submission of your NIDA copy, TIN certificate, academic credentials, and signed Employment Contract prior to your start date.</p>
<p>Please sign and return a copy of this letter to confirm your acceptance.</p>
<p><br/>Sincerely,<br/><strong>Human Resources Department</strong><br/>{{companyName}}</p>
<hr/>
<p><strong>Candidate Acceptance:</strong> ___________________________ &nbsp;&nbsp; <strong>Date:</strong> _______________</p>`,
  },
  {
    code: 'EMPLOYMENT_CONTRACT',
    name: 'Employment Contract (Tanzania)',
    category: 'CONTRACT',
    subject: 'Employment Contract — {{fullName}} ({{employeeCode}})',
    description: 'Structured written employment contract aligned with Tanzania Employment and Labour Relations Act essentials.',
    bodyHtml: `<h2>EMPLOYMENT CONTRACT</h2>
<p><strong>Document Ref:</strong> {{documentNumber}} &nbsp;|&nbsp; <strong>Date:</strong> {{issueDate}}</p>
<p>This Employment Contract is entered into between:</p>
<p><strong>EMPLOYER:</strong> {{companyName}}, {{companyAddress}} (TIN: {{companyTin}})</p>
<p><strong>EMPLOYEE:</strong> {{fullName}}, Employee Code: {{employeeCode}}, NIDA: {{nationalId}}, TIN: {{tinNumber}}, NSSF/PSSSF: {{socialSecurityNumber}}, Phone: {{phone}}.</p>
<h3>1. Appointment &amp; Duties</h3>
<p>The Employer appoints the Employee as <strong>{{position}}</strong> within the <strong>{{department}}</strong> department under a <strong>{{employmentType}}</strong> contract starting on <strong>{{hireDate}}</strong> (ending on {{contractEndDate}}, if fixed-term).</p>
<h3>2. Remuneration &amp; Statutory Deductions</h3>
<p>The Employee shall receive a basic salary of <strong>{{currency}} {{baseSalary}}</strong> paid <strong>{{payFrequency}}</strong> via <strong>{{paymentMethod}}</strong> ({{bankName}} {{bankAccountNumber}} {{mobileMoneyNumber}}). Statutory deductions including PAYE and NSSF shall be withheld in accordance with applicable Tanzania laws.</p>
<h3>3. Working Hours &amp; Leave</h3>
<p>Normal working hours shall follow company schedules consistent with statutory limits. Paid annual, sick, maternity, paternity, and compassionate leave shall accrue and be taken in accordance with the Tanzania Employment and Labour Relations Act and company HR policy.</p>
<h3>4. Confidentiality &amp; Termination</h3>
<p>The Employee agrees to protect confidential company information during and after employment. Either party may terminate this contract upon serving the statutory/contractual notice period or payment in lieu of notice.</p>
<p><br/><strong>For the Employer ({{companyName}}):</strong> ______________________ &nbsp; <strong>Date:</strong> __________</p>
<p><strong>Employee ({{fullName}}):</strong> ______________________ &nbsp; <strong>Date:</strong> __________</p>`,
  },
  {
    code: 'CONFIRMATION_LETTER',
    name: 'Probation Confirmation Letter',
    category: 'ONBOARDING',
    subject: 'Confirmation of Employment — {{fullName}}',
    description: 'Formal letter confirming permanent appointment after satisfactory completion of probation.',
    bodyHtml: `<h2>{{companyName}}</h2>
<p><strong>Date:</strong> {{issueDate}} &nbsp;|&nbsp; <strong>Ref:</strong> {{documentNumber}}</p>
<p><strong>To:</strong> {{fullName}} ({{employeeCode}})<br/><strong>Position:</strong> {{position}} — {{department}}</p>
<h3>Subject: Confirmation of Employment</h3>
<p>Dear {{firstName}},</p>
<p>Following a satisfactory review of your performance since joining on <strong>{{hireDate}}</strong>, management is pleased to confirm your appointment to the position of <strong>{{position}}</strong> in the <strong>{{department}}</strong> department effective <strong>{{issueDate}}</strong>.</p>
<p>Your basic monthly salary remains <strong>{{currency}} {{baseSalary}}</strong>, and all other terms and conditions of your Employment Contract continue to apply.</p>
<p>We congratulate you on your confirmation and look forward to your continued contribution to {{companyName}}.</p>
<p><br/>Yours sincerely,<br/><strong>Human Resources Department</strong><br/>{{companyName}}</p>`,
  },
  {
    code: 'NDA',
    name: 'Confidentiality & Non-Disclosure Agreement',
    category: 'POLICY',
    subject: 'Confidentiality & Non-Disclosure Agreement — {{fullName}}',
    description: 'Employee obligation to protect proprietary data, financial records, and customer information.',
    bodyHtml: `<h2>CONFIDENTIALITY &amp; NON-DISCLOSURE AGREEMENT</h2>
<p><strong>Date:</strong> {{issueDate}} &nbsp;|&nbsp; <strong>Ref:</strong> {{documentNumber}}</p>
<p>This Agreement is made between <strong>{{companyName}}</strong> ("Company") and <strong>{{fullName}}</strong>, Employee Code <strong>{{employeeCode}}</strong>, NIDA <strong>{{nationalId}}</strong> ("Employee").</p>
<h3>1. Confidential Information</h3>
<p>Confidential Information includes all customer and supplier lists, pricing schedules, financial statements, payroll records, trade secrets, software credentials, operational procedures, and business plans belonging to {{companyName}}.</p>
<h3>2. Non-Disclosure Obligations</h3>
<p>During employment and after separation, the Employee shall not disclose, copy, publish, or use any Confidential Information for personal gain or unauthorized third-party benefit.</p>
<h3>3. Return of Property</h3>
<p>Upon request or termination of employment, the Employee must immediately return all documents, devices, keys, access cards, and electronic records belonging to {{companyName}}.</p>
<p><br/><strong>Employee Signature ({{fullName}}):</strong> ______________________ &nbsp; <strong>Date:</strong> __________</p>
<p><strong>Authorized Representative ({{companyName}}):</strong> ______________________ &nbsp; <strong>Date:</strong> __________</p>`,
  },
  {
    code: 'WARNING_LETTER',
    name: 'Written Disciplinary Warning Letter',
    category: 'DISCIPLINARY',
    subject: 'Formal Written Warning — {{fullName}}',
    description: 'Documented disciplinary warning specifying conduct issue, expected improvement, and review window.',
    bodyHtml: `<h2>{{companyName}} — CONFIDENTIAL</h2>
<p><strong>Date:</strong> {{issueDate}} &nbsp;|&nbsp; <strong>Ref:</strong> {{documentNumber}}</p>
<p><strong>To:</strong> {{fullName}} ({{employeeCode}})<br/><strong>Position:</strong> {{position}} — {{department}}</p>
<h3>Subject: Formal Written Warning</h3>
<p>Dear {{firstName}},</p>
<p>This letter serves as a formal written warning regarding workplace conduct/performance issues documented on your file. Please edit this paragraph with the specific incident date(s), policy breached, and prior counseling details before issuing.</p>
<ul>
<li><strong>Expected Standard:</strong> State the measurable corrective action required.</li>
<li><strong>Review Period:</strong> State the monitoring window (e.g., 30 or 90 days).</li>
<li><strong>Consequences:</strong> Failure to meet expected standards may lead to further disciplinary action, up to and including termination of employment.</li>
</ul>
<p>Please sign below to acknowledge receipt of this letter. A signed copy will be retained in your personnel file.</p>
<p><br/><strong>Manager / HR Representative:</strong> ______________________ &nbsp; <strong>Date:</strong> __________</p>
<p><strong>Employee Acknowledgment ({{fullName}}):</strong> ______________________ &nbsp; <strong>Date:</strong> __________</p>`,
  },
  {
    code: 'PROMOTION_LETTER',
    name: 'Promotion & Salary Revision Letter',
    category: 'COMPENSATION',
    subject: 'Promotion & Remuneration Revision — {{fullName}}',
    description: 'Official letter communicating a role promotion, department transfer, or revised salary package.',
    bodyHtml: `<h2>{{companyName}}</h2>
<p><strong>Date:</strong> {{issueDate}} &nbsp;|&nbsp; <strong>Ref:</strong> {{documentNumber}}</p>
<p><strong>To:</strong> {{fullName}} ({{employeeCode}})</p>
<h3>Subject: Promotion &amp; Salary Revision</h3>
<p>Dear {{firstName}},</p>
<p>In recognition of your performance and dedication, management is pleased to advise you of your promotion/revision to the role of <strong>{{position}}</strong> in the <strong>{{department}}</strong> department, effective <strong>{{issueDate}}</strong>.</p>
<p>Your revised basic monthly salary will be <strong>{{currency}} {{baseSalary}}</strong>, subject to applicable statutory deductions (PAYE &amp; NSSF). All other terms of your existing Employment Contract remain unchanged unless expressly amended in writing.</p>
<p><br/>Congratulations,<br/><strong>Management</strong><br/>{{companyName}}</p>`,
  },
  {
    code: 'TERMINATION_LETTER',
    name: 'Notice of Termination / End of Contract',
    category: 'EXIT',
    subject: 'Notice of Termination / Separation — {{fullName}}',
    description: 'Formal employment separation letter detailing final working day, clearance, and settlement process.',
    bodyHtml: `<h2>{{companyName}}</h2>
<p><strong>Date:</strong> {{issueDate}} &nbsp;|&nbsp; <strong>Ref:</strong> {{documentNumber}}</p>
<p><strong>To:</strong> {{fullName}} ({{employeeCode}})<br/><strong>Position:</strong> {{position}} — {{department}}</p>
<h3>Subject: Notice of Termination / End of Employment</h3>
<p>Dear {{firstName}},</p>
<p>Please accept this letter as formal notice regarding the conclusion of your employment as <strong>{{position}}</strong> with {{companyName}}. Specify the separation reason and final working day prior to issuing.</p>
<p>Prior to receiving final dues (accrued salary, untaken leave, and applicable statutory/terminal benefits less any outstanding staff loans or advances), you are required to complete the Employee Exit Clearance Form and return all company property.</p>
<p><br/>Yours sincerely,<br/><strong>Human Resources Department</strong><br/>{{companyName}}</p>`,
  },
  {
    code: 'CLEARANCE_FORM',
    name: 'Employee Exit Clearance Form',
    category: 'EXIT',
    subject: 'Exit Clearance Checklist — {{fullName}} ({{employeeCode}})',
    description: 'Department-by-department handover checklist for separating employees before final settlement.',
    bodyHtml: `<h2>EMPLOYEE EXIT CLEARANCE FORM</h2>
<p><strong>Ref:</strong> {{documentNumber}} &nbsp;|&nbsp; <strong>Date:</strong> {{issueDate}}</p>
<p><strong>Employee:</strong> {{fullName}} ({{employeeCode}}) &nbsp;|&nbsp; <strong>Department:</strong> {{department}} &nbsp;|&nbsp; <strong>Position:</strong> {{position}}</p>
<table><thead><tr><th>Department</th><th>Items to Clear</th><th>Status</th><th>Sign &amp; Date</th></tr></thead><tbody>
<tr><td>Immediate Supervisor</td><td>Work handover, pending files &amp; projects</td><td>Pending</td><td>______________</td></tr>
<tr><td>IT / Systems</td><td>Laptop, email/ERP account revocation, accessories</td><td>Pending</td><td>______________</td></tr>
<tr><td>Stores / Operations</td><td>Tools, uniforms, keys, vehicle &amp; stock items</td><td>Pending</td><td>______________</td></tr>
<tr><td>Finance / Accounts</td><td>Staff loans, salary advances &amp; imprest reconciliation</td><td>Pending</td><td>______________</td></tr>
<tr><td>Human Resources</td><td>Staff ID card, medical card, final dues sign-off</td><td>Pending</td><td>______________</td></tr>
</tbody></table>
<p><br/><strong>Employee Declaration:</strong> I confirm all company property in my possession has been surrendered.</p>
<p><strong>Employee Signature:</strong> ______________________ &nbsp; <strong>Date:</strong> __________</p>`,
  },
];

function escapeHtml(raw: string): string {
  return raw
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;')
    .replaceAll("'", '&#39;');
}

export function buildEmployeeMergeVars(params: {
  company: { legalName: string; tradingName: string; physicalAddress?: string | null; tinNumber?: string | null; baseCurrency: string };
  employee: {
    employeeCode: string;
    firstName: string;
    lastName: string;
    fullName: string;
    email?: string | null;
    phone?: string | null;
    nationalId?: string | null;
    tinNumber?: string | null;
    socialSecurityNumber?: string | null;
    employmentType: string;
    hireDate: string;
    contractEndDate?: string | null;
    baseSalary: string;
    payFrequency: string;
    paymentMethod: string;
    bankName?: string | null;
    bankAccountNumber?: string | null;
    mobileMoneyNumber?: string | null;
  };
  departmentName?: string | null;
  positionTitle?: string | null;
  issueDate?: string;
  documentNumber?: string;
}): Record<string, string> {
  const today = new Date().toISOString().slice(0, 10);
  const salaryNum = new Decimal(params.employee.baseSalary || 0);
  const formattedSalary = salaryNum.toNumber().toLocaleString('en-US', {
    minimumFractionDigits: 2,
    maximumFractionDigits: 2,
  });

  return {
    companyName: params.company.tradingName || params.company.legalName,
    companyAddress: params.company.physicalAddress || 'Dar es Salaam, Tanzania',
    companyTin: params.company.tinNumber || '—',
    currency: params.company.baseCurrency || 'TZS',
    today,
    issueDate: params.issueDate || today,
    documentNumber: params.documentNumber || 'HRD-DRAFT',
    employeeCode: params.employee.employeeCode,
    fullName: params.employee.fullName,
    firstName: params.employee.firstName,
    lastName: params.employee.lastName,
    email: params.employee.email || '—',
    phone: params.employee.phone || '—',
    nationalId: params.employee.nationalId || '—',
    tinNumber: params.employee.tinNumber || '—',
    socialSecurityNumber: params.employee.socialSecurityNumber || '—',
    position: params.positionTitle || params.employee.employmentType,
    department: params.departmentName || 'General',
    employmentType: params.employee.employmentType,
    hireDate: params.employee.hireDate,
    contractEndDate: params.employee.contractEndDate || 'Open-ended',
    baseSalary: formattedSalary,
    payFrequency: params.employee.payFrequency,
    paymentMethod: params.employee.paymentMethod.replaceAll('_', ' '),
    bankName: params.employee.bankName || '—',
    bankAccountNumber: params.employee.bankAccountNumber || '—',
    mobileMoneyNumber: params.employee.mobileMoneyNumber || '—',
  };
}

/**
 * Pure XSS-safe merge renderer for HR templates.
 * Escapes interpolated values for HTML body and sanitizes final output.
 */
export function renderHrTemplate(template: string, vars: Record<string, string>, asHtml = true): string {
  const replaced = template.replace(/\{\{\s*([a-zA-Z0-9_]+)\s*\}\}/g, (_match, key: string) => {
    const val = Object.prototype.hasOwnProperty.call(vars, key) ? vars[key] : '';
    return asHtml ? escapeHtml(val) : val;
  });
  return asHtml ? sanitizeRichTextServer(replaced) : replaced;
}

export async function ensureHrDocumentTemplatesTx(tx: DbTx, businessId: string): Promise<void> {
  const existing = await tx
    .select({ code: hrDocumentTemplates.code })
    .from(hrDocumentTemplates)
    .where(eq(hrDocumentTemplates.businessId, businessId));
  if (existing.length > 0) return;

  await tx
    .insert(hrDocumentTemplates)
    .values(
      DEFAULT_HR_DOCUMENT_TEMPLATES.map((tpl) => ({
        businessId,
        code: tpl.code,
        name: tpl.name,
        category: tpl.category,
        subject: tpl.subject,
        description: tpl.description,
        bodyHtml: sanitizeRichTextServer(tpl.bodyHtml),
        version: 1,
        isActive: true,
      })),
    )
    .onConflictDoNothing();
}

export async function ensureHrDocumentTemplates(businessId: string): Promise<void> {
  await db.transaction(async (tx) => {
    await ensureHrDocumentTemplatesTx(tx, businessId);
  });
}
