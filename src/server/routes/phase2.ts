import { Router, type Response } from 'express';
import { and, asc, desc, eq, gt, ilike, isNull, lte, or, sql } from 'drizzle-orm';
import { z } from 'zod';
import Decimal from 'decimal.js';
import { db } from '../../db/index.ts';
import {
  accountPostingRules,
  brands,
  chartOfAccounts,
  contacts,
  customerGroups,
  journalEntries,
  journalEntryLines,
  pricingGroups,
  productCategories,
  products,
  stockBalances,
  stockBatches,
  stockCostLayers,
  stockDocumentLines,
  stockDocuments,
  stockMovements,
  taxCodes,
  unitsOfMeasure,
  warehouses,
} from '../../db/schema.ts';
import { authorizeBusinessPermission, requireAuth, type AuthRequest } from '../../middleware/auth.ts';
import { writeAuditLog } from '../audit.ts';
import { uuidSchema } from '../validation.ts';
import { AccountingError, postJournalEntry, reverseJournalEntry } from '../services/accounting-engine.ts';
import { InventoryError, postStockDocument } from '../services/inventory-engine.ts';
import { ensureBusinessPhase2Defaults } from '../services/seed-phase2.ts';
import { nextUniqueMasterCode } from '../services/sequence.ts';
import {
  CONTACT_SEQUENCE_MAP,
  generateCodeFromName,
  generateEan13Barcode,
  generateSkuFromName,
  generateUniqueCodeFromName,
  suggestNextAccountCode,
} from '../../lib/sku-barcode.ts';
import { sanitizeRichTextServer } from '../../lib/rich-text.ts';

const router = Router();
router.use(requireAuth);

function parseUuid(value: string, res: Response): string | null {
  const parsed = uuidSchema.safeParse(value);
  if (!parsed.success) {
    res.status(400).json({ error: 'Invalid identifier format.' });
    return null;
  }
  return parsed.data;
}

function handleError(res: Response, error: unknown, context: string): void {
  if (error instanceof AccountingError || error instanceof InventoryError) {
    res.status(error.status).json({ error: error.message });
    return;
  }
  if (error instanceof z.ZodError) {
    res.status(400).json({ error: 'Validation failed.', details: error.flatten().fieldErrors });
    return;
  }
  const errObj = error as { code?: string; cause?: { code?: string } };
  const pgCode = errObj?.code ?? errObj?.cause?.code;
  if (pgCode === '23505') {
    res.status(409).json({ error: 'A record with that unique code or SKU already exists.' });
    return;
  }
  if (pgCode === '23503') {
    res.status(409).json({ error: 'Operation blocked because other records reference this item.' });
    return;
  }
  console.error(`[${context}]`, error);
  res.status(500).json({ error: 'An unexpected error occurred while processing the transaction.' });
}

const optStr = z.string().trim().max(500).optional().nullable().transform((v) => (v === '' ? null : v ?? null));
const optRichText = z
  .string()
  .trim()
  .max(20000)
  .optional()
  .nullable()
  .transform((v) => {
    if (!v) return null;
    const cleaned = sanitizeRichTextServer(v);
    return cleaned === '' ? null : cleaned;
  });

const contactSchema = z.object({
  code: z
    .string()
    .trim()
    .max(24)
    .optional()
    .nullable()
    .transform((v) => (v ? v.toUpperCase() : ''))
    .refine((v) => v === '' || /^[A-Z0-9_-]{2,}$/.test(v), 'Code may only contain letters, numbers, hyphens, and underscores.'),
  contactType: z.enum(['CUSTOMER', 'SUPPLIER', 'BOTH']),
  name: z.string().trim().min(2).max(160),
  companyName: optStr,
  customerGroupId: z.string().uuid().optional().nullable().or(z.literal('')).transform((v) => v || null),
  tinNumber: optStr,
  vrnNumber: optStr,
  email: z.string().trim().email().optional().nullable().or(z.literal('')).transform((v) => v || null),
  phone: optStr,
  mobile: optStr,
  address: optStr,
  city: z.string().trim().max(100).default('Dar es Salaam'),
  country: z.string().trim().max(100).default('Tanzania'),
  paymentTermsDays: z.coerce.number().int().min(0).max(365).default(30),
  creditLimit: z.coerce.number().min(0).default(0),
  openingBalance: z.coerce.number().default(0),
  notes: optRichText,
  isActive: z.boolean().default(true),
});

const productSchema = z.object({
  sku: z
    .string()
    .trim()
    .max(40)
    .optional()
    .nullable()
    .transform((v) => (v ? v.toUpperCase() : '')),
  barcode: optStr,
  name: z.string().trim().min(2).max(180),
  description: optRichText,
  productType: z.enum(['SINGLE', 'SERVICE', 'COMBO']).default('SINGLE'),
  categoryId: z.string().uuid().optional().nullable().or(z.literal('')).transform((v) => v || null),
  brandId: z.string().uuid().optional().nullable().or(z.literal('')).transform((v) => v || null),
  unitId: z.string().uuid().optional().nullable().or(z.literal('')).transform((v) => v || null),
  taxCodeId: z.string().uuid().optional().nullable().or(z.literal('')).transform((v) => v || null),
  defaultSupplierId: z.string().uuid().optional().nullable().or(z.literal('')).transform((v) => v || null),
  costPrice: z.coerce.number().min(0).default(0),
  sellingPrice: z.coerce.number().min(0).default(0),
  wholesalePrice: z.coerce.number().min(0).default(0),
  minSellingPrice: z.coerce.number().min(0).default(0),
  reorderLevel: z.coerce.number().min(0).default(0),
  trackInventory: z.boolean().default(true),
  trackBatches: z.boolean().default(false),
  trackSerials: z.boolean().default(false),
  trackExpiry: z.boolean().default(false),
  warrantyMonths: z.coerce.number().int().min(0).max(120).default(0),
  isActive: z.boolean().default(true),
});

const simpleLookupSchema = z.object({
  code: z
    .string()
    .trim()
    .max(24)
    .optional()
    .nullable()
    .transform((v) => (v ? v.toUpperCase() : ''))
    .refine((v) => v === '' || /^[A-Z0-9_-]+$/.test(v), 'Invalid code format.'),
  name: z.string().trim().min(1).max(120),
  description: optRichText,
  allowDecimal: z.boolean().optional(),
  discountPercent: z.coerce.number().min(0).max(100).optional(),
});

