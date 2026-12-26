import { and, eq, inArray, isNull, sql } from 'drizzle-orm';
import { db } from '../db/index.ts';
import {
  accountingPeriods,
  branches,
  businessSettings,
  businesses,
  departments,
  documentSequences,
  fiscalYears,
  permissions,
  rolePermissions,
  roles,
  taxCodes,
  userBusinessRoles,
  warehouses,
} from '../db/schema.ts';
import { ensureBusinessPhase2DefaultsTx } from './services/seed-phase2.ts';

// 15 SRS Permission Actions (SRS Section 5)
export const SRS_MODULES: Array<{ module: string; resource: string; actions: string[]; label: string }> = [
  {
    module: 'foundation',
    resource: 'businesses',
    label: 'Businesses',
    actions: ['VIEW', 'CREATE', 'EDIT', 'DELETE', 'EXPORT', 'MANAGE_SETTINGS'],
  },
  {
    module: 'foundation',
    resource: 'branches',
    label: 'Branches',
    actions: ['VIEW', 'CREATE', 'EDIT', 'DELETE', 'EXPORT'],
  },
  {
    module: 'foundation',
    resource: 'warehouses',
    label: 'Warehouses',
    actions: ['VIEW', 'CREATE', 'EDIT', 'DELETE', 'EXPORT'],
  },
  {
    module: 'foundation',
    resource: 'departments',
    label: 'Departments',
    actions: ['VIEW', 'CREATE', 'EDIT', 'DELETE'],
  },
  {
    module: 'foundation',
    resource: 'users',
    label: 'Users',
    actions: ['VIEW', 'CREATE', 'EDIT', 'DELETE', 'EXPORT'],
  },
  {
    module: 'foundation',
    resource: 'roles',
    label: 'Roles & Permissions',
    actions: ['VIEW', 'CREATE', 'EDIT', 'DELETE', 'MANAGE_SETTINGS'],
  },
  {
    module: 'foundation',
    resource: 'settings',
    label: 'System Settings',
    actions: ['VIEW', 'EDIT', 'MANAGE_SETTINGS'],
  },
  {
    module: 'foundation',
    resource: 'audit',
    label: 'Audit Logs',
    actions: ['VIEW', 'EXPORT', 'DOWNLOAD', 'PRINT'],
  },
  {
    module: 'foundation',
    resource: 'tax',
    label: 'Tax Codes',
    actions: ['VIEW', 'CREATE', 'EDIT', 'DELETE', 'MANAGE_SETTINGS'],
  },
  {
    module: 'foundation',
    resource: 'fiscal',
    label: 'Fiscal Years & Periods',
    actions: ['VIEW', 'CREATE', 'EDIT', 'APPROVE', 'REVERSE', 'MANAGE_SETTINGS'],
  },
  {
    module: 'foundation',
    resource: 'sequences',
    label: 'Document Sequences',
    actions: ['VIEW', 'EDIT', 'MANAGE_SETTINGS'],
  },
  // Future phase permission placeholders ready for RBAC matrix assignment
  {
    module: 'master_data',
    resource: 'contacts_products',
    label: 'Customers, Suppliers & Products',
    actions: ['VIEW', 'CREATE', 'EDIT', 'DELETE', 'IMPORT', 'EXPORT', 'PRINT'],
  },
  {
    module: 'inventory',
    resource: 'stock',
    label: 'Inventory & Stock Operations',
    actions: ['VIEW', 'CREATE', 'EDIT', 'APPROVE', 'REJECT', 'REVERSE', 'PRINT', 'EXPORT', 'IMPORT'],
  },
  {
    module: 'procurement',
    resource: 'purchasing',
    label: 'Procurement & Purchasing',
    actions: ['VIEW', 'CREATE', 'EDIT', 'DELETE', 'APPROVE', 'REJECT', 'SIGN', 'PAY', 'CANCEL', 'REVERSE', 'PRINT', 'EXPORT'],
  },
  {
    module: 'sales',
    resource: 'sales_pos',
    label: 'Sales, Invoicing & POS',
    actions: ['VIEW', 'CREATE', 'EDIT', 'APPROVE', 'REJECT', 'SIGN', 'PAY', 'CANCEL', 'REVERSE', 'PRINT', 'DOWNLOAD', 'EXPORT'],
  },
  {
    module: 'accounting',
    resource: 'ledger',
    label: 'Accounting & Finance',
    actions: ['VIEW', 'CREATE', 'EDIT', 'APPROVE', 'REJECT', 'PAY', 'REVERSE', 'PRINT', 'DOWNLOAD', 'EXPORT', 'MANAGE_SETTINGS'],
  },
  {
    module: 'hrm',
    resource: 'payroll',
    label: 'HRM, Attendance & Payroll',
    actions: ['VIEW', 'CREATE', 'EDIT', 'DELETE', 'APPROVE', 'REJECT', 'PAY', 'PRINT', 'DOWNLOAD', 'EXPORT'],
  },
  {
    module: 'projects',
    resource: 'projects_assets',
    label: 'Projects, Tasks & Fixed Assets',
    actions: ['VIEW', 'CREATE', 'EDIT', 'DELETE', 'APPROVE', 'PRINT', 'EXPORT'],
  },
  {
    module: 'documents',
    resource: 'approvals_docs',
    label: 'Documents, Approvals & Signatures',
    actions: ['VIEW', 'CREATE', 'EDIT', 'DELETE', 'APPROVE', 'REJECT', 'SIGN', 'DOWNLOAD', 'PRINT'],
  },
];

