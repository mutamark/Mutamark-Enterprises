import { Router, type Response } from 'express';
import { and, desc, eq, ilike, inArray, isNull, or, sql } from 'drizzle-orm';
import { db } from '../../db/index.ts';
import {
  accountingPeriods,
  auditLogs,
  branches,
  businessSettings,
  businesses,
  contacts,
  departments,
  documentSequences,
  fiscalYears,
  loginHistory,
  permissions,
  rolePermissions,
  roles,
  taxCodes,
  userBusinessRoles,
  userCredentials,
  users,
  warehouses,
} from '../../db/schema.ts';
import { hashPassword } from '../services/password-auth.ts';
import {
  authorizeBusinessPermission,
  getEffectivePermissions,
  requireAuth,
  requireSuperAdmin,
  type AuthRequest,
} from '../../middleware/auth.ts';
import { writeAuditLog } from '../audit.ts';
import { DEFAULT_DOCUMENT_SEQUENCES, ensureSystemCatalogSeeded, provisionBusinessDefaults } from '../seed-catalog.ts';
import { nextUniqueMasterCode, peekDocumentNumber } from '../services/sequence.ts';
import { generateUniqueCodeFromName, generateUpperSnakeCode } from '../../lib/sku-barcode.ts';
import {
  assignUserRoleSchema,
  createBranchSchema,
  createBusinessSchema,
  createDepartmentSchema,
  createFiscalYearSchema,
  createRoleSchema,
  createTaxCodeSchema,
  createWarehouseSchema,
  updateBranchSchema,
  updateBusinessSchema,
  updateBusinessSettingsSchema,
  updateDepartmentSchema,
  updatePeriodStatusSchema,
  updateRoleSchema,
  updateSequenceSchema,
  updateUserStatusSchema,
  updateWarehouseSchema,
  uuidSchema,
} from '../validation.ts';
import { z } from 'zod';

const router = Router();

let catalogSeedPromise: Promise<void> | null = null;
async function ensureCatalogReady(): Promise<void> {
  if (!catalogSeedPromise) {
    catalogSeedPromise = ensureSystemCatalogSeeded().catch((err) => {
      catalogSeedPromise = null;
      throw err;
    });
  }
  await catalogSeedPromise;
}

function handleError(res: Response, error: unknown, context: string): void {
  const errObj = error as { code?: string; cause?: { code?: string }; message?: string };
  const pgCode = errObj?.code ?? errObj?.cause?.code;
  if (pgCode === '23505') {
    res.status(409).json({ error: 'A record with the same unique code or identifier already exists.' });
    return;
  }
  if (pgCode === '23503') {
    res.status(409).json({ error: 'Operation blocked because other records depend on this item.' });
    return;
  }
  if (error instanceof z.ZodError) {
    res.status(400).json({ error: 'Validation failed.', details: error.flatten().fieldErrors });
    return;
  }
  console.error(`[${context}]`, error);
  res.status(500).json({ error: 'An unexpected server error occurred. Please try again.' });
}

function parseUuid(value: string, res: Response): string | null {
  const parsed = uuidSchema.safeParse(value);
  if (!parsed.success) {
    res.status(400).json({ error: 'Invalid identifier format.' });
    return null;
  }
  return parsed.data;
}

const inviteUserSchema = z.object({
  email: z.string().trim().email().transform((v) => v.toLowerCase()),
  fullName: z.string().trim().min(2).max(120),
  phone: z.string().trim().max(40).optional().nullable(),
  jobTitle: z.string().trim().max(80).optional().nullable(),
  roleId: z.string().uuid(),
  branchId: z.string().uuid().optional().nullable(),
  warehouseId: z.string().uuid().optional().nullable(),
  departmentId: z.string().uuid().optional().nullable(),
});

// All routes require verified Firebase authentication
router.use(requireAuth);

// -----------------------------------------------------------------------------
// AUTH SESSION & BOOTSTRAP
// -----------------------------------------------------------------------------
router.get('/auth/me', async (req: AuthRequest, res) => {
  try {
    await ensureCatalogReady();
    const user = req.authUser!;

    // Fetch accessible businesses
    let accessibleBusinesses: (typeof businesses.$inferSelect)[] = [];
    if (user.isSuperAdmin) {
      accessibleBusinesses = await db
        .select()
        .from(businesses)
        .where(isNull(businesses.deletedAt))
        .orderBy(businesses.tradingName);
    } else {
      const assigned = await db
        .select({ businessId: userBusinessRoles.businessId })
        .from(userBusinessRoles)
        .where(and(eq(userBusinessRoles.userId, user.id), eq(userBusinessRoles.isActive, true)));
      const businessIds = [...new Set(assigned.map((a) => a.businessId))];
      if (businessIds.length === 0) {
        accessibleBusinesses = [];
      } else {
        accessibleBusinesses = await db
          .select()
          .from(businesses)
          .where(and(inArray(businesses.id, businessIds), isNull(businesses.deletedAt)))
          .orderBy(businesses.tradingName);
      }
    }

    const permissionsByBusiness: Record<string, string[]> = {};
    for (const biz of accessibleBusinesses) {
      const eff = await getEffectivePermissions(user, biz.id);
      permissionsByBusiness[biz.id] = [...eff.permissions];
    }

    res.json({
      user,
      businesses: accessibleBusinesses,
      permissionsByBusiness,
    });
  } catch (error) {
    handleError(res, error, 'GET /auth/me');
  }
});

// -----------------------------------------------------------------------------
// BUSINESSES (MULTI-TENANT ROOT)
// -----------------------------------------------------------------------------
router.get('/businesses', async (req: AuthRequest, res) => {
  try {
    const user = req.authUser!;
    let bizRows;
    if (user.isSuperAdmin) {
      bizRows = await db
        .select()
        .from(businesses)
        .where(isNull(businesses.deletedAt))
        .orderBy(businesses.createdAt);
    } else {
      const assigned = await db
        .select({ businessId: userBusinessRoles.businessId })
        .from(userBusinessRoles)
        .where(and(eq(userBusinessRoles.userId, user.id), eq(userBusinessRoles.isActive, true)));
      const ids = [...new Set(assigned.map((a) => a.businessId))];
      if (ids.length === 0) {
        res.json({ businesses: [] });
        return;
      }
      bizRows = await db
        .select()
        .from(businesses)
        .where(and(inArray(businesses.id, ids), isNull(businesses.deletedAt)))
        .orderBy(businesses.createdAt);
    }

    // Aggregate counts per business
    const enriched = await Promise.all(
      bizRows.map(async (biz) => {
        const [[branchCnt], [whCnt], [deptCnt], [userCnt]] = await Promise.all([
          db.select({ count: sql<number>`count(*)::int` }).from(branches).where(and(eq(branches.businessId, biz.id), isNull(branches.deletedAt))),
          db.select({ count: sql<number>`count(*)::int` }).from(warehouses).where(and(eq(warehouses.businessId, biz.id), isNull(warehouses.deletedAt))),
          db.select({ count: sql<number>`count(*)::int` }).from(departments).where(and(eq(departments.businessId, biz.id), isNull(departments.deletedAt))),
          db.select({ count: sql<number>`count(DISTINCT ${userBusinessRoles.userId})::int` }).from(userBusinessRoles).where(and(eq(userBusinessRoles.businessId, biz.id), eq(userBusinessRoles.isActive, true))),
        ]);
        return {
          ...biz,
          counts: {
            branches: branchCnt?.count ?? 0,
            warehouses: whCnt?.count ?? 0,
            departments: deptCnt?.count ?? 0,
            users: userCnt?.count ?? 0,
          },
        };
      }),
    );

    res.json({ businesses: enriched });
  } catch (error) {
    handleError(res, error, 'GET /businesses');
  }
});

router.post('/businesses', requireSuperAdmin, async (req: AuthRequest, res) => {
  try {
    await ensureCatalogReady();
    const input = createBusinessSchema.parse(req.body);
    const actor = req.authUser!;

    const created = await db.transaction(async (tx) => {
      let businessCode = input.code;
      if (!businessCode) {
        const existingBiz = await tx.select({ code: businesses.code }).from(businesses);
        businessCode = generateUniqueCodeFromName(
          input.tradingName,
          existingBiz.map((b) => b.code),
          16,
          'BIZ',
        );
      }

      const [biz] = await tx
        .insert(businesses)
        .values({
          code: businessCode,
          legalName: input.legalName,
          tradingName: input.tradingName,
          tinNumber: input.tinNumber,
          vrnNumber: input.vrnNumber,
          registrationNumber: input.registrationNumber,
          industry: input.industry,
          email: input.email,
          phone: input.phone,
          website: input.website,
          physicalAddress: input.physicalAddress,
          city: input.city,
          country: input.country,
          baseCurrency: input.baseCurrency,
          timezone: input.timezone,
          inventoryValuationMethod: input.inventoryValuationMethod,
          defaultTaxRate: input.defaultTaxRate.toFixed(4),
          taxInclusiveDefault: input.taxInclusiveDefault,
          fiscalYearStartMonth: input.fiscalYearStartMonth,
          decimalPrecision: input.decimalPrecision,
          createdBy: actor.id,
        })
        .returning();

      await provisionBusinessDefaults(tx, biz.id, actor.id, {
        fiscalYearStartMonth: input.fiscalYearStartMonth,
        defaultTaxRate: input.defaultTaxRate.toFixed(4),
        createHeadOffice: input.createHeadOffice,
        headOfficeName: input.headOfficeName,
        mainWarehouseName: input.mainWarehouseName,
        city: input.city,
        assignAdminUserId: actor.id,
      });

      await writeAuditLog(
        {
          businessId: biz.id,
          userId: actor.id,
          userEmail: actor.email,
          module: 'foundation',
          entityType: 'business',
          entityId: biz.id,
          action: 'CREATE',
          summary: `Registered business ${biz.tradingName} (${biz.code})`,
          afterData: biz as unknown as Record<string, unknown>,
          ipAddress: req.ip ?? null,
          userAgent: req.get('user-agent') ?? null,
        },
        tx,
      );

      return biz;
    });

    res.status(201).json({ business: created });
  } catch (error) {
    handleError(res, error, 'POST /businesses');
  }
});

