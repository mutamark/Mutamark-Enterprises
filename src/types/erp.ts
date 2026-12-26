export interface AuthUser {
  id: string;
  uid: string;
  email: string;
  fullName: string;
  isSuperAdmin: boolean;
  status: 'ACTIVE' | 'INVITED' | 'SUSPENDED' | 'LOCKED';
  avatarUrl: string | null;
  phone: string | null;
  jobTitle: string | null;
}

export interface BusinessCounts {
  branches: number;
  warehouses: number;
  departments: number;
  users: number;
}

export interface Business {
  id: string;
  code: string;
  legalName: string;
  tradingName: string;
  tinNumber: string | null;
  vrnNumber: string | null;
  registrationNumber: string | null;
  industry: string | null;
  email: string | null;
  phone: string | null;
  website: string | null;
  physicalAddress: string | null;
  city: string | null;
  country: string;
  baseCurrency: string;
  timezone: string;
  inventoryValuationMethod: 'FIFO' | 'WEIGHTED_AVERAGE';
  defaultTaxRate: string;
  taxInclusiveDefault: boolean;
  fiscalYearStartMonth: number;
  decimalPrecision: number;
  isActive: boolean;
  createdAt: string;
  counts?: BusinessCounts;
}

export interface BusinessSettings {
  businessId: string;
  dateFormat: 'DD/MM/YYYY' | 'MM/DD/YYYY' | 'YYYY-MM-DD';
  language: 'en' | 'sw';
  sessionTimeoutMinutes: number;
  allowNegativeStock: boolean;
  requireApprovalForAdjustments: boolean;
  requireThreeWayMatching: boolean;
  enforceMakerChecker: boolean;
  enableInvoiceQrCodes: boolean;
  barcodeFormat: 'CODE128' | 'EAN13' | 'QR';
  backupSchedule: 'HOURLY' | 'DAILY' | 'WEEKLY';
  invoiceTermsText: string | null;
  receiptFooterText: string | null;
  updatedAt: string;
}

export interface Branch {
  id: string;
  businessId: string;
  code: string;
  name: string;
  branchType: 'HEAD_OFFICE' | 'BRANCH' | 'RETAIL' | 'DEPOT';
  email: string | null;
  phone: string | null;
  address: string | null;
  city: string | null;
  region: string | null;
  managerUserId: string | null;
  isHeadOffice: boolean;
  isActive: boolean;
  createdAt: string;
}

export interface Warehouse {
  id: string;
  businessId: string;
  branchId: string;
  branchName?: string;
  code: string;
  name: string;
  warehouseType: 'MAIN' | 'RETAIL_STORE' | 'COLD_STORAGE' | 'TRANSIT' | 'DAMAGED';
  address: string | null;
  keeperUserId: string | null;
  allowPosDeduction: boolean;
  isActive: boolean;
  createdAt: string;
}

export interface Department {
  id: string;
  businessId: string;
  branchId: string | null;
  branchName?: string | null;
  code: string;
  name: string;
  description: string | null;
  headUserId: string | null;
  isActive: boolean;
  createdAt: string;
}

export interface PermissionItem {
  id: string;
  code: string;
  module: string;
  resource: string;
  action: string;
  description: string;
}

export interface RoleItem {
  id: string;
  businessId: string | null;
  code: string;
  name: string;
  description: string | null;
  isSystemRole: boolean;
  isActive: boolean;
  permissionIds: string[];
}

export interface UserAssignment {
  assignmentId: string;
  userId: string;
  roleId: string;
  roleName: string;
  roleCode: string;
  branchId: string | null;
  branchName: string | null;
  warehouseId: string | null;
  warehouseName: string | null;
  departmentId: string | null;
  departmentName: string | null;
  isPrimary: boolean;
  isActive: boolean;
}

export interface ManagedUser {
  id: string;
  email: string;
  fullName: string;
  phone: string | null;
  jobTitle: string | null;
  avatarUrl: string | null;
  isSuperAdmin: boolean;
  status: 'ACTIVE' | 'INVITED' | 'SUSPENDED' | 'LOCKED';
  mfaEnforced: boolean;
  lastLoginAt: string | null;
  createdAt: string;
  assignments: UserAssignment[];
}

export interface TaxCode {
  id: string;
  businessId: string;
  code: string;
  name: string;
  taxType: 'VAT' | 'WITHHOLDING' | 'EXCISE' | 'SERVICE_LEVY' | 'STATUTORY';
  rate: string;
  isInclusive: boolean;
  effectiveFrom: string;
  effectiveTo: string | null;
  version: number;
  isDefault: boolean;
  isActive: boolean;
  description: string | null;
}

export interface AccountingPeriod {
  id: string;
  businessId: string;
  fiscalYearId: string;
  periodNumber: number;
  name: string;
  startDate: string;
  endDate: string;
  status: 'OPEN' | 'CLOSED' | 'LOCKED';
  closedAt: string | null;
}

export interface FiscalYear {
  id: string;
  businessId: string;
  name: string;
  startDate: string;
  endDate: string;
  status: 'OPEN' | 'CLOSED' | 'LOCKED';
  isCurrent: boolean;
  periods: AccountingPeriod[];
}

export interface DocumentSequence {
  id: string;
  businessId: string;
  documentType: string;
  label: string;
  prefix: string;
  suffix: string;
  padding: number;
  nextNumber: number;
  includeYear: boolean;
  resetFrequency: 'NEVER' | 'YEARLY' | 'MONTHLY';
}

export interface AuditLogEntry {
  id: string;
  businessId: string | null;
  branchId: string | null;
  userId: string | null;
  userEmail: string | null;
  module: string;
  entityType: string;
  entityId: string | null;
  action: string;
  summary: string;
  beforeData: Record<string, unknown> | null;
  afterData: Record<string, unknown> | null;
  ipAddress: string | null;
  createdAt: string;
}

export interface LoginEvent {
  id: string;
  userId: string | null;
  email: string | null;
  eventType: string;
  ipAddress: string | null;
  userAgent: string | null;
  createdAt: string;
}

export type NavView =
  | 'dashboard'
  | 'bi'
  | 'businesses'
  | 'branches'
  | 'warehouses'
  | 'departments'
  | 'contacts'
  | 'products'
  | 'inventory'
  | 'sales'
  | 'pos'
  | 'procurement'
  | 'accounting'
  | 'finance'
  | 'hrm'
  | 'ops'
  | 'approvals'
  | 'commerce'
  | 'users'
  | 'roles'
  | 'tax'
  | 'fiscal'
  | 'sequences'
  | 'settings'
  | 'audit';