// SRS Section 5: 11 default roles
const SYSTEM_ROLES: Array<{
  code: string;
  name: string;
  description: string;
  allow: (permCode: string, module: string, action: string) => boolean;
}> = [
  {
    code: 'SUPER_ADMIN',
    name: 'Super Administrator',
    description: 'Full platform governance across all businesses, branches, security, and settings.',
    allow: () => true,
  },
  {
    code: 'BUSINESS_ADMIN',
    name: 'Business Administrator',
    description: 'Manages company structure, users, settings, tax rules, and operations within assigned businesses.',
    allow: (code) => code !== 'foundation.businesses.delete',
  },
  {
    code: 'BRANCH_MANAGER',
    name: 'Branch Manager',
    description: 'Oversees branch staff, warehouses, approvals, sales, inventory, and branch reporting.',
    allow: (_code, mod, act) =>
      (['foundation', 'master_data', 'inventory', 'procurement', 'sales', 'projects', 'documents'].includes(mod) &&
        !['DELETE', 'MANAGE_SETTINGS'].includes(act)) ||
      (mod === 'accounting' && act === 'VIEW'),
  },
  {
    code: 'ACCOUNTANT',
    name: 'Accountant',
    description: 'Manages chart of accounts, journals, AR/AP, tax, bank reconciliation, fiscal periods, and payments.',
    allow: (_code, mod, act) =>
      ['accounting', 'documents'].includes(mod) ||
      (['foundation'].includes(mod) && ['VIEW', 'EXPORT', 'PRINT'].includes(act)) ||
      (_code.startsWith('foundation.tax.') || _code.startsWith('foundation.fiscal.')) ||
      (['procurement', 'sales', 'hrm'].includes(mod) && ['VIEW', 'APPROVE', 'PAY', 'REVERSE', 'PRINT', 'EXPORT'].includes(act)),
  },
  {
    code: 'PROCUREMENT_OFFICER',
    name: 'Procurement Officer',
    description: 'Handles requisitions, RFQs, supplier quotations, POs, and supplier coordination.',
    allow: (_code, mod, act) =>
      (mod === 'procurement' && !['REVERSE', 'PAY', 'DELETE'].includes(act)) ||
      (mod === 'master_data' && ['VIEW', 'CREATE', 'EDIT'].includes(act)) ||
      (mod === 'inventory' && ['VIEW', 'CREATE'].includes(act)) ||
      (mod === 'foundation' && act === 'VIEW'),
  },
  {
    code: 'SALESPERSON',
    name: 'Salesperson',
    description: 'Creates quotations, proforma invoices, sales orders, and manages customer accounts.',
    allow: (_code, mod, act) =>
      (mod === 'sales' && ['VIEW', 'CREATE', 'EDIT', 'PRINT', 'DOWNLOAD'].includes(act)) ||
      (mod === 'master_data' && ['VIEW', 'CREATE'].includes(act)) ||
      (mod === 'inventory' && act === 'VIEW'),
  },
  {
    code: 'CASHIER',
    name: 'Cashier',
    description: 'Operates POS cash registers, processes sales receipts, and handles customer payments.',
    allow: (_code, mod, act) =>
      (mod === 'sales' && ['VIEW', 'CREATE', 'PAY', 'PRINT'].includes(act)) ||
      (mod === 'master_data' && act === 'VIEW'),
  },
  {
    code: 'STOREKEEPER',
    name: 'Storekeeper',
    description: 'Manages goods receipts, stock transfers, counts, batch/serial tracking, and warehouse dispatches.',
    allow: (_code, mod, act) =>
      (mod === 'inventory' && !['REVERSE', 'APPROVE'].includes(act)) ||
      (mod === 'procurement' && ['VIEW', 'PRINT'].includes(act)) ||
      (mod === 'master_data' && act === 'VIEW'),
  },
  {
    code: 'HR_OFFICER',
    name: 'HR Officer',
    description: 'Administers employees, departments, attendance, leave, and payroll preparation.',
    allow: (_code, mod, act) =>
      (mod === 'hrm' && !['PAY', 'DELETE'].includes(act)) ||
      (_code.startsWith('foundation.departments.') && act !== 'DELETE') ||
      (mod === 'foundation' && act === 'VIEW'),
  },
  {
    code: 'PROJECT_MANAGER',
    name: 'Project Manager',
    description: 'Coordinates projects, tasks, milestones, budgets, and fixed asset assignments.',
    allow: (_code, mod, act) =>
      (mod === 'projects' && act !== 'DELETE') ||
      (mod === 'documents' && ['VIEW', 'CREATE', 'EDIT', 'DOWNLOAD', 'PRINT'].includes(act)),
  },
  {
    code: 'AUDITOR',
    name: 'Auditor',
    description: 'Read-only access to all modules, financial statements, transactions, and immutable audit logs.',
    allow: (_code, _mod, act) => ['VIEW', 'PRINT', 'EXPORT', 'DOWNLOAD'].includes(act),
  },
];