router.patch('/businesses/:businessId', async (req: AuthRequest, res) => {
  try {
    const businessId = parseUuid(req.params.businessId, res);
    if (!businessId) return;
    const authz = await authorizeBusinessPermission(req, res, businessId, 'foundation.businesses.edit');
    if (!authz.ok) return;

    const input = updateBusinessSchema.parse(req.body);
    const [existing] = await db
      .select()
      .from(businesses)
      .where(and(eq(businesses.id, businessId), isNull(businesses.deletedAt)))
      .limit(1);
    if (!existing) {
      res.status(404).json({ error: 'Business not found.' });
      return;
    }

    const patch: Record<string, unknown> = { updatedAt: new Date() };
    for (const [k, v] of Object.entries(input)) {
      if (v === undefined) continue;
      patch[k] = k === 'defaultTaxRate' && typeof v === 'number' ? v.toFixed(4) : v;
    }

    const [updated] = await db.transaction(async (tx) => {
      const rows = await tx.update(businesses).set(patch).where(eq(businesses.id, businessId)).returning();
      await writeAuditLog(
        {
          businessId,
          userId: req.authUser!.id,
          userEmail: req.authUser!.email,
          module: 'foundation',
          entityType: 'business',
          entityId: businessId,
          action: 'UPDATE',
          summary: `Updated business profile for ${existing.tradingName}`,
          beforeData: existing as unknown as Record<string, unknown>,
          afterData: rows[0] as unknown as Record<string, unknown>,
          ipAddress: req.ip ?? null,
          userAgent: req.get('user-agent') ?? null,
        },
        tx,
      );
      return rows;
    });

    res.json({ business: updated });
  } catch (error) {
    handleError(res, error, 'PATCH /businesses/:id');
  }
});

// -----------------------------------------------------------------------------
// DASHBOARD SUMMARY (REAL DB DATA)
// -----------------------------------------------------------------------------
router.get('/businesses/:businessId/dashboard', async (req: AuthRequest, res) => {
  try {
    const businessId = parseUuid(req.params.businessId, res);
    if (!businessId) return;
    const authz = await authorizeBusinessPermission(req, res, businessId, 'foundation.businesses.view');
    if (!authz.ok) return;

    const [
      [branchCnt],
      [whCnt],
      [deptCnt],
      [userCnt],
      [roleCnt],
      [taxCnt],
      [openPeriodCnt],
      [fy],
      recentActivity,
    ] = await Promise.all([
      db.select({ count: sql<number>`count(*)::int` }).from(branches).where(and(eq(branches.businessId, businessId), isNull(branches.deletedAt))),
      db.select({ count: sql<number>`count(*)::int` }).from(warehouses).where(and(eq(warehouses.businessId, businessId), isNull(warehouses.deletedAt))),
      db.select({ count: sql<number>`count(*)::int` }).from(departments).where(and(eq(departments.businessId, businessId), isNull(departments.deletedAt))),
      db.select({ count: sql<number>`count(DISTINCT ${userBusinessRoles.userId})::int` }).from(userBusinessRoles).where(and(eq(userBusinessRoles.businessId, businessId), eq(userBusinessRoles.isActive, true))),
      db.select({ count: sql<number>`count(*)::int` }).from(roles).where(or(isNull(roles.businessId), eq(roles.businessId, businessId))),
      db.select({ count: sql<number>`count(*)::int` }).from(taxCodes).where(and(eq(taxCodes.businessId, businessId), eq(taxCodes.isActive, true))),
      db.select({ count: sql<number>`count(*)::int` }).from(accountingPeriods).where(and(eq(accountingPeriods.businessId, businessId), eq(accountingPeriods.status, 'OPEN'))),
      db.select().from(fiscalYears).where(and(eq(fiscalYears.businessId, businessId), eq(fiscalYears.isCurrent, true))).limit(1),
      db
        .select()
        .from(auditLogs)
        .where(eq(auditLogs.businessId, businessId))
        .orderBy(desc(auditLogs.createdAt))
        .limit(8),
    ]);

    res.json({
      stats: {
        branches: branchCnt?.count ?? 0,
        warehouses: whCnt?.count ?? 0,
        departments: deptCnt?.count ?? 0,
        users: userCnt?.count ?? 0,
        roles: roleCnt?.count ?? 0,
        activeTaxCodes: taxCnt?.count ?? 0,
        openPeriods: openPeriodCnt?.count ?? 0,
      },
      currentFiscalYear: fy ?? null,
      recentActivity,
    });
  } catch (error) {
    handleError(res, error, 'GET /dashboard');
  }
});

// -----------------------------------------------------------------------------
// BUSINESS & SYSTEM SETTINGS
// -----------------------------------------------------------------------------
router.get('/businesses/:businessId/settings', async (req: AuthRequest, res) => {
  try {
    const businessId = parseUuid(req.params.businessId, res);
    if (!businessId) return;
    const authz = await authorizeBusinessPermission(req, res, businessId, 'foundation.settings.view');
    if (!authz.ok) return;

    const [settings] = await db.select().from(businessSettings).where(eq(businessSettings.businessId, businessId)).limit(1);
    const [business] = await db.select().from(businesses).where(eq(businesses.id, businessId)).limit(1);
    res.json({ settings: settings ?? null, business: business ?? null });
  } catch (error) {
    handleError(res, error, 'GET /settings');
  }
});

router.patch('/businesses/:businessId/settings', async (req: AuthRequest, res) => {
  try {
    const businessId = parseUuid(req.params.businessId, res);
    if (!businessId) return;
    const authz = await authorizeBusinessPermission(req, res, businessId, 'foundation.settings.manage_settings');
    if (!authz.ok) return;

    const input = updateBusinessSettingsSchema.parse(req.body);
    const [existing] = await db.select().from(businessSettings).where(eq(businessSettings.businessId, businessId)).limit(1);

    const [updated] = await db.transaction(async (tx) => {
      const rows = await tx
        .update(businessSettings)
        .set({ ...input, updatedBy: req.authUser!.id, updatedAt: new Date() })
        .where(eq(businessSettings.businessId, businessId))
        .returning();
      await writeAuditLog(
        {
          businessId,
          userId: req.authUser!.id,
          userEmail: req.authUser!.email,
          module: 'settings',
          entityType: 'business_settings',
          entityId: businessId,
          action: 'SETTINGS_CHANGE',
          summary: 'Updated business operational & security settings',
          beforeData: (existing as unknown as Record<string, unknown>) ?? null,
          afterData: rows[0] as unknown as Record<string, unknown>,
          ipAddress: req.ip ?? null,
          userAgent: req.get('user-agent') ?? null,
        },
        tx,
      );
      return rows;
    });

    res.json({ settings: updated });
  } catch (error) {
    handleError(res, error, 'PATCH /settings');
  }
});

// -----------------------------------------------------------------------------
// BRANCHES
// -----------------------------------------------------------------------------
router.get('/businesses/:businessId/branches', async (req: AuthRequest, res) => {
  try {
    const businessId = parseUuid(req.params.businessId, res);
    if (!businessId) return;
    const authz = await authorizeBusinessPermission(req, res, businessId, 'foundation.branches.view');
    if (!authz.ok) return;

    const rows = await db
      .select()
      .from(branches)
      .where(and(eq(branches.businessId, businessId), isNull(branches.deletedAt)))
      .orderBy(desc(branches.isHeadOffice), branches.name);

    const filtered = authz.branchIds ? rows.filter((b) => authz.branchIds!.includes(b.id)) : rows;
    res.json({ branches: filtered });
  } catch (error) {
    handleError(res, error, 'GET /branches');
  }
});