const stockDocumentSchema = z.object({
  warehouseId: z.string().uuid(),
  targetWarehouseId: z.string().uuid().optional().nullable(),
  docType: z.enum([
    'OPENING_STOCK',
    'GOODS_RECEIPT',
    'STOCK_TRANSFER',
    'STOCK_ADJUSTMENT',
    'STOCK_COUNT',
    'DAMAGED',
    'LOST',
    'EXPIRED',
  ]),
  transactionDate: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
  reference: optStr,
  notes: optRichText,
  idempotencyKey: z.string().trim().max(120).optional().nullable(),
  lines: z
    .array(
      z.object({
        productId: z.string().uuid(),
        direction: z.enum(['IN', 'OUT']).optional(),
        quantity: z.coerce.number().min(0).default(0),
        unitCost: z.coerce.number().min(0).optional().nullable(),
        countedQty: z.coerce.number().min(0).optional().nullable(),
        batchNumber: optStr,
        expiryDate: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional().nullable().or(z.literal('')).transform((v) => v || null),
        notes: optStr,
      }),
    )
    .min(1),
});

const createAccountSchema = z.object({
  code: z
    .string()
    .trim()
    .max(20)
    .optional()
    .nullable()
    .transform((v) => (v ? v.toUpperCase() : ''))
    .refine((v) => v === '' || /^[A-Z0-9_-]{2,}$/.test(v), 'Invalid account code format.'),
  name: z.string().trim().min(2).max(140),
  accountType: z.enum(['ASSET', 'LIABILITY', 'EQUITY', 'REVENUE', 'COGS', 'EXPENSE']),
  subType: z.string().trim().min(2).max(40).default('OPERATING_EXPENSE'),
  normalBalance: z.enum(['DEBIT', 'CREDIT']),
  description: optRichText,
});

const manualJournalSchema = z.object({
  entryDate: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
  reference: optStr,
  description: z.string().trim().min(2).max(300),
  lines: z
    .array(
      z.object({
        accountId: z.string().uuid(),
        description: z.string().trim().min(1).max(240),
        debit: z.coerce.number().min(0).default(0),
        credit: z.coerce.number().min(0).default(0),
      }),
    )
    .min(2),
});

// -----------------------------------------------------------------------------
// MASTER DATA LOOKUPS (CATEGORIES, BRANDS, UOM, CUSTOMER GROUPS, PRICING)
// -----------------------------------------------------------------------------
router.get('/businesses/:businessId/master-lookups', async (req: AuthRequest, res) => {
  try {
    const businessId = parseUuid(req.params.businessId, res);
    if (!businessId) return;
    const authz = await authorizeBusinessPermission(req, res, businessId, 'master_data.contacts_products.view');
    if (!authz.ok) return;

    await ensureBusinessPhase2Defaults(businessId);
    const [catRows, brandRows, uomRows, cgRows, pgRows, taxRows] = await Promise.all([
      db.select().from(productCategories).where(eq(productCategories.businessId, businessId)).orderBy(productCategories.name),
      db.select().from(brands).where(eq(brands.businessId, businessId)).orderBy(brands.name),
      db.select().from(unitsOfMeasure).where(eq(unitsOfMeasure.businessId, businessId)).orderBy(unitsOfMeasure.code),
      db.select().from(customerGroups).where(eq(customerGroups.businessId, businessId)).orderBy(customerGroups.name),
      db.select().from(pricingGroups).where(eq(pricingGroups.businessId, businessId)).orderBy(pricingGroups.name),
      db.select().from(taxCodes).where(and(eq(taxCodes.businessId, businessId), eq(taxCodes.isActive, true))).orderBy(desc(taxCodes.isDefault), taxCodes.code),
    ]);

    res.json({
      categories: catRows,
      brands: brandRows,
      units: uomRows,
      customerGroups: cgRows,
      pricingGroups: pgRows,
      taxCodes: taxRows,
    });
  } catch (error) {
    handleError(res, error, 'GET /master-lookups');
  }
});

router.post('/businesses/:businessId/master-lookups/:kind', async (req: AuthRequest, res) => {
  try {
    const businessId = parseUuid(req.params.businessId, res);
    if (!businessId) return;
    const authz = await authorizeBusinessPermission(req, res, businessId, 'master_data.contacts_products.create');
    if (!authz.ok) return;

    const input = simpleLookupSchema.parse(req.body);
    const kind = req.params.kind;
    let finalCode = input.code;
    let created: unknown;

    if (kind === 'categories') {
      if (!finalCode) {
        const existing = await db.select({ code: productCategories.code }).from(productCategories).where(eq(productCategories.businessId, businessId));
        finalCode = generateUniqueCodeFromName(input.name, existing.map((r) => r.code), 16, 'CAT');
      }
      [created] = await db.insert(productCategories).values({ businessId, code: finalCode, name: input.name, description: input.description }).returning();
    } else if (kind === 'brands') {
      if (!finalCode) {
        const existing = await db.select({ code: brands.code }).from(brands).where(eq(brands.businessId, businessId));
        finalCode = generateUniqueCodeFromName(input.name, existing.map((r) => r.code), 16, 'BRD');
      }
      [created] = await db.insert(brands).values({ businessId, code: finalCode, name: input.name, description: input.description }).returning();
    } else if (kind === 'units') {
      if (!finalCode) {
        const existing = await db.select({ code: unitsOfMeasure.code }).from(unitsOfMeasure).where(eq(unitsOfMeasure.businessId, businessId));
        finalCode = generateUniqueCodeFromName(input.name, existing.map((r) => r.code), 12, 'UNT');
      }
      [created] = await db.insert(unitsOfMeasure).values({ businessId, code: finalCode, name: input.name, allowDecimal: Boolean(input.allowDecimal) }).returning();
    } else if (kind === 'customer-groups') {
      if (!finalCode) {
        const existing = await db.select({ code: customerGroups.code }).from(customerGroups).where(eq(customerGroups.businessId, businessId));
        finalCode = generateUniqueCodeFromName(input.name, existing.map((r) => r.code), 16, 'CG');
      }
      [created] = await db
        .insert(customerGroups)
        .values({ businessId, code: finalCode, name: input.name, discountPercent: (input.discountPercent ?? 0).toFixed(4), description: input.description })
        .returning();
    } else if (kind === 'pricing-groups') {
      if (!finalCode) {
        const existing = await db.select({ code: pricingGroups.code }).from(pricingGroups).where(eq(pricingGroups.businessId, businessId));
        finalCode = generateUniqueCodeFromName(input.name, existing.map((r) => r.code), 16, 'PG');
      }
      [created] = await db.insert(pricingGroups).values({ businessId, code: finalCode, name: input.name, description: input.description }).returning();
    } else {
      res.status(400).json({ error: 'Unknown lookup type.' });
      return;
    }

    await writeAuditLog({
      businessId,
      userId: req.authUser!.id,
      userEmail: req.authUser!.email,
      module: 'master_data',
      entityType: kind,
      action: 'CREATE',
      summary: `Created ${kind} entry ${input.name} (${finalCode})`,
      afterData: created as Record<string, unknown>,
    });

    res.status(201).json({ item: created });
  } catch (error) {
    handleError(res, error, 'POST /master-lookups/:kind');
  }
});

