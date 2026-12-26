import { z } from 'zod';
import { sanitizeRichTextServer } from '../lib/rich-text.ts';

const optionalTrimmed = z
  .string()
  .trim()
  .max(300)
  .optional()
  .nullable()
  .transform((v) => (v === '' ? null : v ?? null));

const optionalRichText = (maxLen = 20000) =>
  z
    .string()
    .trim()
    .max(maxLen)
    .optional()
    .nullable()
    .transform((v) => {
      if (!v) return null;
      const cleaned = sanitizeRichTextServer(v);
      return cleaned === '' ? null : cleaned;
    });

export const uuidSchema = z.string().uuid('Invalid identifier format.');

const optionalCode = (maxLen: number) =>
  z
    .string()
    .trim()
    .max(maxLen)
    .optional()
    .nullable()
    .transform((v) => (v ? v.toUpperCase() : ''))
    .refine((v) => v === '' || /^[A-Z0-9_-]{2,}$/.test(v), 'Code may only contain letters, numbers, hyphens, and underscores (min 2 chars).');

export const createBusinessSchema = z.object({
  code: optionalCode(20),
  legalName: z.string().trim().min(2).max(160),
  tradingName: z.string().trim().min(2).max(160),
  tinNumber: optionalTrimmed,
  vrnNumber: optionalTrimmed,
  registrationNumber: optionalTrimmed,
  industry: optionalTrimmed,
  email: z.string().trim().email().optional().nullable().or(z.literal('')).transform((v) => v || null),
  phone: optionalTrimmed,
  website: optionalTrimmed,
  physicalAddress: optionalTrimmed,
  city: z.string().trim().min(1).max(100).default('Dar es Salaam'),
  country: z.string().trim().min(2).max(100).default('Tanzania'),
  baseCurrency: z.string().trim().length(3).transform((v) => v.toUpperCase()).default('TZS'),
  timezone: z.string().trim().min(3).max(80).default('Africa/Dar_es_Salaam'),
  inventoryValuationMethod: z.enum(['FIFO', 'WEIGHTED_AVERAGE']).default('FIFO'),
  defaultTaxRate: z.coerce.number().min(0).max(100).default(18),
  taxInclusiveDefault: z.boolean().default(false),
  fiscalYearStartMonth: z.coerce.number().int().min(1).max(12).default(1),
  decimalPrecision: z.coerce.number().int().min(0).max(4).default(2),
  createHeadOffice: z.boolean().default(true),
  headOfficeName: z.string().trim().min(2).max(120).optional(),
  mainWarehouseName: z.string().trim().min(2).max(120).optional(),
});

export const updateBusinessSchema = createBusinessSchema
  .omit({ code: true, createHeadOffice: true, headOfficeName: true, mainWarehouseName: true })
  .partial()
  .extend({
    isActive: z.boolean().optional(),
  });

export const updateBusinessSettingsSchema = z.object({
  dateFormat: z.enum(['DD/MM/YYYY', 'MM/DD/YYYY', 'YYYY-MM-DD']).optional(),
  language: z.enum(['en', 'sw']).optional(),
  sessionTimeoutMinutes: z.coerce.number().int().min(5).max(480).optional(),
  allowNegativeStock: z.boolean().optional(),
  requireApprovalForAdjustments: z.boolean().optional(),
  requireThreeWayMatching: z.boolean().optional(),
  enforceMakerChecker: z.boolean().optional(),
  enableInvoiceQrCodes: z.boolean().optional(),
  barcodeFormat: z.enum(['CODE128', 'EAN13', 'QR']).optional(),
  backupSchedule: z.enum(['HOURLY', 'DAILY', 'WEEKLY']).optional(),
  invoiceTermsText: optionalRichText(20000),
  receiptFooterText: optionalRichText(10000),
});

export const createBranchSchema = z.object({
  code: optionalCode(20),
  name: z.string().trim().min(2).max(120),
  branchType: z.enum(['HEAD_OFFICE', 'BRANCH', 'RETAIL', 'DEPOT']).default('BRANCH'),
  email: z.string().trim().email().optional().nullable().or(z.literal('')).transform((v) => v || null),
  phone: optionalTrimmed,
  address: optionalTrimmed,
  city: z.string().trim().min(1).max(100).default('Dar es Salaam'),
  region: z.string().trim().min(1).max(100).default('Dar es Salaam'),
  managerUserId: z.string().uuid().optional().nullable(),
  isHeadOffice: z.boolean().default(false),
  isActive: z.boolean().default(true),
});