router.post('/businesses/:businessId/branches', async (req: AuthRequest, res) => {
  try {
    const businessId = parseUuid(req.params.businessId, res);
    if (!businessId) return;
    const authz = await authorizeBusinessPermission(req, res, businessId, 'foundation.branches.create');
    if (!authz.ok) return;

    const input = createBranchSchema.parse(req.body);
    const [created] = await db.transaction(async (tx) => {
      if (input.isHeadOffice) {
        await tx.update(branches).set({ isHeadOffice: false }).where(eq(branches.businessId, businessId));
      }
      const branchCode =
        input.code ||
        (await nextUniqueMasterCode(
          tx,
          businessId,
          'BRANCH',
          'BR-',
          'Branch Code',
          { padding: 3, includeYear: false, resetFrequency: 'NEVER' },
          async (candidate) => {
            const hit = await tx
              .select({ id: branches.id })
              .from(branches)
              .where(and(eq(branches.businessId, businessId), eq(branches.code, candidate)))
              .limit(1);
            return hit.length > 0;
          },
        ));
      const rows = await tx
        .insert(branches)
        .values({ ...input, code: branchCode, businessId, createdBy: req.authUser!.id })
        .returning();
      await writeAuditLog(
        {
          businessId,
          branchId: rows[0].id,
          userId: req.authUser!.id,
          userEmail: req.authUser!.email,
          module: 'branches',
          entityType: 'branch',
          entityId: rows[0].id,
          action: 'CREATE',
          summary: `Created branch ${rows[0].name} (${rows[0].code})`,
          afterData: rows[0] as unknown as Record<string, unknown>,
          ipAddress: req.ip ?? null,
          userAgent: req.get('user-agent') ?? null,
        },
        tx,
      );
      return rows;
    });

    res.status(201).json({ branch: created });
  } catch (error) {
    handleError(res, error, 'POST /branches');
  }
});

router.patch('/businesses/:businessId/branches/:id', async (req: AuthRequest, res) => {
  try {
    const businessId = parseUuid(req.params.businessId, res);
    const id = parseUuid(req.params.id, res);
    if (!businessId || !id) return;
    const authz = await authorizeBusinessPermission(req, res, businessId, 'foundation.branches.edit');
    if (!authz.ok) return;

    const input = updateBranchSchema.parse(req.body);
    const [existing] = await db
      .select()
      .from(branches)
      .where(and(eq(branches.id, id), eq(branches.businessId, businessId), isNull(branches.deletedAt)))
      .limit(1);
    if (!existing) {
      res.status(404).json({ error: 'Branch not found.' });
      return;
    }

    const [updated] = await db.transaction(async (tx) => {
      if (input.isHeadOffice) {
        await tx.update(branches).set({ isHeadOffice: false }).where(eq(branches.businessId, businessId));
      }
      const rows = await tx
        .update(branches)
        .set({ ...input, updatedAt: new Date() })
        .where(and(eq(branches.id, id), eq(branches.businessId, businessId)))
        .returning();
      await writeAuditLog(
        {
          businessId,
          branchId: id,
          userId: req.authUser!.id,
          userEmail: req.authUser!.email,
          module: 'branches',
          entityType: 'branch',
          entityId: id,
          action: 'UPDATE',
          summary: `Updated branch ${existing.name}`,
          beforeData: existing as unknown as Record<string, unknown>,
          afterData: rows[0] as unknown as Record<string, unknown>,
          ipAddress: req.ip ?? null,
          userAgent: req.get('user-agent') ?? null,
        },
        tx,
      );
      return rows;
    });

    res.json({ branch: updated });
  } catch (error) {
    handleError(res, error, 'PATCH /branches/:id');
  }
});

router.delete('/businesses/:businessId/branches/:id', async (req: AuthRequest, res) => {
  try {
    const businessId = parseUuid(req.params.businessId, res);
    const id = parseUuid(req.params.id, res);
    if (!businessId || !id) return;
    const authz = await authorizeBusinessPermission(req, res, businessId, 'foundation.branches.delete');
    if (!authz.ok) return;

    const [existing] = await db
      .select()
      .from(branches)
      .where(and(eq(branches.id, id), eq(branches.businessId, businessId), isNull(branches.deletedAt)))
      .limit(1);
    if (!existing) {
      res.status(404).json({ error: 'Branch not found.' });
      return;
    }
    if (existing.isHeadOffice) {
      res.status(409).json({ error: 'Head Office cannot be deactivated while designated as primary branch.' });
      return;
    }
    const [activeWh] = await db
      .select({ count: sql<number>`count(*)::int` })
      .from(warehouses)
      .where(and(eq(warehouses.branchId, id), isNull(warehouses.deletedAt)));
    if ((activeWh?.count ?? 0) > 0) {
      res.status(409).json({ error: 'Deactivate or reassign linked warehouses before removing this branch.' });
      return;
    }

    await db.transaction(async (tx) => {
      await tx
        .update(branches)
        .set({ deletedAt: new Date(), isActive: false, updatedAt: new Date() })
        .where(and(eq(branches.id, id), eq(branches.businessId, businessId)));
      await writeAuditLog(
        {
          businessId,
          branchId: id,
          userId: req.authUser!.id,
          userEmail: req.authUser!.email,
          module: 'branches',
          entityType: 'branch',
          entityId: id,
          action: 'DELETE',
          summary: `Archived branch ${existing.name} (${existing.code})`,
          beforeData: existing as unknown as Record<string, unknown>,
          ipAddress: req.ip ?? null,
          userAgent: req.get('user-agent') ?? null,
        },
        tx,
      );
    });

    res.json({ deleted: true });
  } catch (error) {
    handleError(res, error, 'DELETE /branches/:id');
  }
});

// -----------------------------------------------------------------------------
// WAREHOUSES
// -----------------------------------------------------------------------------
router.get('/businesses/:businessId/warehouses', async (req: AuthRequest, res) => {
  try {
    const businessId = parseUuid(req.params.businessId, res);
    if (!businessId) return;
    const authz = await authorizeBusinessPermission(req, res, businessId, 'foundation.warehouses.view');
    if (!authz.ok) return;

    const rows = await db
      .select({
        id: warehouses.id,
        businessId: warehouses.businessId,
        branchId: warehouses.branchId,
        branchName: branches.name,
        code: warehouses.code,
        name: warehouses.name,
        warehouseType: warehouses.warehouseType,
        address: warehouses.address,
        keeperUserId: warehouses.keeperUserId,
        allowPosDeduction: warehouses.allowPosDeduction,
        isActive: warehouses.isActive,
        createdAt: warehouses.createdAt,
      })
      .from(warehouses)
      .innerJoin(branches, eq(warehouses.branchId, branches.id))
      .where(and(eq(warehouses.businessId, businessId), isNull(warehouses.deletedAt)))
      .orderBy(warehouses.name);

    res.json({ warehouses: rows });
  } catch (error) {
    handleError(res, error, 'GET /warehouses');
  }
});

router.post('/businesses/:businessId/warehouses', async (req: AuthRequest, res) => {
  try {
    const businessId = parseUuid(req.params.businessId, res);
    if (!businessId) return;
    const authz = await authorizeBusinessPermission(req, res, businessId, 'foundation.warehouses.create');
    if (!authz.ok) return;

    const input = createWarehouseSchema.parse(req.body);
    // Verify branch belongs to this business (tenant integrity)
    const [branch] = await db
      .select()
      .from(branches)
      .where(and(eq(branches.id, input.branchId), eq(branches.businessId, businessId), isNull(branches.deletedAt)))
      .limit(1);
    if (!branch) {
      res.status(400).json({ error: 'Selected branch does not belong to this business.' });
      return;
    }

    const [created] = await db.transaction(async (tx) => {
      const warehouseCode =
        input.code ||
        (await nextUniqueMasterCode(
          tx,
          businessId,
          'WAREHOUSE',
          'WH-',
          'Warehouse Code',
          { padding: 3, includeYear: false, resetFrequency: 'NEVER' },
          async (candidate) => {
            const hit = await tx
              .select({ id: warehouses.id })
              .from(warehouses)
              .where(and(eq(warehouses.businessId, businessId), eq(warehouses.code, candidate)))
              .limit(1);
            return hit.length > 0;
          },
        ));
      const rows = await tx
        .insert(warehouses)
        .values({ ...input, code: warehouseCode, businessId, createdBy: req.authUser!.id })
        .returning();
      await writeAuditLog(
        {
          businessId,
          branchId: input.branchId,
          userId: req.authUser!.id,
          userEmail: req.authUser!.email,
          module: 'warehouses',
          entityType: 'warehouse',
          entityId: rows[0].id,
          action: 'CREATE',
          summary: `Created warehouse ${rows[0].name} (${rows[0].code}) under ${branch.name}`,
          afterData: rows[0] as unknown as Record<string, unknown>,
          ipAddress: req.ip ?? null,
          userAgent: req.get('user-agent') ?? null,
        },
        tx,
      );
      return rows;
    });

    res.status(201).json({ warehouse: created });
  } catch (error) {
    handleError(res, error, 'POST /warehouses');
  }
});