// -----------------------------------------------------------------------------
// CONTACTS (CUSTOMERS, SUPPLIERS, BOTH)
// -----------------------------------------------------------------------------
router.get('/businesses/:businessId/contacts', async (req: AuthRequest, res) => {
  try {
    const businessId = parseUuid(req.params.businessId, res);
    if (!businessId) return;
    const authz = await authorizeBusinessPermission(req, res, businessId, 'master_data.contacts_products.view');
    if (!authz.ok) return;

    await ensureBusinessPhase2Defaults(businessId);
    const typeFilter = typeof req.query.type === 'string' ? req.query.type.toUpperCase() : 'ALL';
    const q = typeof req.query.q === 'string' ? req.query.q.trim() : '';

    const conditions = [eq(contacts.businessId, businessId), isNull(contacts.deletedAt)];
    if (typeFilter === 'CUSTOMER') {
      conditions.push(or(eq(contacts.contactType, 'CUSTOMER'), eq(contacts.contactType, 'BOTH'))!);
    } else if (typeFilter === 'SUPPLIER') {
      conditions.push(or(eq(contacts.contactType, 'SUPPLIER'), eq(contacts.contactType, 'BOTH'))!);
    }
    if (q) {
      conditions.push(or(ilike(contacts.name, `%${q}%`), ilike(contacts.code, `%${q}%`), ilike(contacts.tinNumber, `%${q}%`), ilike(contacts.phone, `%${q}%`))!);
    }

    const rows = await db
      .select({
        id: contacts.id,
        businessId: contacts.businessId,
        code: contacts.code,
        contactType: contacts.contactType,
        name: contacts.name,
        companyName: contacts.companyName,
        customerGroupId: contacts.customerGroupId,
        customerGroupName: customerGroups.name,
        tinNumber: contacts.tinNumber,
        vrnNumber: contacts.vrnNumber,
        email: contacts.email,
        phone: contacts.phone,
        mobile: contacts.mobile,
        address: contacts.address,
        city: contacts.city,
        country: contacts.country,
        paymentTermsDays: contacts.paymentTermsDays,
        creditLimit: contacts.creditLimit,
        openingBalance: contacts.openingBalance,
        loyaltyPoints: contacts.loyaltyPoints,
        notes: contacts.notes,
        isActive: contacts.isActive,
        createdAt: contacts.createdAt,
      })
      .from(contacts)
      .leftJoin(customerGroups, eq(contacts.customerGroupId, customerGroups.id))
      .where(and(...conditions))
      .orderBy(contacts.name);

    res.json({ contacts: rows });
  } catch (error) {
    handleError(res, error, 'GET /contacts');
  }
});

router.post('/businesses/:businessId/contacts', async (req: AuthRequest, res) => {
  try {
    const businessId = parseUuid(req.params.businessId, res);
    if (!businessId) return;
    const authz = await authorizeBusinessPermission(req, res, businessId, 'master_data.contacts_products.create');
    if (!authz.ok) return;

    const input = contactSchema.parse(req.body);
    const [created] = await db.transaction(async (tx) => {
      const seqDef = CONTACT_SEQUENCE_MAP[input.contactType];
      const finalCode =
        input.code ||
        (await nextUniqueMasterCode(
          tx,
          businessId,
          seqDef.documentType,
          seqDef.prefix,
          seqDef.label,
          { padding: seqDef.padding, includeYear: false, resetFrequency: 'NEVER' },
          async (candidate) => {
            const hit = await tx
              .select({ id: contacts.id })
              .from(contacts)
              .where(and(eq(contacts.businessId, businessId), eq(contacts.code, candidate)))
              .limit(1);
            return hit.length > 0;
          },
        ));

      const rows = await tx
        .insert(contacts)
        .values({
          ...input,
          code: finalCode,
          businessId,
          creditLimit: input.creditLimit.toFixed(4),
          openingBalance: input.openingBalance.toFixed(4),
          createdBy: req.authUser!.id,
        })
        .returning();
      await writeAuditLog(
        {
          businessId,
          userId: req.authUser!.id,
          userEmail: req.authUser!.email,
          module: 'master_data',
          entityType: 'contact',
          entityId: rows[0].id,
          action: 'CREATE',
          summary: `Created ${input.contactType.toLowerCase()} ${rows[0].name} (${rows[0].code})`,
          afterData: rows[0] as unknown as Record<string, unknown>,
        },
        tx,
      );
      return rows;
    });
    res.status(201).json({ contact: created });
  } catch (error) {
    handleError(res, error, 'POST /contacts');
  }
});

router.patch('/businesses/:businessId/contacts/:id', async (req: AuthRequest, res) => {
  try {
    const businessId = parseUuid(req.params.businessId, res);
    const id = parseUuid(req.params.id, res);
    if (!businessId || !id) return;
    const authz = await authorizeBusinessPermission(req, res, businessId, 'master_data.contacts_products.edit');
    if (!authz.ok) return;

    const input = contactSchema.omit({ code: true }).partial().parse(req.body);
    const [existing] = await db
      .select()
      .from(contacts)
      .where(and(eq(contacts.id, id), eq(contacts.businessId, businessId), isNull(contacts.deletedAt)))
      .limit(1);
    if (!existing) {
      res.status(404).json({ error: 'Contact not found.' });
      return;
    }

    const patch: Record<string, unknown> = { ...input, updatedAt: new Date() };
    if (input.creditLimit !== undefined) patch.creditLimit = input.creditLimit.toFixed(4);
    if (input.openingBalance !== undefined) patch.openingBalance = input.openingBalance.toFixed(4);

    const [updated] = await db.update(contacts).set(patch).where(eq(contacts.id, id)).returning();
    await writeAuditLog({
      businessId,
      userId: req.authUser!.id,
      userEmail: req.authUser!.email,
      module: 'master_data',
      entityType: 'contact',
      entityId: id,
      action: 'UPDATE',
      summary: `Updated contact ${existing.name}`,
      beforeData: existing as unknown as Record<string, unknown>,
      afterData: updated as unknown as Record<string, unknown>,
    });
    res.json({ contact: updated });
  } catch (error) {
    handleError(res, error, 'PATCH /contacts/:id');
  }
});