export const DEFAULT_DOCUMENT_SEQUENCES: Array<{
  documentType: string;
  label: string;
  prefix: string;
  padding?: number;
  includeYear?: boolean;
  resetFrequency?: 'NEVER' | 'YEARLY' | 'MONTHLY';
}> = [
  // Master data series (compact, non-resetting)
  { documentType: 'CUSTOMER', label: 'Customer Contact', prefix: 'CUS-', padding: 4, includeYear: false, resetFrequency: 'NEVER' },
  { documentType: 'SUPPLIER', label: 'Supplier Contact', prefix: 'SUP-', padding: 4, includeYear: false, resetFrequency: 'NEVER' },
  { documentType: 'CONTACT_BOTH', label: 'Customer & Supplier Contact', prefix: 'PRT-', padding: 4, includeYear: false, resetFrequency: 'NEVER' },
  { documentType: 'BRANCH', label: 'Branch Code', prefix: 'BR-', padding: 3, includeYear: false, resetFrequency: 'NEVER' },
  { documentType: 'WAREHOUSE', label: 'Warehouse Code', prefix: 'WH-', padding: 3, includeYear: false, resetFrequency: 'NEVER' },
  { documentType: 'DEPARTMENT', label: 'Department Code', prefix: 'DEPT-', padding: 3, includeYear: false, resetFrequency: 'NEVER' },
  // Transaction documents (year-stamped, yearly reset)
  { documentType: 'QUOTATION', label: 'Customer Quotation', prefix: 'QT-' },
  { documentType: 'PROFORMA', label: 'Proforma Invoice', prefix: 'PI-' },
  { documentType: 'SALES_ORDER', label: 'Sales Order', prefix: 'SO-' },
  { documentType: 'DELIVERY_NOTE', label: 'Delivery Note', prefix: 'DN-' },
  { documentType: 'SALES_INVOICE', label: 'Sales Invoice', prefix: 'INV-' },
  { documentType: 'CREDIT_NOTE', label: 'Credit Note', prefix: 'CN-' },
  { documentType: 'POS_RECEIPT', label: 'POS Receipt', prefix: 'RCP-' },
  { documentType: 'PURCHASE_REQUISITION', label: 'Purchase Requisition', prefix: 'PR-' },
  { documentType: 'RFQ', label: 'Request for Quotation', prefix: 'RFQ-' },
  { documentType: 'PURCHASE_ORDER', label: 'Purchase Order', prefix: 'PO-' },
  { documentType: 'GRN', label: 'Goods Received Note', prefix: 'GRN-' },
  { documentType: 'SUPPLIER_INVOICE', label: 'Supplier Invoice', prefix: 'SINV-' },
  { documentType: 'DEBIT_NOTE', label: 'Debit Note', prefix: 'DBN-' },
  { documentType: 'PAYMENT_VOUCHER', label: 'Payment Voucher', prefix: 'PV-' },
  { documentType: 'RECEIPT_VOUCHER', label: 'Receipt Voucher', prefix: 'RV-' },
  { documentType: 'JOURNAL_ENTRY', label: 'Journal Entry', prefix: 'JE-' },
  { documentType: 'STOCK_TRANSFER', label: 'Stock Transfer', prefix: 'ST-' },
  { documentType: 'STOCK_ADJUSTMENT', label: 'Stock Adjustment', prefix: 'SA-' },
  { documentType: 'PAYSLIP', label: 'Payroll Payslip', prefix: 'PAY-' },
];