router.patch('/businesses/:businessId/warehouses/:id', async (req: AuthRequest, res) => {
  try {
    const businessId = parseUuid(req.params.businessId, res);
    const id = parseUuid(req.params.id, res);
    if (!businessId || !id) return;
    const authz = await authorizeBusinessPermission(req, res, businessId, 'foundation.warehouses.edit');
    if (!authz.ok) return;

    const input = updateWarehouseSchema.parse(req.body);
    const [existing] = await db
      .select()
      .from(warehouses)
      .where(and(eq(warehouses.id, id), eq(warehouses.businessId, businessId), isNull(warehouses.deletedAt)))
      .limit(1);
    if (!existing) {
      res.status(404).json({ error: 'Warehouse not found.' });
      return;
    }
    if (input.branchId) {
      const [branch] = await db
        .select()
        .from(branches)
        .where(and(eq(branches.id, input.branchId), eq(branches.businessId, businessId), isNull(branches.deletedAt)))
        .limit(1);
      if (!branch) {
        res.status(400).json({ error: 'Selected branch does not belong to this business.' });
        return;
      }
    }

    const [updated] = await db.transaction(async (tx) => {
      const rows = await tx
        .update(warehouses)
        .set({ ...input, updatedAt: new Date() })
        .where(and(eq(warehouses.id, id), eq(warehouses.businessId, businessId)))
        .returning();
      await writeAuditLog(
        {
          businessId,
          branchId: rows[0].branchId,
          userId: req.authUser!.id,
          userEmail: req.authUser!.email,
          module: 'warehouses',
          entityType: 'warehouse',
          entityId: id,
          action: 'UPDATE',
          summary: `Updated warehouse ${existing.name}`,
          beforeData: existing as unknown as Record<string, unknown>,
          afterData: rows[0] as unknown as Record<string, unknown>,
          ipAddress: req.ip ?? null,
          userAgent: req.get('user-agent') ?? null,
        },
        tx,
      );
      return rows;
    });

    res.json({ warehouse: updated });
  } catch (error) {
    handleError(res, error, 'PATCH /warehouses/:id');
  }
});

router.delete('/businesses/:businessId/warehouses/:id', async (req: AuthRequest, res) => {
  try {
    const businessId = parseUuid(req.params.businessId, res);
    const id = parseUuid(req.params.id, res);
    if (!businessId || !id) return;
    const authz = await authorizeBusinessPermission(req, res, businessId, 'foundation.warehouses.delete');
    if (!authz.ok) return;

    const [existing] = await db
      .select()
      .from(warehouses)
      .where(and(eq(warehouses.id, id), eq(warehouses.businessId, businessId), isNull(warehouses.deletedAt)))
      .limit(1);
    if (!existing) {
      res.status(404).json({ error: 'Warehouse not found.' });
      return;
    }

    await db.transaction(async (tx) => {
      await tx
        .update(warehouses)
        .set({ deletedAt: new Date(), isActive: false, updatedAt: new Date() })
        .where(and(eq(warehouses.id, id), eq(warehouses.businessId, businessId)));
      await writeAuditLog(
        {
          businessId,
          branchId: existing.branchId,
          userId: req.authUser!.id,
          userEmail: req.authUser!.email,
          module: 'warehouses',
          entityType: 'warehouse',
          entityId: id,
          action: 'DELETE',
          summary: `Archived warehouse ${existing.name} (${existing.code})`,
          beforeData: existing as unknown as Record<string, unknown>,
          ipAddress: req.ip ?? null,
          userAgent: req.get('user-agent') ?? null,
        },
        tx,
      );
    });

    res.json({ deleted: true });
  } catch (error) {
    handleError(res, error, 'DELETE /warehouses/:id');
  }
});

// -----------------------------------------------------------------------------
// DEPARTMENTS
// -----------------------------------------------------------------------------
router.get('/businesses/:businessId/departments', async (req: AuthRequest, res) => {
  try {
    const businessId = parseUuid(req.params.businessId, res);
    if (!businessId) return;
    const authz = await authorizeBusinessPermission(req, res, businessId, 'foundation.departments.view');
    if (!authz.ok) return;

    const rows = await db
      .select({
        id: departments.id,
        businessId: departments.businessId,
        branchId: departments.branchId,
        branchName: branches.name,
        code: departments.code,
        name: departments.name,
        description: departments.description,
        headUserId: departments.headUserId,
        isActive: departments.isActive,
        createdAt: departments.createdAt,
      })
      .from(departments)
      .leftJoin(branches, eq(departments.branchId, branches.id))
      .where(and(eq(departments.businessId, businessId), isNull(departments.deletedAt)))
      .orderBy(departments.name);

    res.json({ departments: rows });
  } catch (error) {
    handleError(res, error, 'GET /departments');
  }
});

router.post('/businesses/:businessId/departments', async (req: AuthRequest, res) => {
  try {
    const businessId = parseUuid(req.params.businessId, res);
    if (!businessId) return;
    const authz = await authorizeBusinessPermission(req, res, businessId, 'foundation.departments.create');
    if (!authz.ok) return;

    const input = createDepartmentSchema.parse(req.body);
    if (input.branchId) {
      const [branch] = await db
        .select()
        .from(branches)
        .where(and(eq(branches.id, input.branchId), eq(branches.businessId, businessId)))
        .limit(1);
      if (!branch) {
        res.status(400).json({ error: 'Selected branch does not belong to this business.' });
        return;
      }
    }

    const [created] = await db.transaction(async (tx) => {
      const deptCode =
        input.code ||
        (await nextUniqueMasterCode(
          tx,
          businessId,
          'DEPARTMENT',
          'DEPT-',
          'Department Code',
          { padding: 3, includeYear: false, resetFrequency: 'NEVER' },
          async (candidate) => {
            const hit = await tx
              .select({ id: departments.id })
              .from(departments)
              .where(and(eq(departments.businessId, businessId), eq(departments.code, candidate)))
              .limit(1);
            return hit.length > 0;
          },
        ));
      const rows = await tx
        .insert(departments)
        .values({ ...input, code: deptCode, businessId, createdBy: req.authUser!.id })
        .returning();
      await writeAuditLog(
        {
          businessId,
          branchId: input.branchId ?? null,
          userId: req.authUser!.id,
          userEmail: req.authUser!.email,
          module: 'departments',
          entityType: 'department',
          entityId: rows[0].id,
          action: 'CREATE',
          summary: `Created department ${rows[0].name} (${rows[0].code})`,
          afterData: rows[0] as unknown as Record<string, unknown>,
          ipAddress: req.ip ?? null,
          userAgent: req.get('user-agent') ?? null,
        },
        tx,
      );
      return rows;
    });

    res.status(201).json({ department: created });
  } catch (error) {
    handleError(res, error, 'POST /departments');
  }
});

router.patch('/businesses/:businessId/departments/:id', async (req: AuthRequest, res) => {
  try {
    const businessId = parseUuid(req.params.businessId, res);
    const id = parseUuid(req.params.id, res);
    if (!businessId || !id) return;
    const authz = await authorizeBusinessPermission(req, res, businessId, 'foundation.departments.edit');
    if (!authz.ok) return;

    const input = updateDepartmentSchema.parse(req.body);
    const [existing] = await db
      .select()
      .from(departments)
      .where(and(eq(departments.id, id), eq(departments.businessId, businessId), isNull(departments.deletedAt)))
      .limit(1);
    if (!existing) {
      res.status(404).json({ error: 'Department not found.' });
      return;
    }

    const [updated] = await db.transaction(async (tx) => {
      const rows = await tx
        .update(departments)
        .set({ ...input, updatedAt: new Date() })
        .where(and(eq(departments.id, id), eq(departments.businessId, businessId)))
        .returning();
      await writeAuditLog(
        {
          businessId,
          userId: req.authUser!.id,
          userEmail: req.authUser!.email,
          module: 'departments',
          entityType: 'department',
          entityId: id,
          action: 'UPDATE',
          summary: `Updated department ${existing.name}`,
          beforeData: existing as unknown as Record<string, unknown>,
          afterData: rows[0] as unknown as Record<string, unknown>,
          ipAddress: req.ip ?? null,
          userAgent: req.get('user-agent') ?? null,
        },
        tx,
      );
      return rows;
    });

    res.json({ department: updated });
  } catch (error) {
    handleError(res, error, 'PATCH /departments/:id');
  }
});