router.delete('/businesses/:businessId/contacts/:id', async (req: AuthRequest, res) => {
  try {
    const businessId = parseUuid(req.params.businessId, res);
    const id = parseUuid(req.params.id, res);
    if (!businessId || !id) return;
    const authz = await authorizeBusinessPermission(req, res, businessId, 'master_data.contacts_products.delete');
    if (!authz.ok) return;

    await db
      .update(contacts)
      .set({ deletedAt: new Date(), isActive: false, updatedAt: new Date() })
      .where(and(eq(contacts.id, id), eq(contacts.businessId, businessId)));
    res.json({ deleted: true });
  } catch (error) {
    handleError(res, error, 'DELETE /contacts/:id');
  }
});

// -----------------------------------------------------------------------------
// PRODUCTS & SERVICES
// -----------------------------------------------------------------------------
router.get('/businesses/:businessId/products', async (req: AuthRequest, res) => {
  try {
    const businessId = parseUuid(req.params.businessId, res);
    if (!businessId) return;
    const authz = await authorizeBusinessPermission(req, res, businessId, 'master_data.contacts_products.view');
    if (!authz.ok) return;

    await ensureBusinessPhase2Defaults(businessId);
    const q = typeof req.query.q === 'string' ? req.query.q.trim() : '';
    const conditions = [eq(products.businessId, businessId), isNull(products.deletedAt)];
    if (q) {
      conditions.push(or(ilike(products.name, `%${q}%`), ilike(products.sku, `%${q}%`), ilike(products.barcode, `%${q}%`))!);
    }

    const rows = await db
      .select({
        id: products.id,
        sku: products.sku,
        barcode: products.barcode,
        name: products.name,
        description: products.description,
        productType: products.productType,
        categoryId: products.categoryId,
        categoryName: productCategories.name,
        brandId: products.brandId,
        brandName: brands.name,
        unitId: products.unitId,
        unitCode: unitsOfMeasure.code,
        taxCodeId: products.taxCodeId,
        taxCode: taxCodes.code,
        taxRate: taxCodes.rate,
        defaultSupplierId: products.defaultSupplierId,
        costPrice: products.costPrice,
        sellingPrice: products.sellingPrice,
        wholesalePrice: products.wholesalePrice,
        minSellingPrice: products.minSellingPrice,
        reorderLevel: products.reorderLevel,
        trackInventory: products.trackInventory,
        trackBatches: products.trackBatches,
        trackSerials: products.trackSerials,
        trackExpiry: products.trackExpiry,
        warrantyMonths: products.warrantyMonths,
        isActive: products.isActive,
        stockOnHand: sql<string>`COALESCE((SELECT SUM(sb.qty_on_hand) FROM stock_balances sb WHERE sb.product_id = ${products.id}), 0)`,
        stockValue: sql<string>`COALESCE((SELECT SUM(sb.total_value) FROM stock_balances sb WHERE sb.product_id = ${products.id}), 0)`,
      })
      .from(products)
      .leftJoin(productCategories, eq(products.categoryId, productCategories.id))
      .leftJoin(brands, eq(products.brandId, brands.id))
      .leftJoin(unitsOfMeasure, eq(products.unitId, unitsOfMeasure.id))
      .leftJoin(taxCodes, eq(products.taxCodeId, taxCodes.id))
      .where(and(...conditions))
      .orderBy(products.name);

    res.json({ products: rows });
  } catch (error) {
    handleError(res, error, 'GET /products');
  }
});

router.post('/businesses/:businessId/products', async (req: AuthRequest, res) => {
  try {
    const businessId = parseUuid(req.params.businessId, res);
    if (!businessId) return;
    const authz = await authorizeBusinessPermission(req, res, businessId, 'master_data.contacts_products.create');
    if (!authz.ok) return;

    const input = productSchema.parse(req.body);
    const trackInventory = input.productType === 'SERVICE' ? false : input.trackInventory;

    const [created] = await db.transaction(async (tx) => {
      let finalSku = input.sku;
      let finalBarcode = input.barcode;
      if (!finalSku || !finalBarcode) {
        const existing = await tx
          .select({ sku: products.sku, barcode: products.barcode })
          .from(products)
          .where(eq(products.businessId, businessId));
        if (!finalSku) {
          finalSku = generateSkuFromName(input.name, existing.map((r) => r.sku));
        }
        if (!finalBarcode) {
          finalBarcode = generateEan13Barcode(input.name, existing.map((r) => r.barcode ?? ''));
        }
      }

      const rows = await tx
        .insert(products)
        .values({
          ...input,
          sku: finalSku,
          barcode: finalBarcode,
          businessId,
          trackInventory,
          costPrice: input.costPrice.toFixed(4),
          sellingPrice: input.sellingPrice.toFixed(4),
          wholesalePrice: input.wholesalePrice.toFixed(4),
          minSellingPrice: input.minSellingPrice.toFixed(4),
          reorderLevel: input.reorderLevel.toFixed(6),
          createdBy: req.authUser!.id,
        })
        .returning();
      await writeAuditLog(
        {
          businessId,
          userId: req.authUser!.id,
          userEmail: req.authUser!.email,
          module: 'master_data',
          entityType: 'product',
          entityId: rows[0].id,
          action: 'CREATE',
          summary: `Created product ${rows[0].name} (SKU: ${rows[0].sku})`,
          afterData: rows[0] as unknown as Record<string, unknown>,
        },
        tx,
      );
      return rows;
    });
    res.status(201).json({ product: created });
  } catch (error) {
    handleError(res, error, 'POST /products');
  }
});

// Bulk CSV import endpoint (auto-creates missing Categories, Brands, Units + auto-generates SKU & EAN-13 Barcode)
const bulkProductRowSchema = z.object({
  sku: z.string().trim().max(40).optional().default(''),
  barcode: z.string().trim().max(64).optional().default(''),
  name: z.string().trim().min(2).max(180),
  description: z.string().trim().max(500).optional().default(''),
  productType: z.enum(['SINGLE', 'SERVICE', 'COMBO']).optional().default('SINGLE'),
  categoryName: z.string().trim().max(120).optional().default(''),
  brandName: z.string().trim().max(120).optional().default(''),
  unitCode: z.string().trim().max(24).optional().default(''),
  unitName: z.string().trim().max(80).optional().default(''),
  taxCode: z.string().trim().max(32).optional().default(''),
  costPrice: z.coerce.number().min(0).optional().default(0),
  sellingPrice: z.coerce.number().min(0).optional().default(0),
  wholesalePrice: z.coerce.number().min(0).optional().default(0),
  minSellingPrice: z.coerce.number().min(0).optional().default(0),
  reorderLevel: z.coerce.number().min(0).optional().default(0),
  trackInventory: z.boolean().optional().default(true),
});