export async function ensureSystemCatalogSeeded(): Promise<void> {
  // 1. Seed permissions idempotently
  const permRows = SRS_MODULES.flatMap((m) =>
    m.actions.map((action) => ({
      code: `${m.module}.${m.resource}.${action.toLowerCase()}`,
      module: m.module,
      resource: m.resource,
      action,
      description: `${action.replace('_', ' ')} permission for ${m.label}`,
    })),
  );

  for (const perm of permRows) {
    await db
      .insert(permissions)
      .values(perm)
      .onConflictDoUpdate({
        target: permissions.code,
        set: { description: perm.description, module: perm.module, resource: perm.resource, action: perm.action },
      });
  }

  const allPerms = await db.select().from(permissions);

  // 2. Seed global system roles idempotently
  for (const roleDef of SYSTEM_ROLES) {
    const existing = await db
      .select()
      .from(roles)
      .where(and(eq(roles.code, roleDef.code), isNull(roles.businessId)))
      .limit(1);

    let roleId: string;
    if (existing.length > 0) {
      roleId = existing[0].id;
    } else {
      const inserted = await db
        .insert(roles)
        .values({
          businessId: null,
          code: roleDef.code,
          name: roleDef.name,
          description: roleDef.description,
          isSystemRole: true,
          isActive: true,
        })
        .returning({ id: roles.id });
      roleId = inserted[0].id;
    }

    // Only populate default mappings when a system role has zero mappings yet (so admin customizations persist)
    const countResult = await db
      .select({ count: sql<number>`count(*)::int` })
      .from(rolePermissions)
      .where(eq(rolePermissions.roleId, roleId));

    if ((countResult[0]?.count ?? 0) === 0) {
      const matchingPermIds = allPerms
        .filter((p) => roleDef.allow(p.code, p.module, p.action))
        .map((p) => ({ roleId, permissionId: p.id }));

      if (matchingPermIds.length > 0) {
        await db.insert(rolePermissions).values(matchingPermIds).onConflictDoNothing();
      }
    }
  }
}