router.delete('/businesses/:businessId/departments/:id', async (req: AuthRequest, res) => {
  try {
    const businessId = parseUuid(req.params.businessId, res);
    const id = parseUuid(req.params.id, res);
    if (!businessId || !id) return;
    const authz = await authorizeBusinessPermission(req, res, businessId, 'foundation.departments.delete');
    if (!authz.ok) return;

    const [existing] = await db
      .select()
      .from(departments)
      .where(and(eq(departments.id, id), eq(departments.businessId, businessId), isNull(departments.deletedAt)))
      .limit(1);
    if (!existing) {
      res.status(404).json({ error: 'Department not found.' });
      return;
    }

    await db.transaction(async (tx) => {
      await tx
        .update(departments)
        .set({ deletedAt: new Date(), isActive: false, updatedAt: new Date() })
        .where(and(eq(departments.id, id), eq(departments.businessId, businessId)));
      await writeAuditLog(
        {
          businessId,
          userId: req.authUser!.id,
          userEmail: req.authUser!.email,
          module: 'departments',
          entityType: 'department',
          entityId: id,
          action: 'DELETE',
          summary: `Archived department ${existing.name}`,
          beforeData: existing as unknown as Record<string, unknown>,
          ipAddress: req.ip ?? null,
          userAgent: req.get('user-agent') ?? null,
        },
        tx,
      );
    });

    res.json({ deleted: true });
  } catch (error) {
    handleError(res, error, 'DELETE /departments/:id');
  }
});

// -----------------------------------------------------------------------------
// PERMISSIONS & ROLES (RBAC MATRIX)
// -----------------------------------------------------------------------------
router.get('/permissions', async (_req: AuthRequest, res) => {
  try {
    await ensureCatalogReady();
    const rows = await db.select().from(permissions).orderBy(permissions.module, permissions.resource, permissions.action);
    res.json({ permissions: rows });
  } catch (error) {
    handleError(res, error, 'GET /permissions');
  }
});

router.get('/businesses/:businessId/roles', async (req: AuthRequest, res) => {
  try {
    const businessId = parseUuid(req.params.businessId, res);
    if (!businessId) return;
    const authz = await authorizeBusinessPermission(req, res, businessId, 'foundation.roles.view');
    if (!authz.ok) return;

    const roleRows = await db
      .select()
      .from(roles)
      .where(or(isNull(roles.businessId), eq(roles.businessId, businessId)))
      .orderBy(desc(roles.isSystemRole), roles.name);

    const roleIds = roleRows.map((r) => r.id);
    const mappings = roleIds.length
      ? await db
          .select({ roleId: rolePermissions.roleId, permissionId: rolePermissions.permissionId })
          .from(rolePermissions)
          .where(inArray(rolePermissions.roleId, roleIds))
      : [];

    const map = new Map<string, string[]>();
    for (const m of mappings) {
      const list = map.get(m.roleId) ?? [];
      list.push(m.permissionId);
      map.set(m.roleId, list);
    }

    res.json({
      roles: roleRows.map((r) => ({ ...r, permissionIds: map.get(r.id) ?? [] })),
    });
  } catch (error) {
    handleError(res, error, 'GET /roles');
  }
});

router.post('/businesses/:businessId/roles', async (req: AuthRequest, res) => {
  try {
    const businessId = parseUuid(req.params.businessId, res);
    if (!businessId) return;
    const authz = await authorizeBusinessPermission(req, res, businessId, 'foundation.roles.create');
    if (!authz.ok) return;

    const input = createRoleSchema.parse(req.body);
    const [created] = await db.transaction(async (tx) => {
      let roleCode = input.code;
      if (!roleCode) {
        const existingRoles = await tx
          .select({ code: roles.code })
          .from(roles)
          .where(or(eq(roles.businessId, businessId), isNull(roles.businessId)));
        roleCode = generateUpperSnakeCode(
          input.name,
          existingRoles.map((r) => r.code),
          36,
        );
      }

      const [role] = await tx
        .insert(roles)
        .values({
          businessId,
          code: roleCode,
          name: input.name,
          description: input.description,
          isSystemRole: false,
          createdBy: req.authUser!.id,
        })
        .returning();

      if (input.permissionIds.length > 0) {
        const validPerms = await tx
          .select({ id: permissions.id })
          .from(permissions)
          .where(inArray(permissions.id, input.permissionIds));
        if (validPerms.length > 0) {
          await tx
            .insert(rolePermissions)
            .values(validPerms.map((p) => ({ roleId: role.id, permissionId: p.id })))
            .onConflictDoNothing();
        }
      }

      await writeAuditLog(
        {
          businessId,
          userId: req.authUser!.id,
          userEmail: req.authUser!.email,
          module: 'roles',
          entityType: 'role',
          entityId: role.id,
          action: 'CREATE',
          summary: `Created custom role ${role.name} (${role.code}) with ${input.permissionIds.length} permissions`,
          afterData: { ...role, permissionCount: input.permissionIds.length },
          ipAddress: req.ip ?? null,
          userAgent: req.get('user-agent') ?? null,
        },
        tx,
      );
      return [role];
    });

    res.status(201).json({ role: { ...created, permissionIds: input.permissionIds } });
  } catch (error) {
    handleError(res, error, 'POST /roles');
  }
});

router.patch('/businesses/:businessId/roles/:roleId', async (req: AuthRequest, res) => {
  try {
    const businessId = parseUuid(req.params.businessId, res);
    const roleId = parseUuid(req.params.roleId, res);
    if (!businessId || !roleId) return;
    const authz = await authorizeBusinessPermission(req, res, businessId, 'foundation.roles.manage_settings');
    if (!authz.ok) return;

    const input = updateRoleSchema.parse(req.body);
    const [existing] = await db.select().from(roles).where(eq(roles.id, roleId)).limit(1);
    if (!existing || (existing.businessId !== null && existing.businessId !== businessId)) {
      res.status(404).json({ error: 'Role not found.' });
      return;
    }
    if (existing.isSystemRole && !req.authUser!.isSuperAdmin) {
      res.status(403).json({ error: 'Only a Super Administrator can modify global system role templates.' });
      return;
    }

    const updated = await db.transaction(async (tx) => {
      const [row] = await tx
        .update(roles)
        .set({
          name: input.name ?? existing.name,
          description: input.description !== undefined ? input.description : existing.description,
          isActive: input.isActive !== undefined ? input.isActive : existing.isActive,
          updatedAt: new Date(),
        })
        .where(eq(roles.id, roleId))
        .returning();

      if (input.permissionIds !== undefined) {
        await tx.delete(rolePermissions).where(eq(rolePermissions.roleId, roleId));
        if (input.permissionIds.length > 0) {
          const validPerms = await tx
            .select({ id: permissions.id })
            .from(permissions)
            .where(inArray(permissions.id, input.permissionIds));
          if (validPerms.length > 0) {
            await tx
              .insert(rolePermissions)
              .values(validPerms.map((p) => ({ roleId, permissionId: p.id })))
              .onConflictDoNothing();
          }
        }
      }

      await writeAuditLog(
        {
          businessId,
          userId: req.authUser!.id,
          userEmail: req.authUser!.email,
          module: 'roles',
          entityType: 'role',
          entityId: roleId,
          action: 'UPDATE',
          summary: `Updated role ${row.name} permissions`,
          afterData: { name: row.name, permissionCount: input.permissionIds?.length },
          ipAddress: req.ip ?? null,
          userAgent: req.get('user-agent') ?? null,
        },
        tx,
      );
      return row;
    });

    res.json({ role: { ...updated, permissionIds: input.permissionIds ?? [] } });
  } catch (error) {
    handleError(res, error, 'PATCH /roles/:roleId');
  }
});

// -----------------------------------------------------------------------------
// USERS & SCOPED ROLE ASSIGNMENTS
// -----------------------------------------------------------------------------
router.get('/businesses/:businessId/users', async (req: AuthRequest, res) => {
  try {
    const businessId = parseUuid(req.params.businessId, res);
    if (!businessId) return;
    const authz = await authorizeBusinessPermission(req, res, businessId, 'foundation.users.view');
    if (!authz.ok) return;

    const assignmentRows = await db
      .select({
        assignmentId: userBusinessRoles.id,
        userId: userBusinessRoles.userId,
        roleId: userBusinessRoles.roleId,
        roleName: roles.name,
        roleCode: roles.code,
        branchId: userBusinessRoles.branchId,
        branchName: branches.name,
        warehouseId: userBusinessRoles.warehouseId,
        warehouseName: warehouses.name,
        departmentId: userBusinessRoles.departmentId,
        departmentName: departments.name,
        isPrimary: userBusinessRoles.isPrimary,
        isActive: userBusinessRoles.isActive,
      })
      .from(userBusinessRoles)
      .innerJoin(roles, eq(userBusinessRoles.roleId, roles.id))
      .leftJoin(branches, eq(userBusinessRoles.branchId, branches.id))
      .leftJoin(warehouses, eq(userBusinessRoles.warehouseId, warehouses.id))
      .leftJoin(departments, eq(userBusinessRoles.departmentId, departments.id))
      .where(and(eq(userBusinessRoles.businessId, businessId), eq(userBusinessRoles.isActive, true)));

    const allUsers = req.authUser!.isSuperAdmin
      ? await db.select().from(users).orderBy(users.fullName)
      : assignmentRows.length
        ? await db
            .select()
            .from(users)
            .where(inArray(users.id, [...new Set(assignmentRows.map((a) => a.userId))]))
            .orderBy(users.fullName)
        : [];

    const byUser = new Map<string, typeof assignmentRows>();
    for (const a of assignmentRows) {
      const list = byUser.get(a.userId) ?? [];
      list.push(a);
      byUser.set(a.userId, list);
    }

    res.json({
      users: allUsers.map((u) => ({
        id: u.id,
        email: u.email,
        fullName: u.fullName,
        phone: u.phone,
        jobTitle: u.jobTitle,
        avatarUrl: u.avatarUrl,
        isSuperAdmin: u.isSuperAdmin,
        status: u.status,
        mfaEnforced: u.mfaEnforced,
        lastLoginAt: u.lastLoginAt,
        createdAt: u.createdAt,
        assignments: byUser.get(u.id) ?? [],
      })),
    });
  } catch (error) {
    handleError(res, error, 'GET /users');
  }
});