router.post('/businesses/:businessId/products/bulk-import', async (req: AuthRequest, res) => {
  try {
    const businessId = parseUuid(req.params.businessId, res);
    if (!businessId) return;
    const authz = await authorizeBusinessPermission(req, res, businessId, 'master_data.contacts_products.create');
    if (!authz.ok) return;

    const payload = z.object({ rows: z.array(bulkProductRowSchema).min(1).max(500) }).parse(req.body);
    await ensureBusinessPhase2Defaults(businessId);

    const summary = await db.transaction(async (tx) => {
      const [existingProds, existingCats, existingBrands, existingUnits, existingTaxes] = await Promise.all([
        tx.select({ sku: products.sku, barcode: products.barcode }).from(products).where(eq(products.businessId, businessId)),
        tx.select().from(productCategories).where(eq(productCategories.businessId, businessId)),
        tx.select().from(brands).where(eq(brands.businessId, businessId)),
        tx.select().from(unitsOfMeasure).where(eq(unitsOfMeasure.businessId, businessId)),
        tx.select().from(taxCodes).where(and(eq(taxCodes.businessId, businessId), eq(taxCodes.isActive, true))),
      ]);

      const skuSet = new Set(existingProds.map((p) => p.sku.toUpperCase()));
      const barcodeSet = new Set(existingProds.map((p) => (p.barcode ?? '').trim()).filter(Boolean));
      const catByName = new Map(existingCats.map((c) => [c.name.trim().toLowerCase(), c.id]));
      const catCodes = new Set(existingCats.map((c) => c.code.toUpperCase()));
      const brandByName = new Map(existingBrands.map((b) => [b.name.trim().toLowerCase(), b.id]));
      const brandCodes = new Set(existingBrands.map((b) => b.code.toUpperCase()));
      const unitByKey = new Map<string, string>();
      for (const u of existingUnits) {
        unitByKey.set(u.code.trim().toLowerCase(), u.id);
        unitByKey.set(u.name.trim().toLowerCase(), u.id);
      }
      const unitCodes = new Set(existingUnits.map((u) => u.code.toUpperCase()));
      const taxByCode = new Map(existingTaxes.map((t) => [t.code.trim().toLowerCase(), t.id]));
      const defaultTaxId = existingTaxes.find((t) => t.isDefault)?.id ?? existingTaxes[0]?.id ?? null;

      let createdCount = 0;
      let skippedCount = 0;
      const results: Array<{ rowNumber: number; name: string; sku: string; barcode: string; status: string; reason?: string }> = [];

      const uniqueCode = (base: string, taken: Set<string>, maxLen = 16) => {
        const clean = (base || 'ITEM').toUpperCase().replace(/[^A-Z0-9]/g, '').slice(0, maxLen) || 'ITEM';
        if (!taken.has(clean)) {
          taken.add(clean);
          return clean;
        }
        for (let i = 1; i <= 999; i += 1) {
          const cand = `${clean.slice(0, Math.max(2, maxLen - 2))}${i}`;
          if (!taken.has(cand)) {
            taken.add(cand);
            return cand;
          }
        }
        return `${clean.slice(0, 8)}${Date.now().toString().slice(-4)}`;
      };

      for (let idx = 0; idx < payload.rows.length; idx += 1) {
        const row = payload.rows[idx];
        const rowNumber = idx + 1;

        const cleanSkuInput = row.sku.trim().toUpperCase();
        if (cleanSkuInput && skuSet.has(cleanSkuInput)) {
          skippedCount += 1;
          results.push({ rowNumber, name: row.name, sku: cleanSkuInput, barcode: row.barcode, status: 'SKIPPED', reason: 'Duplicate SKU already exists' });
          continue;
        }

        const finalSku = cleanSkuInput || generateSkuFromName(row.name, skuSet);
        const finalBarcode = row.barcode.trim() || generateEan13Barcode(row.name, barcodeSet);
        skuSet.add(finalSku);
        barcodeSet.add(finalBarcode);

        let categoryId: string | null = null;
        if (row.categoryName) {
          const key = row.categoryName.toLowerCase();
          categoryId = catByName.get(key) ?? null;
          if (!categoryId) {
            const code = uniqueCode(generateCodeFromName(row.categoryName, 10), catCodes, 12);
            const [cat] = await tx
              .insert(productCategories)
              .values({ businessId, code, name: row.categoryName })
              .returning();
            categoryId = cat.id;
            catByName.set(key, cat.id);
          }
        }

        let brandId: string | null = null;
        if (row.brandName) {
          const key = row.brandName.toLowerCase();
          brandId = brandByName.get(key) ?? null;
          if (!brandId) {
            const code = uniqueCode(generateCodeFromName(row.brandName, 10), brandCodes, 12);
            const [br] = await tx
              .insert(brands)
              .values({ businessId, code, name: row.brandName })
              .returning();
            brandId = br.id;
            brandByName.set(key, br.id);
          }
        }

        let unitId: string | null = null;
        const unitLookup = (row.unitCode || row.unitName).trim().toLowerCase();
        if (unitLookup) {
          unitId = unitByKey.get(unitLookup) ?? null;
          if (!unitId) {
            const desiredCode = row.unitCode ? row.unitCode.toUpperCase() : generateCodeFromName(row.unitName, 6);
            const code = uniqueCode(desiredCode, unitCodes, 10);
            const label = row.unitName || desiredCode;
            const [u] = await tx
              .insert(unitsOfMeasure)
              .values({ businessId, code, name: label, allowDecimal: false })
              .returning();
            unitId = u.id;
            unitByKey.set(code.toLowerCase(), u.id);
            unitByKey.set(label.toLowerCase(), u.id);
          }
        }

        const taxCodeId = row.taxCode ? (taxByCode.get(row.taxCode.toLowerCase()) ?? defaultTaxId) : defaultTaxId;
        const trackInv = row.productType === 'SERVICE' ? false : row.trackInventory;

        await tx.insert(products).values({
          businessId,
          sku: finalSku,
          barcode: finalBarcode,
          name: row.name,
          description: row.description || null,
          productType: row.productType,
          categoryId,
          brandId,
          unitId,
          taxCodeId,
          costPrice: row.costPrice.toFixed(4),
          sellingPrice: row.sellingPrice.toFixed(4),
          wholesalePrice: row.wholesalePrice.toFixed(4),
          minSellingPrice: row.minSellingPrice.toFixed(4),
          reorderLevel: row.reorderLevel.toFixed(6),
          trackInventory: trackInv,
          isActive: true,
          createdBy: req.authUser!.id,
        });

        createdCount += 1;
        results.push({ rowNumber, name: row.name, sku: finalSku, barcode: finalBarcode, status: 'CREATED' });
      }

      await writeAuditLog(
        {
          businessId,
          userId: req.authUser!.id,
          userEmail: req.authUser!.email,
          module: 'master_data',
          entityType: 'product',
          action: 'IMPORT',
          summary: `Bulk imported ${createdCount} product(s) (${skippedCount} skipped)`,
          afterData: { createdCount, skippedCount, totalRows: payload.rows.length },
        },
        tx,
      );

      return { createdCount, skippedCount, results };
    });

    res.status(201).json(summary);
  } catch (error) {
    handleError(res, error, 'POST /products/bulk-import');
  }
});