export const updateBranchSchema = createBranchSchema.omit({ code: true }).partial();

export const createWarehouseSchema = z.object({
  branchId: z.string().uuid(),
  code: optionalCode(20),
  name: z.string().trim().min(2).max(120),
  warehouseType: z.enum(['MAIN', 'RETAIL_STORE', 'COLD_STORAGE', 'TRANSIT', 'DAMAGED']).default('MAIN'),
  address: optionalTrimmed,
  keeperUserId: z.string().uuid().optional().nullable(),
  allowPosDeduction: z.boolean().default(true),
  isActive: z.boolean().default(true),
});

export const updateWarehouseSchema = createWarehouseSchema.omit({ code: true }).partial();

export const createDepartmentSchema = z.object({
  branchId: z.string().uuid().optional().nullable(),
  code: optionalCode(20),
  name: z.string().trim().min(2).max(120),
  description: optionalRichText(20000),
  headUserId: z.string().uuid().optional().nullable(),
  isActive: z.boolean().default(true),
});

export const updateDepartmentSchema = createDepartmentSchema.omit({ code: true }).partial();

export const createRoleSchema = z.object({
  code: optionalCode(40),
  name: z.string().trim().min(2).max(100),
  description: optionalRichText(20000),
  permissionIds: z.array(z.string().uuid()).default([]),
});

export const updateRoleSchema = z.object({
  name: z.string().trim().min(2).max(100).optional(),
  description: optionalTrimmed,
  isActive: z.boolean().optional(),
  permissionIds: z.array(z.string().uuid()).optional(),
});

export const assignUserRoleSchema = z.object({
  userId: z.string().uuid(),
  roleId: z.string().uuid(),
  branchId: z.string().uuid().optional().nullable(),
  warehouseId: z.string().uuid().optional().nullable(),
  departmentId: z.string().uuid().optional().nullable(),
  isPrimary: z.boolean().default(false),
});

export const updateUserStatusSchema = z.object({
  status: z.enum(['ACTIVE', 'SUSPENDED', 'LOCKED']).optional(),
  fullName: z.string().trim().min(2).max(120).optional(),
  phone: optionalTrimmed,
  jobTitle: optionalTrimmed,
  mfaEnforced: z.boolean().optional(),
});

export const createTaxCodeSchema = z.object({
  code: z
    .string()
    .trim()
    .max(20)
    .optional()
    .default('')
    .transform((v) => v.toUpperCase())
    .refine((v) => !v || (v.length >= 2 && /^[A-Z0-9_-]+$/.test(v)), {
      message: 'Code must be 2–20 letters, numbers, _ or -.',
    }),
  name: z.string().trim().min(2).max(120),
  taxType: z.enum(['VAT', 'WITHHOLDING', 'EXCISE', 'SERVICE_LEVY', 'STATUTORY']).default('VAT'),
  rate: z.coerce.number().min(0).max(100),
  isInclusive: z.boolean().default(false),
  effectiveFrom: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
  effectiveTo: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional().nullable().or(z.literal('')).transform((v) => v || null),
  isDefault: z.boolean().default(false),
  description: optionalRichText(20000),
});

export const updateSequenceSchema = z.object({
  prefix: z.string().trim().min(1).max(20),
  suffix: z.string().trim().max(20).default(''),
  padding: z.coerce.number().int().min(3).max(10),
  nextNumber: z.coerce.number().int().min(1),
  includeYear: z.boolean(),
  resetFrequency: z.enum(['NEVER', 'YEARLY', 'MONTHLY']),
});

export const createFiscalYearSchema = z.object({
  name: z.string().trim().min(3).max(40),
  startDate: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
  endDate: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
  isCurrent: z.boolean().default(false),
});

export const updatePeriodStatusSchema = z.object({
  status: z.enum(['OPEN', 'CLOSED', 'LOCKED']),
});