router.post('/businesses/:businessId/users/invite', async (req: AuthRequest, res) => {
  try {
    const businessId = parseUuid(req.params.businessId, res);
    if (!businessId) return;
    const authz = await authorizeBusinessPermission(req, res, businessId, 'foundation.users.create');
    if (!authz.ok) return;

    const input = inviteUserSchema.parse(req.body);
    const result = await db.transaction(async (tx) => {
      let [targetUser] = await tx.select().from(users).where(eq(users.email, input.email)).limit(1);
      if (!targetUser) {
        const [created] = await tx
          .insert(users)
          .values({
            uid: `invited:${input.email}`,
            email: input.email,
            fullName: input.fullName,
            phone: input.phone ?? null,
            jobTitle: input.jobTitle ?? null,
            status: 'INVITED',
          })
          .returning();
        targetUser = created;
      }

      const [assignment] = await tx
        .insert(userBusinessRoles)
        .values({
          userId: targetUser.id,
          businessId,
          roleId: input.roleId,
          branchId: input.branchId ?? null,
          warehouseId: input.warehouseId ?? null,
          departmentId: input.departmentId ?? null,
          isPrimary: true,
          isActive: true,
          assignedBy: req.authUser!.id,
        })
        .returning();

      await writeAuditLog(
        {
          businessId,
          branchId: input.branchId ?? null,
          userId: req.authUser!.id,
          userEmail: req.authUser!.email,
          module: 'users',
          entityType: 'user',
          entityId: targetUser.id,
          action: 'ASSIGN_ROLE',
          summary: `Invited / assigned ${targetUser.email} to business`,
          afterData: { email: targetUser.email, roleId: input.roleId, branchId: input.branchId },
          ipAddress: req.ip ?? null,
          userAgent: req.get('user-agent') ?? null,
        },
        tx,
      );

      return { user: targetUser, assignment };
    });

    res.status(201).json(result);
  } catch (error) {
    handleError(res, error, 'POST /users/invite');
  }
});

router.post('/businesses/:businessId/users/assign-role', async (req: AuthRequest, res) => {
  try {
    const businessId = parseUuid(req.params.businessId, res);
    if (!businessId) return;
    const authz = await authorizeBusinessPermission(req, res, businessId, 'foundation.roles.manage_settings');
    if (!authz.ok) return;

    const input = assignUserRoleSchema.parse(req.body);
    const [assignment] = await db.transaction(async (tx) => {
      const rows = await tx
        .insert(userBusinessRoles)
        .values({
          userId: input.userId,
          businessId,
          roleId: input.roleId,
          branchId: input.branchId ?? null,
          warehouseId: input.warehouseId ?? null,
          departmentId: input.departmentId ?? null,
          isPrimary: input.isPrimary,
          isActive: true,
          assignedBy: req.authUser!.id,
        })
        .returning();
      await writeAuditLog(
        {
          businessId,
          branchId: input.branchId ?? null,
          userId: req.authUser!.id,
          userEmail: req.authUser!.email,
          module: 'users',
          entityType: 'user_business_role',
          entityId: rows[0].id,
          action: 'ASSIGN_ROLE',
          summary: `Assigned role ${input.roleId} to user ${input.userId}`,
          afterData: rows[0] as unknown as Record<string, unknown>,
          ipAddress: req.ip ?? null,
          userAgent: req.get('user-agent') ?? null,
        },
        tx,
      );
      return rows;
    });

    res.status(201).json({ assignment });
  } catch (error) {
    handleError(res, error, 'POST /users/assign-role');
  }
});

router.delete('/businesses/:businessId/users/assignments/:assignmentId', async (req: AuthRequest, res) => {
  try {
    const businessId = parseUuid(req.params.businessId, res);
    const assignmentId = parseUuid(req.params.assignmentId, res);
    if (!businessId || !assignmentId) return;
    const authz = await authorizeBusinessPermission(req, res, businessId, 'foundation.roles.manage_settings');
    if (!authz.ok) return;

    await db.transaction(async (tx) => {
      const [removed] = await tx
        .update(userBusinessRoles)
        .set({ isActive: false })
        .where(and(eq(userBusinessRoles.id, assignmentId), eq(userBusinessRoles.businessId, businessId)))
        .returning();
      if (removed) {
        await writeAuditLog(
          {
            businessId,
            userId: req.authUser!.id,
            userEmail: req.authUser!.email,
            module: 'users',
            entityType: 'user_business_role',
            entityId: assignmentId,
            action: 'REVOKE_ROLE',
            summary: `Revoked role assignment ${assignmentId}`,
            beforeData: removed as unknown as Record<string, unknown>,
            ipAddress: req.ip ?? null,
            userAgent: req.get('user-agent') ?? null,
          },
          tx,
        );
      }
    });

    res.json({ revoked: true });
  } catch (error) {
    handleError(res, error, 'DELETE /users/assignments/:id');
  }
});

router.patch('/businesses/:businessId/users/:userId', async (req: AuthRequest, res) => {
  try {
    const businessId = parseUuid(req.params.businessId, res);
    const userId = parseUuid(req.params.userId, res);
    if (!businessId || !userId) return;
    const authz = await authorizeBusinessPermission(req, res, businessId, 'foundation.users.edit');
    if (!authz.ok) return;

    const input = updateUserStatusSchema.parse(req.body);
    const [existing] = await db.select().from(users).where(eq(users.id, userId)).limit(1);
    if (!existing) {
      res.status(404).json({ error: 'User not found.' });
      return;
    }
    if (existing.isSuperAdmin && !req.authUser!.isSuperAdmin) {
      res.status(403).json({ error: 'Cannot modify a Super Administrator account.' });
      return;
    }
    if (existing.id === req.authUser!.id && input.status && input.status !== 'ACTIVE') {
      res.status(409).json({ error: 'You cannot suspend or lock your own active account.' });
      return;
    }

    const [updated] = await db.transaction(async (tx) => {
      const rows = await tx
        .update(users)
        .set({ ...input, updatedAt: new Date() })
        .where(eq(users.id, userId))
        .returning();
      await writeAuditLog(
        {
          businessId,
          userId: req.authUser!.id,
          userEmail: req.authUser!.email,
          module: 'users',
          entityType: 'user',
          entityId: userId,
          action: 'UPDATE',
          summary: `Updated user account ${existing.email}`,
          beforeData: { status: existing.status, mfaEnforced: existing.mfaEnforced },
          afterData: { status: rows[0].status, mfaEnforced: rows[0].mfaEnforced },
          ipAddress: req.ip ?? null,
          userAgent: req.get('user-agent') ?? null,
        },
        tx,
      );
      return rows;
    });

    res.json({ user: updated });
  } catch (error) {
    handleError(res, error, 'PATCH /users/:userId');
  }
});

router.post('/businesses/:businessId/users/:userId/password', requireSuperAdmin, async (req: AuthRequest, res) => {
  try {
    const businessId = parseUuid(req.params.businessId, res);
    const userId = parseUuid(req.params.userId, res);
    if (!businessId || !userId) return;

    const body = z
      .object({
        password: z.string().min(8, 'Password must be at least 8 characters.').max(128),
      })
      .parse(req.body ?? {});

    const [target] = await db.select().from(users).where(eq(users.id, userId)).limit(1);
    if (!target) {
      res.status(404).json({ error: 'User not found.' });
      return;
    }

    const passwordHash = hashPassword(body.password);
    await db.transaction(async (tx) => {
      await tx
        .insert(userCredentials)
        .values({ userId: target.id, passwordHash, updatedAt: new Date() })
        .onConflictDoUpdate({
          target: userCredentials.userId,
          set: { passwordHash, updatedAt: new Date() },
        });
      if (target.status === 'INVITED') {
        await tx
          .update(users)
          .set({ status: 'ACTIVE', updatedAt: new Date() })
          .where(eq(users.id, target.id));
      }
      await writeAuditLog(
        {
          businessId,
          userId: req.authUser!.id,
          userEmail: req.authUser!.email,
          module: 'users',
          entityType: 'user_credentials',
          entityId: target.id,
          action: 'UPDATE',
          summary: `Updated sign-in password for ${target.email}`,
          ipAddress: req.ip ?? null,
          userAgent: req.get('user-agent') ?? null,
        },
        tx,
      );
    });

    res.json({ ok: true });
  } catch (error) {
    handleError(res, error, 'POST /users/:userId/password');
  }
});