router.patch('/businesses/:businessId/products/:id', async (req: AuthRequest, res) => {
  try {
    const businessId = parseUuid(req.params.businessId, res);
    const id = parseUuid(req.params.id, res);
    if (!businessId || !id) return;
    const authz = await authorizeBusinessPermission(req, res, businessId, 'master_data.contacts_products.edit');
    if (!authz.ok) return;

    const input = productSchema.omit({ sku: true }).partial().parse(req.body);
    const [existing] = await db
      .select()
      .from(products)
      .where(and(eq(products.id, id), eq(products.businessId, businessId), isNull(products.deletedAt)))
      .limit(1);
    if (!existing) {
      res.status(404).json({ error: 'Product not found.' });
      return;
    }

    const patch: Record<string, unknown> = { ...input, updatedAt: new Date() };
    if (input.costPrice !== undefined) patch.costPrice = input.costPrice.toFixed(4);
    if (input.sellingPrice !== undefined) patch.sellingPrice = input.sellingPrice.toFixed(4);
    if (input.wholesalePrice !== undefined) patch.wholesalePrice = input.wholesalePrice.toFixed(4);
    if (input.minSellingPrice !== undefined) patch.minSellingPrice = input.minSellingPrice.toFixed(4);
    if (input.reorderLevel !== undefined) patch.reorderLevel = input.reorderLevel.toFixed(6);

    const [updated] = await db.update(products).set(patch).where(eq(products.id, id)).returning();
    res.json({ product: updated });
  } catch (error) {
    handleError(res, error, 'PATCH /products/:id');
  }
});

// -----------------------------------------------------------------------------
// INVENTORY BALANCES, COST LAYERS, MOVEMENTS, & ATOMIC STOCK DOCUMENTS
// -----------------------------------------------------------------------------
router.get('/businesses/:businessId/inventory/balances', async (req: AuthRequest, res) => {
  try {
    const businessId = parseUuid(req.params.businessId, res);
    if (!businessId) return;
    const authz = await authorizeBusinessPermission(req, res, businessId, 'inventory.stock.view');
    if (!authz.ok) return;

    await ensureBusinessPhase2Defaults(businessId);
    const warehouseFilter = typeof req.query.warehouseId === 'string' && req.query.warehouseId ? req.query.warehouseId : null;
    const conditions = [eq(stockBalances.businessId, businessId)];
    if (warehouseFilter) conditions.push(eq(stockBalances.warehouseId, warehouseFilter));

    const rows = await db
      .select({
        id: stockBalances.id,
        warehouseId: stockBalances.warehouseId,
        warehouseName: warehouses.name,
        productId: stockBalances.productId,
        sku: products.sku,
        productName: products.name,
        unitCode: unitsOfMeasure.code,
        reorderLevel: products.reorderLevel,
        qtyOnHand: stockBalances.qtyOnHand,
        qtyReserved: stockBalances.qtyReserved,
        totalValue: stockBalances.totalValue,
        avgUnitCost: stockBalances.avgUnitCost,
        updatedAt: stockBalances.updatedAt,
      })
      .from(stockBalances)
      .innerJoin(warehouses, eq(stockBalances.warehouseId, warehouses.id))
      .innerJoin(products, eq(stockBalances.productId, products.id))
      .leftJoin(unitsOfMeasure, eq(products.unitId, unitsOfMeasure.id))
      .where(and(...conditions))
      .orderBy(products.name, warehouses.name);

    const lowStockAlerts = rows.filter((r) => new Decimal(r.reorderLevel).gt(0) && new Decimal(r.qtyOnHand).lte(new Decimal(r.reorderLevel)));

    // Open FIFO cost layers & expiring batches (within 60 days)
    const sixtyDaysOut = new Date(Date.now() + 60 * 86400 * 1000).toISOString().slice(0, 10);
    const [layers, expiringBatches] = await Promise.all([
      db
        .select({
          id: stockCostLayers.id,
          warehouseName: warehouses.name,
          sku: products.sku,
          productName: products.name,
          qtyReceived: stockCostLayers.qtyReceived,
          qtyRemaining: stockCostLayers.qtyRemaining,
          unitCost: stockCostLayers.unitCost,
          receivedAt: stockCostLayers.receivedAt,
        })
        .from(stockCostLayers)
        .innerJoin(warehouses, eq(stockCostLayers.warehouseId, warehouses.id))
        .innerJoin(products, eq(stockCostLayers.productId, products.id))
        .where(and(eq(stockCostLayers.businessId, businessId), gt(stockCostLayers.qtyRemaining, '0')))
        .orderBy(asc(stockCostLayers.receivedAt))
        .limit(100),
      db
        .select({
          id: stockBatches.id,
          warehouseName: warehouses.name,
          productName: products.name,
          batchNumber: stockBatches.batchNumber,
          expiryDate: stockBatches.expiryDate,
          qtyRemaining: stockBatches.qtyRemaining,
        })
        .from(stockBatches)
        .innerJoin(warehouses, eq(stockBatches.warehouseId, warehouses.id))
        .innerJoin(products, eq(stockBatches.productId, products.id))
        .where(and(eq(stockBatches.businessId, businessId), gt(stockBatches.qtyRemaining, '0'), lte(stockBatches.expiryDate, sixtyDaysOut)))
        .orderBy(asc(stockBatches.expiryDate))
        .limit(50),
    ]);

    const totalInventoryValue = rows.reduce((sum, r) => sum.plus(new Decimal(r.totalValue)), new Decimal(0));

    res.json({
      balances: rows,
      lowStockAlerts,
      fifoLayers: layers,
      expiringBatches,
      totalInventoryValue: totalInventoryValue.toFixed(4),
    });
  } catch (error) {
    handleError(res, error, 'GET /inventory/balances');
  }
});