export async function provisionBusinessDefaults(
  tx: Parameters<Parameters<typeof db.transaction>[0]>[0],
  businessId: string,
  actorUserId: string,
  options?: {
    fiscalYearStartMonth?: number;
    defaultTaxRate?: string;
    createHeadOffice?: boolean;
    headOfficeName?: string;
    mainWarehouseName?: string;
    city?: string;
    assignAdminUserId?: string;
  },
) {
  // 1. Business settings
  await tx
    .insert(businessSettings)
    .values({
      businessId,
      updatedBy: actorUserId,
    })
    .onConflictDoNothing();

  // 2. Tanzania tax codes (configurable & versioned)
  const today = new Date();
  const year = today.getFullYear();
  const effectiveFrom = `${year}-01-01`;
  const vatRate = options?.defaultTaxRate ?? '18.0000';

  await tx
    .insert(taxCodes)
    .values([
      {
        businessId,
        code: 'VAT18',
        name: 'Standard VAT (18%)',
        taxType: 'VAT',
        rate: vatRate,
        isInclusive: false,
        effectiveFrom,
        version: 1,
        isDefault: true,
        isActive: true,
        description: 'Tanzania Revenue Authority standard Value Added Tax rate.',
        createdBy: actorUserId,
      },
      {
        businessId,
        code: 'ZERO',
        name: 'Zero-Rated VAT (0%)',
        taxType: 'VAT',
        rate: '0.0000',
        isInclusive: false,
        effectiveFrom,
        version: 1,
        isDefault: false,
        isActive: true,
        description: 'Exports and zero-rated taxable supplies.',
        createdBy: actorUserId,
      },
      {
        businessId,
        code: 'EXEMPT',
        name: 'VAT Exempt',
        taxType: 'VAT',
        rate: '0.0000',
        isInclusive: false,
        effectiveFrom,
        version: 1,
        isDefault: false,
        isActive: true,
        description: 'Supplies exempt from VAT under Tanzania VAT Act.',
        createdBy: actorUserId,
      },
    ])
    .onConflictDoNothing();

  // 3. Document sequences
  await tx
    .insert(documentSequences)
    .values(
      DEFAULT_DOCUMENT_SEQUENCES.map((seq) => ({
        businessId,
        documentType: seq.documentType,
        label: seq.label,
        prefix: seq.prefix,
        suffix: '',
        padding: seq.padding ?? 6,
        nextNumber: 1,
        includeYear: seq.includeYear ?? true,
        resetFrequency: seq.resetFrequency ?? 'YEARLY',
      })),
    )
    .onConflictDoNothing();

  // 4. Current Fiscal Year + 12 Monthly Accounting Periods
  const startMonth = options?.fiscalYearStartMonth ?? 1;
  const fyStart = new Date(Date.UTC(year, startMonth - 1, 1));
  const fyEnd = new Date(Date.UTC(year + 1, startMonth - 1, 0));
  const fmt = (d: Date) => d.toISOString().slice(0, 10);
  const fyName = startMonth === 1 ? `FY ${year}` : `FY ${year}/${year + 1}`;

  const [fy] = await tx
    .insert(fiscalYears)
    .values({
      businessId,
      name: fyName,
      startDate: fmt(fyStart),
      endDate: fmt(fyEnd),
      status: 'OPEN',
      isCurrent: true,
      createdBy: actorUserId,
    })
    .returning();

  if (fy) {
    const monthNames = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
    const periods = Array.from({ length: 12 }, (_, idx) => {
      const pStart = new Date(Date.UTC(fyStart.getUTCFullYear(), fyStart.getUTCMonth() + idx, 1));
      const pEnd = new Date(Date.UTC(fyStart.getUTCFullYear(), fyStart.getUTCMonth() + idx + 1, 0));
      return {
        businessId,
        fiscalYearId: fy.id,
        periodNumber: idx + 1,
        name: `${monthNames[pStart.getUTCMonth()]} ${pStart.getUTCFullYear()}`,
        startDate: fmt(pStart),
        endDate: fmt(pEnd),
        status: 'OPEN',
      };
    });
    await tx.insert(accountingPeriods).values(periods);
  }

  // 5. Optional Head Office Branch + Main Warehouse + Default Departments
  let headOfficeId: string | null = null;
  if (options?.createHeadOffice !== false) {
    const [hq] = await tx
      .insert(branches)
      .values({
        businessId,
        code: 'HQ',
        name: options?.headOfficeName ?? 'Head Office',
        branchType: 'HEAD_OFFICE',
        city: options?.city ?? 'Dar es Salaam',
        region: options?.city ?? 'Dar es Salaam',
        isHeadOffice: true,
        isActive: true,
        createdBy: actorUserId,
      })
      .returning();
    headOfficeId = hq.id;

    await tx.insert(warehouses).values({
      businessId,
      branchId: hq.id,
      code: 'MAIN-WH',
      name: options?.mainWarehouseName ?? 'Main Warehouse',
      warehouseType: 'MAIN',
      allowPosDeduction: true,
      isActive: true,
      createdBy: actorUserId,
    });

    await tx.insert(departments).values([
      { businessId, branchId: hq.id, code: 'ADMIN', name: 'Administration', description: 'Executive and general administration', createdBy: actorUserId },
      { businessId, branchId: hq.id, code: 'FIN', name: 'Finance & Accounting', description: 'Financial controls, tax, and treasury', createdBy: actorUserId },
      { businessId, branchId: hq.id, code: 'PROC', name: 'Procurement & Supply', description: 'Sourcing, purchasing, and supplier management', createdBy: actorUserId },
      { businessId, branchId: hq.id, code: 'SALES', name: 'Sales & Commercial', description: 'Customer relations, sales orders, and POS', createdBy: actorUserId },
      { businessId, branchId: hq.id, code: 'OPS', name: 'Warehouse & Logistics', description: 'Inventory custody and fulfillment', createdBy: actorUserId },
      { businessId, branchId: hq.id, code: 'HR', name: 'Human Resources', description: 'Recruitment, attendance, and payroll', createdBy: actorUserId },
    ]);
  }

  // 6. Assign creating user Business Admin role (if not already assigned)
  if (options?.assignAdminUserId) {
    const adminRoles = await tx
      .select()
      .from(roles)
      .where(and(inArray(roles.code, ['SUPER_ADMIN', 'BUSINESS_ADMIN']), isNull(roles.businessId)));
    const targetRole = adminRoles.find((r) => r.code === 'BUSINESS_ADMIN') ?? adminRoles[0];
    if (targetRole) {
      await tx.insert(userBusinessRoles).values({
        userId: options.assignAdminUserId,
        businessId,
        roleId: targetRole.id,
        branchId: headOfficeId,
        isPrimary: true,
        isActive: true,
        assignedBy: actorUserId,
      });
    }
  }

  // 7. Provision Phase 2 Master Data, Chart of Accounts & Posting Rules
  await ensureBusinessPhase2DefaultsTx(tx, businessId);
}

export async function ensureInitialMutamarkBootstrap(): Promise<void> {
  // Ensures system roles & permissions always exist even when zero businesses exist yet.
  await ensureSystemCatalogSeeded();
}