// -----------------------------------------------------------------------------
// TANZANIA TAX CODES (VERSION-CONTROLLED)
// -----------------------------------------------------------------------------
router.get('/businesses/:businessId/tax-codes', async (req: AuthRequest, res) => {
  try {
    const businessId = parseUuid(req.params.businessId, res);
    if (!businessId) return;
    const authz = await authorizeBusinessPermission(req, res, businessId, 'foundation.tax.view');
    if (!authz.ok) return;

    const rows = await db
      .select()
      .from(taxCodes)
      .where(eq(taxCodes.businessId, businessId))
      .orderBy(desc(taxCodes.isDefault), taxCodes.code, desc(taxCodes.version));

    res.json({ taxCodes: rows });
  } catch (error) {
    handleError(res, error, 'GET /tax-codes');
  }
});

router.post('/businesses/:businessId/tax-codes', async (req: AuthRequest, res) => {
  try {
    const businessId = parseUuid(req.params.businessId, res);
    if (!businessId) return;
    const authz = await authorizeBusinessPermission(req, res, businessId, 'foundation.tax.create');
    if (!authz.ok) return;

    const input = createTaxCodeSchema.parse(req.body);
    const [created] = await db.transaction(async (tx) => {
      let resolvedCode = input.code;
      if (!resolvedCode) {
        const existing = await tx
          .select({ code: taxCodes.code })
          .from(taxCodes)
          .where(eq(taxCodes.businessId, businessId));
        resolvedCode = generateUpperSnakeCode(
          input.name,
          existing.map((r) => r.code),
          20,
        );
      }

      // Version bump if code already exists in this business
      const prev = await tx
        .select({ version: taxCodes.version })
        .from(taxCodes)
        .where(and(eq(taxCodes.businessId, businessId), eq(taxCodes.code, resolvedCode)))
        .orderBy(desc(taxCodes.version))
        .limit(1);
      const nextVersion = prev.length ? prev[0].version + 1 : 1;

      if (input.isDefault) {
        await tx.update(taxCodes).set({ isDefault: false }).where(eq(taxCodes.businessId, businessId));
      }

      const rows = await tx
        .insert(taxCodes)
        .values({
          businessId,
          code: resolvedCode,
          name: input.name,
          taxType: input.taxType,
          rate: input.rate.toFixed(4),
          isInclusive: input.isInclusive,
          effectiveFrom: input.effectiveFrom,
          effectiveTo: input.effectiveTo,
          version: nextVersion,
          isDefault: input.isDefault,
          isActive: true,
          description: input.description,
          createdBy: req.authUser!.id,
        })
        .returning();

      await writeAuditLog(
        {
          businessId,
          userId: req.authUser!.id,
          userEmail: req.authUser!.email,
          module: 'tax',
          entityType: 'tax_code',
          entityId: rows[0].id,
          action: 'CREATE',
          summary: `Created tax rule ${rows[0].code} v${rows[0].version} (${input.rate}%)`,
          afterData: rows[0] as unknown as Record<string, unknown>,
          ipAddress: req.ip ?? null,
          userAgent: req.get('user-agent') ?? null,
        },
        tx,
      );
      return rows;
    });

    res.status(201).json({ taxCode: created });
  } catch (error) {
    handleError(res, error, 'POST /tax-codes');
  }
});

// -----------------------------------------------------------------------------
// FISCAL YEARS & ACCOUNTING PERIODS
// -----------------------------------------------------------------------------
router.get('/businesses/:businessId/fiscal-years', async (req: AuthRequest, res) => {
  try {
    const businessId = parseUuid(req.params.businessId, res);
    if (!businessId) return;
    const authz = await authorizeBusinessPermission(req, res, businessId, 'foundation.fiscal.view');
    if (!authz.ok) return;

    const years = await db
      .select()
      .from(fiscalYears)
      .where(eq(fiscalYears.businessId, businessId))
      .orderBy(desc(fiscalYears.startDate));
    const periods = await db
      .select()
      .from(accountingPeriods)
      .where(eq(accountingPeriods.businessId, businessId))
      .orderBy(accountingPeriods.startDate);

    res.json({
      fiscalYears: years.map((y) => ({
        ...y,
        periods: periods.filter((p) => p.fiscalYearId === y.id),
      })),
    });
  } catch (error) {
    handleError(res, error, 'GET /fiscal-years');
  }
});