router.get('/businesses/:businessId/inventory/movements', async (req: AuthRequest, res) => {
  try {
    const businessId = parseUuid(req.params.businessId, res);
    if (!businessId) return;
    const authz = await authorizeBusinessPermission(req, res, businessId, 'inventory.stock.view');
    if (!authz.ok) return;

    const rows = await db
      .select({
        id: stockMovements.id,
        warehouseName: warehouses.name,
        sku: products.sku,
        productName: products.name,
        movementType: stockMovements.movementType,
        direction: stockMovements.direction,
        quantity: stockMovements.quantity,
        unitCost: stockMovements.unitCost,
        totalCost: stockMovements.totalCost,
        balanceAfterQty: stockMovements.balanceAfterQty,
        balanceAfterValue: stockMovements.balanceAfterValue,
        reference: stockMovements.reference,
        createdAt: stockMovements.createdAt,
      })
      .from(stockMovements)
      .innerJoin(warehouses, eq(stockMovements.warehouseId, warehouses.id))
      .innerJoin(products, eq(stockMovements.productId, products.id))
      .where(eq(stockMovements.businessId, businessId))
      .orderBy(desc(stockMovements.createdAt))
      .limit(200);

    res.json({ movements: rows });
  } catch (error) {
    handleError(res, error, 'GET /inventory/movements');
  }
});

router.get('/businesses/:businessId/inventory/documents', async (req: AuthRequest, res) => {
  try {
    const businessId = parseUuid(req.params.businessId, res);
    if (!businessId) return;
    const authz = await authorizeBusinessPermission(req, res, businessId, 'inventory.stock.view');
    if (!authz.ok) return;

    const docs = await db
      .select({
        id: stockDocuments.id,
        docNumber: stockDocuments.docNumber,
        docType: stockDocuments.docType,
        status: stockDocuments.status,
        transactionDate: stockDocuments.transactionDate,
        warehouseId: stockDocuments.warehouseId,
        warehouseName: warehouses.name,
        reference: stockDocuments.reference,
        notes: stockDocuments.notes,
        totalValue: stockDocuments.totalValue,
        journalEntryId: stockDocuments.journalEntryId,
        postedAt: stockDocuments.postedAt,
      })
      .from(stockDocuments)
      .innerJoin(warehouses, eq(stockDocuments.warehouseId, warehouses.id))
      .where(eq(stockDocuments.businessId, businessId))
      .orderBy(desc(stockDocuments.createdAt))
      .limit(100);

    res.json({ documents: docs });
  } catch (error) {
    handleError(res, error, 'GET /inventory/documents');
  }
});

router.post('/businesses/:businessId/inventory/documents', async (req: AuthRequest, res) => {
  try {
    const businessId = parseUuid(req.params.businessId, res);
    if (!businessId) return;
    const authz = await authorizeBusinessPermission(req, res, businessId, 'inventory.stock.create');
    if (!authz.ok) return;

    await ensureBusinessPhase2Defaults(businessId);
    const input = stockDocumentSchema.parse(req.body);

    const doc = await db.transaction(async (tx) => {
      return postStockDocument(tx, {
        businessId,
        warehouseId: input.warehouseId,
        targetWarehouseId: input.targetWarehouseId ?? null,
        docType: input.docType,
        transactionDate: input.transactionDate,
        reference: input.reference ?? null,
        notes: input.notes ?? null,
        idempotencyKey: input.idempotencyKey ?? null,
        lines: input.lines,
        actorUserId: req.authUser!.id,
        actorEmail: req.authUser!.email,
      });
    });

    res.status(201).json({ document: doc });
  } catch (error) {
    handleError(res, error, 'POST /inventory/documents');
  }
});

// -----------------------------------------------------------------------------
// SHARED ACCOUNTING CORE: CHART OF ACCOUNTS, POSTING RULES, JOURNALS, TRIAL BALANCE
// -----------------------------------------------------------------------------
router.get('/businesses/:businessId/accounting/accounts', async (req: AuthRequest, res) => {
  try {
    const businessId = parseUuid(req.params.businessId, res);
    if (!businessId) return;
    const authz = await authorizeBusinessPermission(req, res, businessId, 'accounting.ledger.view');
    if (!authz.ok) return;

    await ensureBusinessPhase2Defaults(businessId);

    const rows = await db
      .select({
        id: chartOfAccounts.id,
        code: chartOfAccounts.code,
        name: chartOfAccounts.name,
        accountType: chartOfAccounts.accountType,
        subType: chartOfAccounts.subType,
        normalBalance: chartOfAccounts.normalBalance,
        isControlAccount: chartOfAccounts.isControlAccount,
        isSystemAccount: chartOfAccounts.isSystemAccount,
        isActive: chartOfAccounts.isActive,
        description: chartOfAccounts.description,
        totalDebit: sql<string>`COALESCE((SELECT SUM(jl.debit) FROM journal_entry_lines jl WHERE jl.account_id = ${chartOfAccounts.id}), 0)`,
        totalCredit: sql<string>`COALESCE((SELECT SUM(jl.credit) FROM journal_entry_lines jl WHERE jl.account_id = ${chartOfAccounts.id}), 0)`,
      })
      .from(chartOfAccounts)
      .where(eq(chartOfAccounts.businessId, businessId))
      .orderBy(chartOfAccounts.code);

    const rules = await db
      .select()
      .from(accountPostingRules)
      .where(eq(accountPostingRules.businessId, businessId))
      .orderBy(accountPostingRules.eventKey);

    let tbDebit = new Decimal(0);
    let tbCredit = new Decimal(0);
    const enriched = rows.map((r) => {
      const dr = new Decimal(r.totalDebit);
      const cr = new Decimal(r.totalCredit);
      tbDebit = tbDebit.plus(dr);
      tbCredit = tbCredit.plus(cr);
      const net = r.normalBalance === 'DEBIT' ? dr.minus(cr) : cr.minus(dr);
      return {
        ...r,
        totalDebit: dr.toFixed(4),
        totalCredit: cr.toFixed(4),
        balance: net.toFixed(4),
      };
    });

    res.json({
      accounts: enriched,
      postingRules: rules,
      trialBalance: {
        totalDebit: tbDebit.toFixed(4),
        totalCredit: tbCredit.toFixed(4),
        isBalanced: tbDebit.equals(tbCredit),
      },
    });
  } catch (error) {
    handleError(res, error, 'GET /accounting/accounts');
  }
});