router.post('/businesses/:businessId/fiscal-years', async (req: AuthRequest, res) => {
  try {
    const businessId = parseUuid(req.params.businessId, res);
    if (!businessId) return;
    const authz = await authorizeBusinessPermission(req, res, businessId, 'foundation.fiscal.create');
    if (!authz.ok) return;

    const input = createFiscalYearSchema.parse(req.body);
    if (input.endDate <= input.startDate) {
      res.status(400).json({ error: 'End date must be after start date.' });
      return;
    }

    const created = await db.transaction(async (tx) => {
      if (input.isCurrent) {
        await tx.update(fiscalYears).set({ isCurrent: false }).where(eq(fiscalYears.businessId, businessId));
      }
      const [fy] = await tx
        .insert(fiscalYears)
        .values({
          businessId,
          name: input.name,
          startDate: input.startDate,
          endDate: input.endDate,
          isCurrent: input.isCurrent,
          status: 'OPEN',
          createdBy: req.authUser!.id,
        })
        .returning();

      const start = new Date(`${input.startDate}T00:00:00Z`);
      const monthNames = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
      const fmt = (d: Date) => d.toISOString().slice(0, 10);
      const periods = Array.from({ length: 12 }, (_, idx) => {
        const pStart = new Date(Date.UTC(start.getUTCFullYear(), start.getUTCMonth() + idx, 1));
        const pEnd = new Date(Date.UTC(start.getUTCFullYear(), start.getUTCMonth() + idx + 1, 0));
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

      await writeAuditLog(
        {
          businessId,
          userId: req.authUser!.id,
          userEmail: req.authUser!.email,
          module: 'fiscal',
          entityType: 'fiscal_year',
          entityId: fy.id,
          action: 'CREATE',
          summary: `Created fiscal year ${fy.name} with 12 accounting periods`,
          afterData: fy as unknown as Record<string, unknown>,
          ipAddress: req.ip ?? null,
          userAgent: req.get('user-agent') ?? null,
        },
        tx,
      );
      return fy;
    });

    res.status(201).json({ fiscalYear: created });
  } catch (error) {
    handleError(res, error, 'POST /fiscal-years');
  }
});

router.patch('/businesses/:businessId/periods/:periodId', async (req: AuthRequest, res) => {
  try {
    const businessId = parseUuid(req.params.businessId, res);
    const periodId = parseUuid(req.params.periodId, res);
    if (!businessId || !periodId) return;
    const authz = await authorizeBusinessPermission(req, res, businessId, 'foundation.fiscal.manage_settings');
    if (!authz.ok) return;

    const input = updatePeriodStatusSchema.parse(req.body);
    const [existing] = await db
      .select()
      .from(accountingPeriods)
      .where(and(eq(accountingPeriods.id, periodId), eq(accountingPeriods.businessId, businessId)))
      .limit(1);
    if (!existing) {
      res.status(404).json({ error: 'Accounting period not found.' });
      return;
    }
    if (existing.status === 'LOCKED' && input.status !== 'LOCKED' && !req.authUser!.isSuperAdmin) {
      res.status(403).json({ error: 'Locked accounting periods can only be reopened by a Super Administrator.' });
      return;
    }

    const [updated] = await db.transaction(async (tx) => {
      const rows = await tx
        .update(accountingPeriods)
        .set({
          status: input.status,
          closedAt: input.status === 'OPEN' ? null : new Date(),
          closedBy: input.status === 'OPEN' ? null : req.authUser!.id,
        })
        .where(and(eq(accountingPeriods.id, periodId), eq(accountingPeriods.businessId, businessId)))
        .returning();
      await writeAuditLog(
        {
          businessId,
          userId: req.authUser!.id,
          userEmail: req.authUser!.email,
          module: 'fiscal',
          entityType: 'accounting_period',
          entityId: periodId,
          action: 'PERIOD_CLOSE',
          summary: `Changed period ${existing.name} from ${existing.status} to ${input.status}`,
          beforeData: { status: existing.status },
          afterData: { status: input.status },
          ipAddress: req.ip ?? null,
          userAgent: req.get('user-agent') ?? null,
        },
        tx,
      );
      return rows;
    });

    res.json({ period: updated });
  } catch (error) {
    handleError(res, error, 'PATCH /periods/:periodId');
  }
});

// -----------------------------------------------------------------------------
// DOCUMENT NUMBERING SEQUENCES
// -----------------------------------------------------------------------------
router.get('/businesses/:businessId/sequences', async (req: AuthRequest, res) => {
  try {
    const businessId = parseUuid(req.params.businessId, res);
    if (!businessId) return;
    const authz = await authorizeBusinessPermission(req, res, businessId, 'foundation.sequences.view');
    if (!authz.ok) return;

    // Ensure newly added default master-data series exist for pre-existing businesses
    await db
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

    const rows = await db
      .select()
      .from(documentSequences)
      .where(eq(documentSequences.businessId, businessId))
      .orderBy(documentSequences.label);

    res.json({ sequences: rows });
  } catch (error) {
    handleError(res, error, 'GET /sequences');
  }
});

router.get('/businesses/:businessId/sequences/preview', async (req: AuthRequest, res) => {
  try {
    const businessId = parseUuid(req.params.businessId, res);
    if (!businessId) return;

    const eff = await getEffectivePermissions(req.authUser!, businessId);
    if (!req.authUser!.isSuperAdmin && eff.permissions.size === 0) {
      res.status(403).json({ error: 'Access denied for this business.' });
      return;
    }

    const docType = typeof req.query.type === 'string' ? req.query.type.trim().toUpperCase() : '';
    const def = DEFAULT_DOCUMENT_SEQUENCES.find((s) => s.documentType === docType);
    if (!def) {
      res.status(400).json({ error: 'Unknown sequence type.' });
      return;
    }

    const isTaken = async (candidate: string): Promise<boolean> => {
      if (docType === 'CUSTOMER' || docType === 'SUPPLIER' || docType === 'CONTACT_BOTH') {
        const hit = await db
          .select({ id: contacts.id })
          .from(contacts)
          .where(and(eq(contacts.businessId, businessId), eq(contacts.code, candidate)))
          .limit(1);
        return hit.length > 0;
      }
      if (docType === 'BRANCH') {
        const hit = await db
          .select({ id: branches.id })
          .from(branches)
          .where(and(eq(branches.businessId, businessId), eq(branches.code, candidate)))
          .limit(1);
        return hit.length > 0;
      }
      if (docType === 'WAREHOUSE') {
        const hit = await db
          .select({ id: warehouses.id })
          .from(warehouses)
          .where(and(eq(warehouses.businessId, businessId), eq(warehouses.code, candidate)))
          .limit(1);
        return hit.length > 0;
      }
      if (docType === 'DEPARTMENT') {
        const hit = await db
          .select({ id: departments.id })
          .from(departments)
          .where(and(eq(departments.businessId, businessId), eq(departments.code, candidate)))
          .limit(1);
        return hit.length > 0;
      }
      return false;
    };

    const preview = await peekDocumentNumber(
      businessId,
      def.documentType,
      def.prefix,
      def.label,
      {
        padding: def.padding ?? 6,
        includeYear: def.includeYear ?? true,
        resetFrequency: def.resetFrequency ?? 'YEARLY',
      },
      isTaken,
    );

    res.json({ code: preview.code, sequence: preview.sequence });
  } catch (error) {
    handleError(res, error, 'GET /sequences/preview');
  }
});

router.patch('/businesses/:businessId/sequences/:seqId', async (req: AuthRequest, res) => {
  try {
    const businessId = parseUuid(req.params.businessId, res);
    const seqId = parseUuid(req.params.seqId, res);
    if (!businessId || !seqId) return;
    const authz = await authorizeBusinessPermission(req, res, businessId, 'foundation.sequences.edit');
    if (!authz.ok) return;

    const input = updateSequenceSchema.parse(req.body);
    const [existing] = await db
      .select()
      .from(documentSequences)
      .where(and(eq(documentSequences.id, seqId), eq(documentSequences.businessId, businessId)))
      .limit(1);
    if (!existing) {
      res.status(404).json({ error: 'Document sequence not found.' });
      return;
    }

    const [updated] = await db.transaction(async (tx) => {
      const rows = await tx
        .update(documentSequences)
        .set({ ...input, updatedAt: new Date() })
        .where(and(eq(documentSequences.id, seqId), eq(documentSequences.businessId, businessId)))
        .returning();
      await writeAuditLog(
        {
          businessId,
          userId: req.authUser!.id,
          userEmail: req.authUser!.email,
          module: 'sequences',
          entityType: 'document_sequence',
          entityId: seqId,
          action: 'UPDATE',
          summary: `Updated numbering format for ${existing.label}`,
          beforeData: existing as unknown as Record<string, unknown>,
          afterData: rows[0] as unknown as Record<string, unknown>,
          ipAddress: req.ip ?? null,
          userAgent: req.get('user-agent') ?? null,
        },
        tx,
      );
      return rows;
    });

    res.json({ sequence: updated });
  } catch (error) {
    handleError(res, error, 'PATCH /sequences/:seqId');
  }
});

// -----------------------------------------------------------------------------
// IMMUTABLE AUDIT LOGS & LOGIN HISTORY
// -----------------------------------------------------------------------------
router.get('/businesses/:businessId/audit-logs', async (req: AuthRequest, res) => {
  try {
    const businessId = parseUuid(req.params.businessId, res);
    if (!businessId) return;
    const authz = await authorizeBusinessPermission(req, res, businessId, 'foundation.audit.view');
    if (!authz.ok) return;

    const q = typeof req.query.q === 'string' ? req.query.q.trim() : '';
    const moduleFilter = typeof req.query.module === 'string' ? req.query.module.trim() : '';
    const limit = Math.min(Math.max(Number(req.query.limit) || 50, 1), 200);
    const offset = Math.max(Number(req.query.offset) || 0, 0);

    const conditions = [eq(auditLogs.businessId, businessId)];
    if (moduleFilter && moduleFilter !== 'ALL') {
      conditions.push(eq(auditLogs.module, moduleFilter));
    }
    if (q) {
      conditions.push(
        or(ilike(auditLogs.summary, `%${q}%`), ilike(auditLogs.userEmail, `%${q}%`), ilike(auditLogs.action, `%${q}%`))!,
      );
    }

    const [rows, [totalRow]] = await Promise.all([
      db
        .select()
        .from(auditLogs)
        .where(and(...conditions))
        .orderBy(desc(auditLogs.createdAt))
        .limit(limit)
        .offset(offset),
      db.select({ count: sql<number>`count(*)::int` }).from(auditLogs).where(and(...conditions)),
    ]);

    res.json({ logs: rows, total: totalRow?.count ?? 0, limit, offset });
  } catch (error) {
    handleError(res, error, 'GET /audit-logs');
  }
});

router.get('/security/login-history', requireSuperAdmin, async (_req: AuthRequest, res) => {
  try {
    const rows = await db.select().from(loginHistory).orderBy(desc(loginHistory.createdAt)).limit(100);
    res.json({ events: rows });
  } catch (error) {
    handleError(res, error, 'GET /security/login-history');
  }
});

// -----------------------------------------------------------------------------
// GLOBAL SEARCH (WITHIN AUTHORIZED BUSINESS)
// -----------------------------------------------------------------------------
router.get('/businesses/:businessId/search', async (req: AuthRequest, res) => {
  try {
    const businessId = parseUuid(req.params.businessId, res);
    if (!businessId) return;
    const authz = await authorizeBusinessPermission(req, res, businessId, 'foundation.businesses.view');
    if (!authz.ok) return;

    const q = typeof req.query.q === 'string' ? req.query.q.trim() : '';
    if (q.length < 2) {
      res.json({ results: [] });
      return;
    }
    const pattern = `%${q}%`;

    const [branchMatches, whMatches, deptMatches, taxMatches] = await Promise.all([
      db
        .select({ id: branches.id, title: branches.name, subtitle: branches.code })
        .from(branches)
        .where(and(eq(branches.businessId, businessId), isNull(branches.deletedAt), or(ilike(branches.name, pattern), ilike(branches.code, pattern))))
        .limit(5),
      db
        .select({ id: warehouses.id, title: warehouses.name, subtitle: warehouses.code })
        .from(warehouses)
        .where(and(eq(warehouses.businessId, businessId), isNull(warehouses.deletedAt), or(ilike(warehouses.name, pattern), ilike(warehouses.code, pattern))))
        .limit(5),
      db
        .select({ id: departments.id, title: departments.name, subtitle: departments.code })
        .from(departments)
        .where(and(eq(departments.businessId, businessId), isNull(departments.deletedAt), or(ilike(departments.name, pattern), ilike(departments.code, pattern))))
        .limit(5),
      db
        .select({ id: taxCodes.id, title: taxCodes.name, subtitle: taxCodes.code })
        .from(taxCodes)
        .where(and(eq(taxCodes.businessId, businessId), or(ilike(taxCodes.name, pattern), ilike(taxCodes.code, pattern))))
        .limit(5),
    ]);

    res.json({
      results: [
        ...branchMatches.map((r) => ({ ...r, type: 'Branch', view: 'branches' })),
        ...whMatches.map((r) => ({ ...r, type: 'Warehouse', view: 'warehouses' })),
        ...deptMatches.map((r) => ({ ...r, type: 'Department', view: 'departments' })),
        ...taxMatches.map((r) => ({ ...r, type: 'Tax Code', view: 'tax' })),
      ],
    });
  } catch (error) {
    handleError(res, error, 'GET /search');
  }
});

export default router;