router.post('/businesses/:businessId/accounting/accounts', async (req: AuthRequest, res) => {
  try {
    const businessId = parseUuid(req.params.businessId, res);
    if (!businessId) return;
    const authz = await authorizeBusinessPermission(req, res, businessId, 'accounting.ledger.manage_settings');
    if (!authz.ok) return;

    const input = createAccountSchema.parse(req.body);
    let finalCode = input.code;
    if (!finalCode) {
      const existingAccs = await db
        .select({ code: chartOfAccounts.code })
        .from(chartOfAccounts)
        .where(eq(chartOfAccounts.businessId, businessId));
      finalCode = suggestNextAccountCode(
        input.accountType,
        existingAccs.map((a) => a.code),
      );
    }

    const [created] = await db
      .insert(chartOfAccounts)
      .values({ ...input, code: finalCode, businessId, isSystemAccount: false, isControlAccount: false })
      .returning();

    await writeAuditLog({
      businessId,
      userId: req.authUser!.id,
      userEmail: req.authUser!.email,
      module: 'accounting',
      entityType: 'account',
      entityId: created.id,
      action: 'CREATE',
      summary: `Created ledger account ${created.code} — ${created.name}`,
      afterData: created as unknown as Record<string, unknown>,
    });
    res.status(201).json({ account: created });
  } catch (error) {
    handleError(res, error, 'POST /accounting/accounts');
  }
});

router.get('/businesses/:businessId/accounting/journals', async (req: AuthRequest, res) => {
  try {
    const businessId = parseUuid(req.params.businessId, res);
    if (!businessId) return;
    const authz = await authorizeBusinessPermission(req, res, businessId, 'accounting.ledger.view');
    if (!authz.ok) return;

    const entries = await db
      .select()
      .from(journalEntries)
      .where(eq(journalEntries.businessId, businessId))
      .orderBy(desc(journalEntries.postedAt))
      .limit(100);

    res.json({ journals: entries });
  } catch (error) {
    handleError(res, error, 'GET /accounting/journals');
  }
});

router.get('/businesses/:businessId/accounting/journals/:journalId', async (req: AuthRequest, res) => {
  try {
    const businessId = parseUuid(req.params.businessId, res);
    const journalId = parseUuid(req.params.journalId, res);
    if (!businessId || !journalId) return;
    const authz = await authorizeBusinessPermission(req, res, businessId, 'accounting.ledger.view');
    if (!authz.ok) return;

    const [entry] = await db
      .select()
      .from(journalEntries)
      .where(and(eq(journalEntries.id, journalId), eq(journalEntries.businessId, businessId)))
      .limit(1);
    if (!entry) {
      res.status(404).json({ error: 'Journal entry not found.' });
      return;
    }

    const lines = await db
      .select({
        id: journalEntryLines.id,
        lineNumber: journalEntryLines.lineNumber,
        accountCode: chartOfAccounts.code,
        accountName: chartOfAccounts.name,
        description: journalEntryLines.description,
        debit: journalEntryLines.debit,
        credit: journalEntryLines.credit,
      })
      .from(journalEntryLines)
      .innerJoin(chartOfAccounts, eq(journalEntryLines.accountId, chartOfAccounts.id))
      .where(eq(journalEntryLines.journalEntryId, journalId))
      .orderBy(asc(journalEntryLines.lineNumber));

    res.json({ journal: entry, lines });
  } catch (error) {
    handleError(res, error, 'GET /accounting/journals/:id');
  }
});

router.post('/businesses/:businessId/accounting/journals', async (req: AuthRequest, res) => {
  try {
    const businessId = parseUuid(req.params.businessId, res);
    if (!businessId) return;
    const authz = await authorizeBusinessPermission(req, res, businessId, 'accounting.ledger.create');
    if (!authz.ok) return;

    await ensureBusinessPhase2Defaults(businessId);
    const input = manualJournalSchema.parse(req.body);
    const entry = await db.transaction(async (tx) => {
      return postJournalEntry(tx, {
        businessId,
        entryDate: input.entryDate,
        sourceModule: 'MANUAL',
        reference: input.reference ?? null,
        description: input.description,
        lines: input.lines,
        actorUserId: req.authUser!.id,
        actorEmail: req.authUser!.email,
      });
    });

    res.status(201).json({ journal: entry });
  } catch (error) {
    handleError(res, error, 'POST /accounting/journals');
  }
});

router.post('/businesses/:businessId/accounting/journals/:journalId/reverse', async (req: AuthRequest, res) => {
  try {
    const businessId = parseUuid(req.params.businessId, res);
    const journalId = parseUuid(req.params.journalId, res);
    if (!businessId || !journalId) return;
    const authz = await authorizeBusinessPermission(req, res, businessId, 'accounting.ledger.reverse');
    if (!authz.ok) return;

    const reason = typeof req.body?.reason === 'string' && req.body.reason.trim() ? req.body.reason.trim() : 'Manual reversal';
    const reversal = await db.transaction(async (tx) => {
      return reverseJournalEntry(tx, {
        businessId,
        journalEntryId: journalId,
        reason,
        actorUserId: req.authUser!.id,
        actorEmail: req.authUser!.email,
      });
    });

    res.status(201).json({ reversal });
  } catch (error) {
    handleError(res, error, 'POST /accounting/journals/:id/reverse');
  }
});

// Reconciliation check: Inventory Sub-ledger value vs GL Account 1200 balance
router.get('/businesses/:businessId/accounting/reconcile-inventory', async (req: AuthRequest, res) => {
  try {
    const businessId = parseUuid(req.params.businessId, res);
    if (!businessId) return;
    const authz = await authorizeBusinessPermission(req, res, businessId, 'accounting.ledger.view');
    if (!authz.ok) return;

    await ensureBusinessPhase2Defaults(businessId);
    const [invRow] = await db
      .select({ total: sql<string>`COALESCE(SUM(total_value), 0)` })
      .from(stockBalances)
      .where(eq(stockBalances.businessId, businessId));

    const [glRow] = await db
      .select({
        debit: sql<string>`COALESCE(SUM(${journalEntryLines.debit}), 0)`,
        credit: sql<string>`COALESCE(SUM(${journalEntryLines.credit}), 0)`,
      })
      .from(journalEntryLines)
      .innerJoin(chartOfAccounts, eq(journalEntryLines.accountId, chartOfAccounts.id))
      .where(and(eq(journalEntryLines.businessId, businessId), eq(chartOfAccounts.subType, 'INVENTORY')));

    const subledgerVal = new Decimal(invRow?.total ?? 0).toDecimalPlaces(4);
    const glVal = new Decimal(glRow?.debit ?? 0).minus(new Decimal(glRow?.credit ?? 0)).toDecimalPlaces(4);
    const variance = subledgerVal.minus(glVal);

    res.json({
      inventorySubledgerValue: subledgerVal.toFixed(4),
      generalLedgerInventoryValue: glVal.toFixed(4),
      variance: variance.toFixed(4),
      isReconciled: variance.abs().lte('0.01'),
    });
  } catch (error) {
    handleError(res, error, 'GET /accounting/reconcile-inventory');
  }
});

// Unused imports safeguard check
void stockDocumentLines;

export default router;
