import { Router, type Response } from 'express';
import Decimal from 'decimal.js';
import { z } from 'zod';
import { and, asc, desc, eq, sql } from 'drizzle-orm';
import { db } from '../../db/index.ts';
import {
  assetCategories,
  assetDepreciationSchedules,
  assetMaintenanceLogs,
  assetTransfers,
  branches,
  contacts,
  departments,
  documentFolders,
  documents,
  documentVersions,
  employees,
  fixedAssets,
  products,
  projectFinancials,
  projectMilestones,
  projects,
  taskChecklists,
  taskComments,
  tasks,
  warrantyClaims,
  warrantyRecords,
} from '../../db/schema.ts';
import { authorizeBusinessPermission, requireAuth, type AuthRequest } from '../../middleware/auth.ts';
import { sanitizeRichTextServer } from '../../lib/rich-text.ts';
import { writeAuditLog } from '../audit.ts';
import { AccountingError } from '../services/accounting-engine.ts';
import {
  acquireFixedAsset,
  disposeFixedAsset,
  ensurePhase7Defaults,
  Phase7Error,
  recalculateProjectTotalsTx,
  runMonthlyDepreciation,
  transferFixedAsset,
} from '../services/phase7-engine.ts';
import { nextDocumentNumber } from '../services/sequence.ts';
import { generateUpperSnakeCode } from '../../lib/sku-barcode.ts';

const router = Router();
router.use(requireAuth);

const optRichText = z
  .string()
  .max(40000)
  .optional()
  .nullable()
  .transform((v) => {
    if (!v) return null;
    const cleaned = sanitizeRichTextServer(v);
    return cleaned === '' ? null : cleaned;
  });

const dateSchema = z.string().regex(/^\d{4}-\d{2}-\d{2}$/, 'Use YYYY-MM-DD date format.');
const numLike = z.union([z.string(), z.number()]);

function paramStr(req: AuthRequest, key: string): string {
  const val = req.params[key];
  return Array.isArray(val) ? val[0] : val ?? '';
}

function queryStr(req: AuthRequest, key: string, fallback = ''): string {
  const val = req.query[key];
  return typeof val === 'string' ? val.trim() : fallback;
}

function handleError(res: Response, err: unknown) {
  if (err instanceof Phase7Error || err instanceof AccountingError) {
    res.status(err.status).json({ error: err.message });
    return;
  }
  if (err instanceof z.ZodError) {
    res.status(400).json({ error: err.issues[0]?.message ?? 'Invalid input.' });
    return;
  }
  const pgCode =
    (err as { code?: string; cause?: { code?: string } })?.code ??
    (err as { cause?: { code?: string } })?.cause?.code;
  if (pgCode === '23505') {
    res.status(409).json({ error: 'A record with this code, period or document number already exists.' });
    return;
  }
  if (pgCode === '22P02') {
    res.status(400).json({ error: 'Invalid identifier format.' });
    return;
  }
  console.error('[Phase 7 API]', err);
  res.status(500).json({ error: 'An unexpected error occurred while processing the request.' });
}

// =============================================================================
// 1. PHASE 7 SUMMARY KPIs
// =============================================================================
router.get('/businesses/:businessId/ops/summary', async (req: AuthRequest, res: Response) => {
  try {
    const businessId = paramStr(req, 'businessId');
    const authz = await authorizeBusinessPermission(req, res, businessId, 'projects.projects_assets.view');
    if (!authz.ok) return;

    await ensurePhase7Defaults(businessId);
    const resSql = await db.execute(sql`
      SELECT
        (SELECT COUNT(*)::int FROM fixed_assets WHERE business_id = ${businessId} AND status = 'ACTIVE') AS active_assets,
        (SELECT COALESCE(SUM(net_book_value), 0)::text FROM fixed_assets WHERE business_id = ${businessId} AND status IN ('ACTIVE','UNDER_MAINTENANCE')) AS total_nbv,
        (SELECT COUNT(*)::int FROM asset_maintenance_logs WHERE business_id = ${businessId} AND status IN ('SCHEDULED','IN_PROGRESS')) AS open_maintenance,
        (SELECT COUNT(*)::int FROM projects WHERE business_id = ${businessId} AND status IN ('PLANNING','ACTIVE')) AS active_projects,
        (SELECT COUNT(*)::int FROM tasks WHERE business_id = ${businessId} AND status NOT IN ('DONE')) AS open_tasks,
        (SELECT COUNT(*)::int FROM warranty_claims WHERE business_id = ${businessId} AND status IN ('OPEN','IN_PROGRESS')) AS open_warranty_claims,
        (SELECT COUNT(*)::int FROM documents WHERE business_id = ${businessId} AND status = 'ACTIVE') AS active_documents
    `);
    const r = (resSql.rows[0] ?? {}) as Record<string, unknown>;
    res.json({
      activeAssets: Number(r['active_assets'] ?? 0),
      totalNbv: String(r['total_nbv'] ?? '0.0000'),
      openMaintenance: Number(r['open_maintenance'] ?? 0),
      activeProjects: Number(r['active_projects'] ?? 0),
      openTasks: Number(r['open_tasks'] ?? 0),
      openWarrantyClaims: Number(r['open_warranty_claims'] ?? 0),
      activeDocuments: Number(r['active_documents'] ?? 0),
    });
  } catch (err) {
    handleError(res, err);
  }
});

// =============================================================================
// 2. FIXED ASSETS, DEPRECIATION, TRANSFERS & MAINTENANCE
// =============================================================================
router.get('/businesses/:businessId/assets/categories', async (req: AuthRequest, res: Response) => {
  try {
    const businessId = paramStr(req, 'businessId');
    const authz = await authorizeBusinessPermission(req, res, businessId, 'projects.projects_assets.view');
    if (!authz.ok) return;

    await ensurePhase7Defaults(businessId);
    const categories = await db
      .select()
      .from(assetCategories)
      .where(and(eq(assetCategories.businessId, businessId), eq(assetCategories.isActive, true)))
      .orderBy(asc(assetCategories.code));
    res.json({ categories });
  } catch (err) {
    handleError(res, err);
  }
});

router.post('/businesses/:businessId/assets/categories', async (req: AuthRequest, res: Response) => {
  try {
    const businessId = paramStr(req, 'businessId');
    const authz = await authorizeBusinessPermission(req, res, businessId, 'projects.projects_assets.create');
    if (!authz.ok) return;

    const body = z
      .object({
        code: z
          .string()
          .trim()
          .max(30)
          .optional()
          .default('')
          .transform((v) => v.toUpperCase())
          .refine((v) => !v || (v.length >= 2 && /^[A-Z0-9_-]+$/.test(v)), {
            message: 'Category code must be 2–30 letters, numbers, _ or -.',
          }),
        name: z.string().trim().min(2).max(120),
        depreciationMethod: z.enum(['STRAIGHT_LINE', 'DECLINING_BALANCE']).default('STRAIGHT_LINE'),
        usefulLifeMonths: z.number().int().min(1).max(600).default(60),
        annualRatePercent: numLike.default('20'),
        salvagePercent: numLike.default('0'),
      })
      .parse(req.body);

    await ensurePhase7Defaults(businessId);
    let resolvedCode = body.code;
    if (!resolvedCode) {
      const existing = await db
        .select({ code: assetCategories.code })
        .from(assetCategories)
        .where(eq(assetCategories.businessId, businessId));
      resolvedCode = generateUpperSnakeCode(
        body.name,
        existing.map((r) => r.code),
        30,
      );
    }

    const [created] = await db
      .insert(assetCategories)
      .values({
        businessId,
        code: resolvedCode,
        name: body.name,
        depreciationMethod: body.depreciationMethod,
        usefulLifeMonths: body.usefulLifeMonths,
        annualRatePercent: new Decimal(body.annualRatePercent).toFixed(4),
        salvagePercent: new Decimal(body.salvagePercent).toFixed(4),
      })
      .returning();

    res.status(201).json({ category: created });
  } catch (err) {
    handleError(res, err);
  }
});

router.get('/businesses/:businessId/assets', async (req: AuthRequest, res: Response) => {
  try {
    const businessId = paramStr(req, 'businessId');
    const authz = await authorizeBusinessPermission(req, res, businessId, 'projects.projects_assets.view');
    if (!authz.ok) return;

    await ensurePhase7Defaults(businessId);
    const status = queryStr(req, 'status');
    const conditions = [eq(fixedAssets.businessId, businessId)];
    if (status) conditions.push(eq(fixedAssets.status, status));

    const rows = await db
      .select({
        id: fixedAssets.id,
        assetCode: fixedAssets.assetCode,
        name: fixedAssets.name,
        description: fixedAssets.description,
        serialNumber: fixedAssets.serialNumber,
        location: fixedAssets.location,
        purchaseDate: fixedAssets.purchaseDate,
        inServiceDate: fixedAssets.inServiceDate,
        purchaseCost: fixedAssets.purchaseCost,
        salvageValue: fixedAssets.salvageValue,
        accumulatedDepreciation: fixedAssets.accumulatedDepreciation,
        netBookValue: fixedAssets.netBookValue,
        usefulLifeMonths: fixedAssets.usefulLifeMonths,
        depreciationMethod: fixedAssets.depreciationMethod,
        warrantyExpiryDate: fixedAssets.warrantyExpiryDate,
        lastVerifiedDate: fixedAssets.lastVerifiedDate,
        status: fixedAssets.status,
        disposalDate: fixedAssets.disposalDate,
        disposalProceeds: fixedAssets.disposalProceeds,
        categoryId: fixedAssets.categoryId,
        categoryName: assetCategories.name,
        branchName: branches.name,
        departmentName: departments.name,
        custodianName: employees.fullName,
      })
      .from(fixedAssets)
      .innerJoin(assetCategories, eq(assetCategories.id, fixedAssets.categoryId))
      .leftJoin(branches, eq(branches.id, fixedAssets.branchId))
      .leftJoin(departments, eq(departments.id, fixedAssets.departmentId))
      .leftJoin(employees, eq(employees.id, fixedAssets.custodianEmployeeId))
      .where(and(...conditions))
      .orderBy(desc(fixedAssets.createdAt));

    res.json({ assets: rows });
  } catch (err) {
    handleError(res, err);
  }
});

router.post('/businesses/:businessId/assets', async (req: AuthRequest, res: Response) => {
  try {
    const businessId = paramStr(req, 'businessId');
    const authz = await authorizeBusinessPermission(req, res, businessId, 'projects.projects_assets.create');
    if (!authz.ok) return;

    const body = z
      .object({
        categoryId: z.string().uuid(),
        branchId: z.string().uuid().optional().nullable(),
        departmentId: z.string().uuid().optional().nullable(),
        custodianEmployeeId: z.string().uuid().optional().nullable(),
        supplierContactId: z.string().uuid().optional().nullable(),
        name: z.string().trim().min(2).max(160),
        description: optRichText,
        serialNumber: z.string().trim().max(100).optional().nullable(),
        location: z.string().trim().max(160).optional().nullable(),
        purchaseDate: dateSchema,
        inServiceDate: dateSchema,
        purchaseCost: numLike,
        salvageValue: numLike.optional(),
        warrantyExpiryDate: dateSchema.optional().nullable(),
        creditGlAccountId: z.string().uuid().optional().nullable(),
      })
      .parse(req.body);

    const asset = await acquireFixedAsset({
      businessId,
      ...body,
      actorUserId: req.authUser!.id,
      actorEmail: req.authUser!.email,
    });
    res.status(201).json({ asset });
  } catch (err) {
    handleError(res, err);
  }
});

router.post('/businesses/:businessId/assets/depreciation-run', async (req: AuthRequest, res: Response) => {
  try {
    const businessId = paramStr(req, 'businessId');
    const authz = await authorizeBusinessPermission(req, res, businessId, 'projects.projects_assets.approve');
    if (!authz.ok) return;

    const body = z
      .object({
        periodYear: z.number().int().min(2020).max(2100),
        periodMonth: z.number().int().min(1).max(12),
        depreciationDate: dateSchema,
      })
      .parse(req.body);

    const result = await runMonthlyDepreciation({
      businessId,
      ...body,
      actorUserId: req.authUser!.id,
      actorEmail: req.authUser!.email,
    });
    res.json(result);
  } catch (err) {
    handleError(res, err);
  }
});

router.get('/businesses/:businessId/assets/:id/detail', async (req: AuthRequest, res: Response) => {
  try {
    const businessId = paramStr(req, 'businessId');
    const authz = await authorizeBusinessPermission(req, res, businessId, 'projects.projects_assets.view');
    if (!authz.ok) return;

    const id = paramStr(req, 'id');
    const [asset] = await db
      .select()
      .from(fixedAssets)
      .where(and(eq(fixedAssets.id, id), eq(fixedAssets.businessId, businessId)))
      .limit(1);
    if (!asset) throw new Phase7Error('Fixed asset not found.', 404);

    const [depreciation, transfers, maintenance] = await Promise.all([
      db
        .select()
        .from(assetDepreciationSchedules)
        .where(eq(assetDepreciationSchedules.assetId, id))
        .orderBy(desc(assetDepreciationSchedules.periodYear), desc(assetDepreciationSchedules.periodMonth)),
      db.select().from(assetTransfers).where(eq(assetTransfers.assetId, id)).orderBy(desc(assetTransfers.transferDate)),
      db
        .select()
        .from(assetMaintenanceLogs)
        .where(eq(assetMaintenanceLogs.assetId, id))
        .orderBy(desc(assetMaintenanceLogs.scheduledDate)),
    ]);

    res.json({ asset, depreciation, transfers, maintenance });
  } catch (err) {
    handleError(res, err);
  }
});

router.post('/businesses/:businessId/assets/:id/verify', async (req: AuthRequest, res: Response) => {
  try {
    const businessId = paramStr(req, 'businessId');
    const authz = await authorizeBusinessPermission(req, res, businessId, 'projects.projects_assets.edit');
    if (!authz.ok) return;

    const id = paramStr(req, 'id');
    const today = new Date().toISOString().slice(0, 10);
    const [updated] = await db
      .update(fixedAssets)
      .set({ lastVerifiedDate: today, updatedAt: new Date() })
      .where(and(eq(fixedAssets.id, id), eq(fixedAssets.businessId, businessId)))
      .returning();
    if (!updated) throw new Phase7Error('Fixed asset not found.', 404);

    await writeAuditLog({
      businessId,
      userId: req.authUser!.id,
      userEmail: req.authUser!.email,
      module: 'projects',
      entityType: 'fixed_asset',
      entityId: id,
      action: 'EDIT',
      summary: `Physically verified fixed asset ${updated.assetCode} on ${today}`,
    });
    res.json({ asset: updated });
  } catch (err) {
    handleError(res, err);
  }
});

router.post('/businesses/:businessId/assets/:id/transfer', async (req: AuthRequest, res: Response) => {
  try {
    const businessId = paramStr(req, 'businessId');
    const authz = await authorizeBusinessPermission(req, res, businessId, 'projects.projects_assets.edit');
    if (!authz.ok) return;

    const body = z
      .object({
        transferDate: dateSchema,
        toBranchId: z.string().uuid().optional().nullable(),
        toDepartmentId: z.string().uuid().optional().nullable(),
        toCustodianId: z.string().uuid().optional().nullable(),
        toLocation: z.string().trim().max(160).optional().nullable(),
        reason: optRichText,
      })
      .parse(req.body);

    const result = await transferFixedAsset({
      businessId,
      assetId: paramStr(req, 'id'),
      ...body,
      actorUserId: req.authUser!.id,
      actorEmail: req.authUser!.email,
    });
    res.status(201).json(result);
  } catch (err) {
    handleError(res, err);
  }
});

router.post('/businesses/:businessId/assets/:id/dispose', async (req: AuthRequest, res: Response) => {
  try {
    const businessId = paramStr(req, 'businessId');
    const authz = await authorizeBusinessPermission(req, res, businessId, 'projects.projects_assets.approve');
    if (!authz.ok) return;

    const body = z
      .object({
        disposalDate: dateSchema,
        proceeds: numLike.default('0'),
        depositGlAccountId: z.string().uuid().optional().nullable(),
        status: z.enum(['DISPOSED', 'WRITTEN_OFF']).default('DISPOSED'),
        notes: optRichText,
      })
      .parse(req.body);

    const result = await disposeFixedAsset({
      businessId,
      assetId: paramStr(req, 'id'),
      ...body,
      actorUserId: req.authUser!.id,
      actorEmail: req.authUser!.email,
    });
    res.json(result);
  } catch (err) {
    handleError(res, err);
  }
});

router.get('/businesses/:businessId/assets/maintenance', async (req: AuthRequest, res: Response) => {
  try {
    const businessId = paramStr(req, 'businessId');
    const authz = await authorizeBusinessPermission(req, res, businessId, 'projects.projects_assets.view');
    if (!authz.ok) return;

    const logs = await db
      .select({
        id: assetMaintenanceLogs.id,
        assetId: assetMaintenanceLogs.assetId,
        assetCode: fixedAssets.assetCode,
        assetName: fixedAssets.name,
        maintenanceType: assetMaintenanceLogs.maintenanceType,
        scheduledDate: assetMaintenanceLogs.scheduledDate,
        completedDate: assetMaintenanceLogs.completedDate,
        vendorName: assetMaintenanceLogs.vendorName,
        cost: assetMaintenanceLogs.cost,
        status: assetMaintenanceLogs.status,
        notes: assetMaintenanceLogs.notes,
        nextDueDate: assetMaintenanceLogs.nextDueDate,
      })
      .from(assetMaintenanceLogs)
      .innerJoin(fixedAssets, eq(fixedAssets.id, assetMaintenanceLogs.assetId))
      .where(eq(assetMaintenanceLogs.businessId, businessId))
      .orderBy(desc(assetMaintenanceLogs.scheduledDate));
    res.json({ logs });
  } catch (err) {
    handleError(res, err);
  }
});

router.post('/businesses/:businessId/assets/:id/maintenance', async (req: AuthRequest, res: Response) => {
  try {
    const businessId = paramStr(req, 'businessId');
    const authz = await authorizeBusinessPermission(req, res, businessId, 'projects.projects_assets.create');
    if (!authz.ok) return;

    const assetId = paramStr(req, 'id');
    const [asset] = await db
      .select({ id: fixedAssets.id, assetCode: fixedAssets.assetCode })
      .from(fixedAssets)
      .where(and(eq(fixedAssets.id, assetId), eq(fixedAssets.businessId, businessId)))
      .limit(1);
    if (!asset) throw new Phase7Error('Fixed asset not found.', 404);

    const body = z
      .object({
        maintenanceType: z.enum(['PREVENTIVE', 'CORRECTIVE', 'INSPECTION', 'WARRANTY_CLAIM']).default('PREVENTIVE'),
        scheduledDate: dateSchema,
        completedDate: dateSchema.optional().nullable(),
        vendorName: z.string().trim().max(160).optional().nullable(),
        cost: numLike.default('0'),
        status: z.enum(['SCHEDULED', 'IN_PROGRESS', 'COMPLETED', 'CANCELLED']).default('SCHEDULED'),
        notes: optRichText,
        nextDueDate: dateSchema.optional().nullable(),
      })
      .parse(req.body);

    const [created] = await db
      .insert(assetMaintenanceLogs)
      .values({
        businessId,
        assetId,
        maintenanceType: body.maintenanceType,
        scheduledDate: body.scheduledDate,
        completedDate: body.completedDate ?? null,
        vendorName: body.vendorName ?? null,
        cost: new Decimal(body.cost || 0).toFixed(4),
        status: body.status,
        notes: body.notes ?? null,
        nextDueDate: body.nextDueDate ?? null,
        createdBy: req.authUser!.id,
      })
      .returning();

    res.status(201).json({ maintenance: created });
  } catch (err) {
    handleError(res, err);
  }
});

// =============================================================================
// 3. PROJECTS, MILESTONES & PROFITABILITY
// =============================================================================
router.get('/businesses/:businessId/projects', async (req: AuthRequest, res: Response) => {
  try {
    const businessId = paramStr(req, 'businessId');
    const authz = await authorizeBusinessPermission(req, res, businessId, 'projects.projects_assets.view');
    if (!authz.ok) return;

    const rows = await db
      .select({
        id: projects.id,
        projectCode: projects.projectCode,
        name: projects.name,
        clientName: contacts.name,
        managerName: employees.fullName,
        startDate: projects.startDate,
        endDate: projects.endDate,
        budgetAmount: projects.budgetAmount,
        actualCost: projects.actualCost,
        recognizedRevenue: projects.recognizedRevenue,
        status: projects.status,
        description: projects.description,
      })
      .from(projects)
      .leftJoin(contacts, eq(contacts.id, projects.clientContactId))
      .leftJoin(employees, eq(employees.id, projects.managerEmployeeId))
      .where(eq(projects.businessId, businessId))
      .orderBy(desc(projects.createdAt));

    const enriched = rows.map((r) => ({
      ...r,
      profit: new Decimal(r.recognizedRevenue).minus(r.actualCost).toFixed(4),
      budgetVariance: new Decimal(r.budgetAmount).minus(r.actualCost).toFixed(4),
    }));
    res.json({ projects: enriched });
  } catch (err) {
    handleError(res, err);
  }
});

router.post('/businesses/:businessId/projects', async (req: AuthRequest, res: Response) => {
  try {
    const businessId = paramStr(req, 'businessId');
    const authz = await authorizeBusinessPermission(req, res, businessId, 'projects.projects_assets.create');
    if (!authz.ok) return;

    const body = z
      .object({
        name: z.string().trim().min(2).max(160),
        clientContactId: z.string().uuid().optional().nullable(),
        branchId: z.string().uuid().optional().nullable(),
        departmentId: z.string().uuid().optional().nullable(),
        managerEmployeeId: z.string().uuid().optional().nullable(),
        startDate: dateSchema,
        endDate: dateSchema.optional().nullable(),
        budgetAmount: numLike.default('0'),
        status: z.enum(['PLANNING', 'ACTIVE', 'ON_HOLD', 'COMPLETED', 'CANCELLED']).default('ACTIVE'),
        description: optRichText,
      })
      .parse(req.body);

    const project = await db.transaction(async (tx) => {
      const projectCode = await nextDocumentNumber(tx, businessId, 'PROJECT', 'PRJ-', 'Project', {
        padding: 4,
        includeYear: true,
        resetFrequency: 'YEARLY',
      });
      const [created] = await tx
        .insert(projects)
        .values({
          businessId,
          projectCode,
          name: body.name,
          clientContactId: body.clientContactId ?? null,
          branchId: body.branchId ?? null,
          departmentId: body.departmentId ?? null,
          managerEmployeeId: body.managerEmployeeId ?? null,
          startDate: body.startDate,
          endDate: body.endDate ?? null,
          budgetAmount: new Decimal(body.budgetAmount || 0).toFixed(4),
          status: body.status,
          description: body.description ?? null,
          createdBy: req.authUser!.id,
        })
        .returning();

      await writeAuditLog(
        {
          businessId,
          userId: req.authUser!.id,
          userEmail: req.authUser!.email,
          module: 'projects',
          entityType: 'project',
          entityId: created.id,
          action: 'CREATE',
          summary: `Created project ${projectCode} — ${body.name}`,
        },
        tx,
      );
      return created;
    });

    res.status(201).json({ project });
  } catch (err) {
    handleError(res, err);
  }
});

router.get('/businesses/:businessId/projects/:id/detail', async (req: AuthRequest, res: Response) => {
  try {
    const businessId = paramStr(req, 'businessId');
    const authz = await authorizeBusinessPermission(req, res, businessId, 'projects.projects_assets.view');
    if (!authz.ok) return;

    const id = paramStr(req, 'id');
    const [project] = await db
      .select()
      .from(projects)
      .where(and(eq(projects.id, id), eq(projects.businessId, businessId)))
      .limit(1);
    if (!project) throw new Phase7Error('Project not found.', 404);

    const [milestones, financials, projectTasks] = await Promise.all([
      db.select().from(projectMilestones).where(eq(projectMilestones.projectId, id)).orderBy(asc(projectMilestones.dueDate)),
      db.select().from(projectFinancials).where(eq(projectFinancials.projectId, id)).orderBy(desc(projectFinancials.entryDate)),
      db
        .select({
          id: tasks.id,
          taskNumber: tasks.taskNumber,
          title: tasks.title,
          priority: tasks.priority,
          status: tasks.status,
          dueDate: tasks.dueDate,
          assigneeName: employees.fullName,
        })
        .from(tasks)
        .leftJoin(employees, eq(employees.id, tasks.assigneeEmployeeId))
        .where(eq(tasks.projectId, id))
        .orderBy(desc(tasks.createdAt)),
    ]);

    res.json({
      project: {
        ...project,
        profit: new Decimal(project.recognizedRevenue).minus(project.actualCost).toFixed(4),
        budgetVariance: new Decimal(project.budgetAmount).minus(project.actualCost).toFixed(4),
      },
      milestones,
      financials,
      tasks: projectTasks,
    });
  } catch (err) {
    handleError(res, err);
  }
});

router.post('/businesses/:businessId/projects/:id/milestones', async (req: AuthRequest, res: Response) => {
  try {
    const businessId = paramStr(req, 'businessId');
    const authz = await authorizeBusinessPermission(req, res, businessId, 'projects.projects_assets.create');
    if (!authz.ok) return;

    const projectId = paramStr(req, 'id');
    const body = z
      .object({
        title: z.string().trim().min(2).max(160),
        dueDate: dateSchema,
        targetAmount: numLike.default('0'),
        description: optRichText,
      })
      .parse(req.body);

    const [created] = await db
      .insert(projectMilestones)
      .values({
        businessId,
        projectId,
        title: body.title,
        dueDate: body.dueDate,
        targetAmount: new Decimal(body.targetAmount || 0).toFixed(4),
        description: body.description ?? null,
      })
      .returning();
    res.status(201).json({ milestone: created });
  } catch (err) {
    handleError(res, err);
  }
});

router.post('/businesses/:businessId/projects/milestones/:milestoneId/complete', async (req: AuthRequest, res: Response) => {
  try {
    const businessId = paramStr(req, 'businessId');
    const authz = await authorizeBusinessPermission(req, res, businessId, 'projects.projects_assets.edit');
    if (!authz.ok) return;

    const milestoneId = paramStr(req, 'milestoneId');
    const [updated] = await db
      .update(projectMilestones)
      .set({ status: 'COMPLETED', completedAt: new Date() })
      .where(and(eq(projectMilestones.id, milestoneId), eq(projectMilestones.businessId, businessId)))
      .returning();
    if (!updated) throw new Phase7Error('Milestone not found.', 404);
    res.json({ milestone: updated });
  } catch (err) {
    handleError(res, err);
  }
});

router.post('/businesses/:businessId/projects/:id/financials', async (req: AuthRequest, res: Response) => {
  try {
    const businessId = paramStr(req, 'businessId');
    const authz = await authorizeBusinessPermission(req, res, businessId, 'projects.projects_assets.create');
    if (!authz.ok) return;

    const projectId = paramStr(req, 'id');
    const body = z
      .object({
        entryType: z.enum(['EXPENSE', 'REVENUE']),
        entryDate: dateSchema,
        description: z.string().trim().min(2).max(200),
        amount: numLike,
        reference: z.string().trim().max(120).optional().nullable(),
      })
      .parse(req.body);

    const amt = new Decimal(body.amount || 0);
    if (amt.lte(0)) throw new Phase7Error('Amount must be greater than zero.', 400);

    const created = await db.transaction(async (tx) => {
      const [proj] = await tx
        .select({ id: projects.id })
        .from(projects)
        .where(and(eq(projects.id, projectId), eq(projects.businessId, businessId)))
        .limit(1);
      if (!proj) throw new Phase7Error('Project not found.', 404);

      const [row] = await tx
        .insert(projectFinancials)
        .values({
          businessId,
          projectId,
          entryType: body.entryType,
          entryDate: body.entryDate,
          description: body.description,
          amount: amt.toFixed(4),
          reference: body.reference ?? null,
          recordedBy: req.authUser!.id,
        })
        .returning();

      await recalculateProjectTotalsTx(tx, businessId, projectId);
      return row;
    });
    res.status(201).json({ entry: created });
  } catch (err) {
    handleError(res, err);
  }
});

// =============================================================================
// 4. TASKS, CHECKLISTS & COMMENTS
// =============================================================================
router.get('/businesses/:businessId/tasks', async (req: AuthRequest, res: Response) => {
  try {
    const businessId = paramStr(req, 'businessId');
    const authz = await authorizeBusinessPermission(req, res, businessId, 'projects.projects_assets.view');
    if (!authz.ok) return;

    const status = queryStr(req, 'status');
    const projectId = queryStr(req, 'projectId');
    const conditions = [eq(tasks.businessId, businessId)];
    if (status) conditions.push(eq(tasks.status, status));
    if (projectId) conditions.push(eq(tasks.projectId, projectId));

    const rows = await db
      .select({
        id: tasks.id,
        taskNumber: tasks.taskNumber,
        projectId: tasks.projectId,
        projectName: projects.name,
        assigneeEmployeeId: tasks.assigneeEmployeeId,
        assigneeName: employees.fullName,
        dependsOnTaskId: tasks.dependsOnTaskId,
        title: tasks.title,
        description: tasks.description,
        priority: tasks.priority,
        status: tasks.status,
        dueDate: tasks.dueDate,
        estimatedHours: tasks.estimatedHours,
        actualHours: tasks.actualHours,
        createdAt: tasks.createdAt,
      })
      .from(tasks)
      .leftJoin(projects, eq(projects.id, tasks.projectId))
      .leftJoin(employees, eq(employees.id, tasks.assigneeEmployeeId))
      .where(and(...conditions))
      .orderBy(desc(tasks.createdAt));

    res.json({ tasks: rows });
  } catch (err) {
    handleError(res, err);
  }
});

router.post('/businesses/:businessId/tasks', async (req: AuthRequest, res: Response) => {
  try {
    const businessId = paramStr(req, 'businessId');
    const authz = await authorizeBusinessPermission(req, res, businessId, 'projects.projects_assets.create');
    if (!authz.ok) return;

    const body = z
      .object({
        projectId: z.string().uuid().optional().nullable(),
        assigneeEmployeeId: z.string().uuid().optional().nullable(),
        dependsOnTaskId: z.string().uuid().optional().nullable(),
        title: z.string().trim().min(2).max(200),
        description: optRichText,
        priority: z.enum(['LOW', 'MEDIUM', 'HIGH', 'URGENT']).default('MEDIUM'),
        status: z.enum(['TODO', 'IN_PROGRESS', 'REVIEW', 'DONE', 'BLOCKED']).default('TODO'),
        dueDate: dateSchema.optional().nullable(),
        estimatedHours: numLike.default('0'),
      })
      .parse(req.body);

    const created = await db.transaction(async (tx) => {
      const taskNumber = await nextDocumentNumber(tx, businessId, 'TASK', 'TSK-', 'Task', {
        padding: 4,
        includeYear: true,
        resetFrequency: 'YEARLY',
      });
      const [row] = await tx
        .insert(tasks)
        .values({
          businessId,
          taskNumber,
          projectId: body.projectId ?? null,
          assigneeEmployeeId: body.assigneeEmployeeId ?? null,
          dependsOnTaskId: body.dependsOnTaskId ?? null,
          title: body.title,
          description: body.description ?? null,
          priority: body.priority,
          status: body.status,
          dueDate: body.dueDate ?? null,
          estimatedHours: new Decimal(body.estimatedHours || 0).toFixed(2),
          createdBy: req.authUser!.id,
        })
        .returning();
      return row;
    });
    res.status(201).json({ task: created });
  } catch (err) {
    handleError(res, err);
  }
});

router.get('/businesses/:businessId/tasks/:id/detail', async (req: AuthRequest, res: Response) => {
  try {
    const businessId = paramStr(req, 'businessId');
    const authz = await authorizeBusinessPermission(req, res, businessId, 'projects.projects_assets.view');
    if (!authz.ok) return;

    const id = paramStr(req, 'id');
    const [task] = await db
      .select()
      .from(tasks)
      .where(and(eq(tasks.id, id), eq(tasks.businessId, businessId)))
      .limit(1);
    if (!task) throw new Phase7Error('Task not found.', 404);

    const [checklists, comments] = await Promise.all([
      db.select().from(taskChecklists).where(eq(taskChecklists.taskId, id)).orderBy(asc(taskChecklists.createdAt)),
      db.select().from(taskComments).where(eq(taskComments.taskId, id)).orderBy(asc(taskComments.createdAt)),
    ]);
    res.json({ task, checklists, comments });
  } catch (err) {
    handleError(res, err);
  }
});

router.patch('/businesses/:businessId/tasks/:id/status', async (req: AuthRequest, res: Response) => {
  try {
    const businessId = paramStr(req, 'businessId');
    const authz = await authorizeBusinessPermission(req, res, businessId, 'projects.projects_assets.edit');
    if (!authz.ok) return;

    const id = paramStr(req, 'id');
    const body = z
      .object({
        status: z.enum(['TODO', 'IN_PROGRESS', 'REVIEW', 'DONE', 'BLOCKED']),
        actualHours: numLike.optional(),
      })
      .parse(req.body);

    const [updated] = await db
      .update(tasks)
      .set({
        status: body.status,
        ...(body.actualHours !== undefined ? { actualHours: new Decimal(body.actualHours).toFixed(2) } : {}),
        updatedAt: new Date(),
      })
      .where(and(eq(tasks.id, id), eq(tasks.businessId, businessId)))
      .returning();
    if (!updated) throw new Phase7Error('Task not found.', 404);
    res.json({ task: updated });
  } catch (err) {
    handleError(res, err);
  }
});

router.post('/businesses/:businessId/tasks/:id/checklists', async (req: AuthRequest, res: Response) => {
  try {
    const businessId = paramStr(req, 'businessId');
    const authz = await authorizeBusinessPermission(req, res, businessId, 'projects.projects_assets.edit');
    if (!authz.ok) return;

    const taskId = paramStr(req, 'id');
    const body = z.object({ title: z.string().trim().min(1).max(200) }).parse(req.body);
    const [item] = await db
      .insert(taskChecklists)
      .values({ businessId, taskId, title: body.title })
      .returning();
    res.status(201).json({ item });
  } catch (err) {
    handleError(res, err);
  }
});

router.patch('/businesses/:businessId/tasks/checklists/:itemId', async (req: AuthRequest, res: Response) => {
  try {
    const businessId = paramStr(req, 'businessId');
    const authz = await authorizeBusinessPermission(req, res, businessId, 'projects.projects_assets.edit');
    if (!authz.ok) return;

    const itemId = paramStr(req, 'itemId');
    const body = z.object({ isCompleted: z.boolean() }).parse(req.body);
    const [item] = await db
      .update(taskChecklists)
      .set({ isCompleted: body.isCompleted })
      .where(and(eq(taskChecklists.id, itemId), eq(taskChecklists.businessId, businessId)))
      .returning();
    if (!item) throw new Phase7Error('Checklist item not found.', 404);
    res.json({ item });
  } catch (err) {
    handleError(res, err);
  }
});

router.post('/businesses/:businessId/tasks/:id/comments', async (req: AuthRequest, res: Response) => {
  try {
    const businessId = paramStr(req, 'businessId');
    const authz = await authorizeBusinessPermission(req, res, businessId, 'projects.projects_assets.create');
    if (!authz.ok) return;

    const taskId = paramStr(req, 'id');
    const body = z.object({ body: z.string().trim().min(1).max(2000) }).parse(req.body);
    const [comment] = await db
      .insert(taskComments)
      .values({
        businessId,
        taskId,
        authorUserId: req.authUser!.id,
        authorName: req.authUser!.fullName || req.authUser!.email,
        body: body.body,
      })
      .returning();
    res.status(201).json({ comment });
  } catch (err) {
    handleError(res, err);
  }
});

// =============================================================================
// 5. WARRANTIES & SERVICE CLAIMS
// =============================================================================
router.get('/businesses/:businessId/warranties', async (req: AuthRequest, res: Response) => {
  try {
    const businessId = paramStr(req, 'businessId');
    const authz = await authorizeBusinessPermission(req, res, businessId, 'projects.projects_assets.view');
    if (!authz.ok) return;

    const records = await db
      .select({
        id: warrantyRecords.id,
        warrantyNumber: warrantyRecords.warrantyNumber,
        itemName: warrantyRecords.itemName,
        productName: products.name,
        contactName: contacts.name,
        invoiceRef: warrantyRecords.invoiceRef,
        serialNumber: warrantyRecords.serialNumber,
        startDate: warrantyRecords.startDate,
        endDate: warrantyRecords.endDate,
        coverageTerms: warrantyRecords.coverageTerms,
        status: warrantyRecords.status,
      })
      .from(warrantyRecords)
      .leftJoin(products, eq(products.id, warrantyRecords.productId))
      .leftJoin(contacts, eq(contacts.id, warrantyRecords.contactId))
      .where(eq(warrantyRecords.businessId, businessId))
      .orderBy(desc(warrantyRecords.createdAt));

    const claims = await db
      .select({
        id: warrantyClaims.id,
        warrantyId: warrantyClaims.warrantyId,
        warrantyNumber: warrantyRecords.warrantyNumber,
        itemName: warrantyRecords.itemName,
        claimNumber: warrantyClaims.claimNumber,
        claimDate: warrantyClaims.claimDate,
        issueDescription: warrantyClaims.issueDescription,
        resolutionType: warrantyClaims.resolutionType,
        resolutionNotes: warrantyClaims.resolutionNotes,
        serviceCost: warrantyClaims.serviceCost,
        status: warrantyClaims.status,
      })
      .from(warrantyClaims)
      .innerJoin(warrantyRecords, eq(warrantyRecords.id, warrantyClaims.warrantyId))
      .where(eq(warrantyClaims.businessId, businessId))
      .orderBy(desc(warrantyClaims.claimDate));

    res.json({ warranties: records, claims });
  } catch (err) {
    handleError(res, err);
  }
});

router.post('/businesses/:businessId/warranties', async (req: AuthRequest, res: Response) => {
  try {
    const businessId = paramStr(req, 'businessId');
    const authz = await authorizeBusinessPermission(req, res, businessId, 'projects.projects_assets.create');
    if (!authz.ok) return;

    const body = z
      .object({
        productId: z.string().uuid().optional().nullable(),
        contactId: z.string().uuid().optional().nullable(),
        itemName: z.string().trim().min(2).max(160),
        invoiceRef: z.string().trim().max(100).optional().nullable(),
        serialNumber: z.string().trim().max(100).optional().nullable(),
        startDate: dateSchema,
        endDate: dateSchema,
        coverageTerms: optRichText,
      })
      .parse(req.body);

    const warranty = await db.transaction(async (tx) => {
      const warrantyNumber = await nextDocumentNumber(tx, businessId, 'WARRANTY', 'WRN-', 'Warranty Certificate', {
        padding: 4,
        includeYear: true,
        resetFrequency: 'YEARLY',
      });
      const [row] = await tx
        .insert(warrantyRecords)
        .values({
          businessId,
          warrantyNumber,
          productId: body.productId ?? null,
          contactId: body.contactId ?? null,
          itemName: body.itemName,
          invoiceRef: body.invoiceRef ?? null,
          serialNumber: body.serialNumber ?? null,
          startDate: body.startDate,
          endDate: body.endDate,
          coverageTerms: body.coverageTerms ?? null,
          status: 'ACTIVE',
          createdBy: req.authUser!.id,
        })
        .returning();
      return row;
    });
    res.status(201).json({ warranty });
  } catch (err) {
    handleError(res, err);
  }
});

router.post('/businesses/:businessId/warranties/:id/claims', async (req: AuthRequest, res: Response) => {
  try {
    const businessId = paramStr(req, 'businessId');
    const authz = await authorizeBusinessPermission(req, res, businessId, 'projects.projects_assets.create');
    if (!authz.ok) return;

    const warrantyId = paramStr(req, 'id');
    const body = z
      .object({
        claimDate: dateSchema,
        issueDescription: z.string().trim().min(3).max(20000),
        serviceCost: numLike.default('0'),
      })
      .parse(req.body);

    const claim = await db.transaction(async (tx) => {
      const [wrn] = await tx
        .select({ id: warrantyRecords.id })
        .from(warrantyRecords)
        .where(and(eq(warrantyRecords.id, warrantyId), eq(warrantyRecords.businessId, businessId)))
        .limit(1);
      if (!wrn) throw new Phase7Error('Warranty record not found.', 404);

      const claimNumber = await nextDocumentNumber(tx, businessId, 'WARRANTY_CLAIM', 'CLM-', 'Warranty Claim', {
        padding: 4,
        includeYear: true,
        resetFrequency: 'YEARLY',
      });
      const [row] = await tx
        .insert(warrantyClaims)
        .values({
          businessId,
          warrantyId,
          claimNumber,
          claimDate: body.claimDate,
          issueDescription: sanitizeRichTextServer(body.issueDescription),
          serviceCost: new Decimal(body.serviceCost || 0).toFixed(4),
          status: 'OPEN',
          createdBy: req.authUser!.id,
        })
        .returning();
      return row;
    });
    res.status(201).json({ claim });
  } catch (err) {
    handleError(res, err);
  }
});

router.post('/businesses/:businessId/warranties/claims/:claimId/resolve', async (req: AuthRequest, res: Response) => {
  try {
    const businessId = paramStr(req, 'businessId');
    const authz = await authorizeBusinessPermission(req, res, businessId, 'projects.projects_assets.approve');
    if (!authz.ok) return;

    const claimId = paramStr(req, 'claimId');
    const body = z
      .object({
        resolutionType: z.enum(['REPAIR', 'REPLACE', 'REFUND', 'REJECTED']),
        resolutionNotes: optRichText,
        serviceCost: numLike.optional(),
      })
      .parse(req.body);

    const newStatus = body.resolutionType === 'REJECTED' ? 'REJECTED' : 'RESOLVED';
    const [updated] = await db
      .update(warrantyClaims)
      .set({
        resolutionType: body.resolutionType,
        resolutionNotes: body.resolutionNotes ?? null,
        ...(body.serviceCost !== undefined ? { serviceCost: new Decimal(body.serviceCost).toFixed(4) } : {}),
        status: newStatus,
        resolvedAt: new Date(),
      })
      .where(and(eq(warrantyClaims.id, claimId), eq(warrantyClaims.businessId, businessId)))
      .returning();
    if (!updated) throw new Phase7Error('Warranty claim not found.', 404);
    res.json({ claim: updated });
  } catch (err) {
    handleError(res, err);
  }
});

// =============================================================================
// 6. CENTRAL DOCUMENT MANAGEMENT REPOSITORY (VERSIONED)
// =============================================================================
router.get('/businesses/:businessId/documents/folders', async (req: AuthRequest, res: Response) => {
  try {
    const businessId = paramStr(req, 'businessId');
    const authz = await authorizeBusinessPermission(req, res, businessId, 'documents.approvals_docs.view');
    if (!authz.ok) return;

    await ensurePhase7Defaults(businessId);
    const folders = await db
      .select()
      .from(documentFolders)
      .where(eq(documentFolders.businessId, businessId))
      .orderBy(asc(documentFolders.name));
    res.json({ folders });
  } catch (err) {
    handleError(res, err);
  }
});

router.post('/businesses/:businessId/documents/folders', async (req: AuthRequest, res: Response) => {
  try {
    const businessId = paramStr(req, 'businessId');
    const authz = await authorizeBusinessPermission(req, res, businessId, 'documents.approvals_docs.create');
    if (!authz.ok) return;

    const body = z
      .object({
        code: z
          .string()
          .trim()
          .max(30)
          .optional()
          .default('')
          .transform((v) => v.toUpperCase().replace(/\s+/g, '_'))
          .refine((v) => !v || (v.length >= 2 && /^[A-Z0-9_-]+$/.test(v)), {
            message: 'Folder code must be 2–30 letters, numbers, _ or -.',
          }),
        name: z.string().trim().min(2).max(120),
        accessScope: z.enum(['ALL_STAFF', 'MANAGEMENT', 'FINANCE', 'HR', 'RESTRICTED']).default('ALL_STAFF'),
        description: z.string().trim().max(300).optional().nullable(),
      })
      .parse(req.body);

    let resolvedCode = body.code;
    if (!resolvedCode) {
      const existing = await db
        .select({ code: documentFolders.code })
        .from(documentFolders)
        .where(eq(documentFolders.businessId, businessId));
      resolvedCode = generateUpperSnakeCode(
        body.name,
        existing.map((r) => r.code),
        30,
      );
    }

    const [folder] = await db
      .insert(documentFolders)
      .values({
        businessId,
        code: resolvedCode,
        name: body.name,
        accessScope: body.accessScope,
        description: body.description ?? null,
      })
      .returning();
    res.status(201).json({ folder });
  } catch (err) {
    handleError(res, err);
  }
});

router.get('/businesses/:businessId/documents', async (req: AuthRequest, res: Response) => {
  try {
    const businessId = paramStr(req, 'businessId');
    const authz = await authorizeBusinessPermission(req, res, businessId, 'documents.approvals_docs.view');
    if (!authz.ok) return;

    await ensurePhase7Defaults(businessId);
    const folderId = queryStr(req, 'folderId');
    const q = queryStr(req, 'q').toLowerCase();

    const conditions = [eq(documents.businessId, businessId)];
    if (folderId) conditions.push(eq(documents.folderId, folderId));

    const rows = await db
      .select({
        id: documents.id,
        documentNumber: documents.documentNumber,
        folderId: documents.folderId,
        folderName: documentFolders.name,
        category: documents.category,
        title: documents.title,
        tags: documents.tags,
        contentHtml: documents.contentHtml,
        currentVersion: documents.currentVersion,
        accessLevel: documents.accessLevel,
        retentionYears: documents.retentionYears,
        retentionUntil: documents.retentionUntil,
        status: documents.status,
        createdAt: documents.createdAt,
        updatedAt: documents.updatedAt,
      })
      .from(documents)
      .leftJoin(documentFolders, eq(documentFolders.id, documents.folderId))
      .where(and(...conditions))
      .orderBy(desc(documents.updatedAt));

    const filtered = q
      ? rows.filter(
          (d) =>
            d.title.toLowerCase().includes(q) ||
            d.documentNumber.toLowerCase().includes(q) ||
            (d.tags ?? '').toLowerCase().includes(q),
        )
      : rows;
    res.json({ documents: filtered });
  } catch (err) {
    handleError(res, err);
  }
});

router.post('/businesses/:businessId/documents', async (req: AuthRequest, res: Response) => {
  try {
    const businessId = paramStr(req, 'businessId');
    const authz = await authorizeBusinessPermission(req, res, businessId, 'documents.approvals_docs.create');
    if (!authz.ok) return;

    const body = z
      .object({
        folderId: z.string().uuid().optional().nullable(),
        category: z.enum(['CONTRACT', 'POLICY', 'INVOICE_COPY', 'TAX_FILING', 'ASSET_DEED', 'PROJECT_SPEC', 'WARRANTY', 'GENERAL']).default('GENERAL'),
        title: z.string().trim().min(2).max(200),
        tags: z.string().trim().max(300).optional().nullable(),
        contentHtml: z.string().trim().min(3).max(60000),
        fileName: z.string().trim().max(200).optional().nullable(),
        fileReference: z.string().trim().max(255).optional().nullable(),
        accessLevel: z.enum(['STANDARD', 'CONFIDENTIAL', 'RESTRICTED']).default('STANDARD'),
        retentionYears: z.number().int().min(1).max(50).default(7),
        changeSummary: z.string().trim().max(300).optional().nullable(),
      })
      .parse(req.body);

    const cleanHtml = sanitizeRichTextServer(body.contentHtml);
    if (!cleanHtml) throw new Phase7Error('Document content cannot be empty.', 400);

    const retentionDate = new Date();
    retentionDate.setUTCFullYear(retentionDate.getUTCFullYear() + body.retentionYears);
    const retentionUntil = retentionDate.toISOString().slice(0, 10);

    const doc = await db.transaction(async (tx) => {
      const documentNumber = await nextDocumentNumber(tx, businessId, 'CENTRAL_DOCUMENT', 'DOC-', 'Repository Document', {
        padding: 4,
        includeYear: true,
        resetFrequency: 'YEARLY',
      });
      const [created] = await tx
        .insert(documents)
        .values({
          businessId,
          folderId: body.folderId ?? null,
          documentNumber,
          category: body.category,
          title: body.title,
          tags: body.tags ?? null,
          contentHtml: cleanHtml,
          currentVersion: 1,
          accessLevel: body.accessLevel,
          retentionYears: body.retentionYears,
          retentionUntil,
          status: 'ACTIVE',
          createdBy: req.authUser!.id,
        })
        .returning();

      await tx.insert(documentVersions).values({
        businessId,
        documentId: created.id,
        versionNumber: 1,
        fileName: body.fileName ?? null,
        fileReference: body.fileReference ?? null,
        contentHtml: cleanHtml,
        changeSummary: body.changeSummary ?? 'Initial version',
        createdBy: req.authUser!.id,
      });

      await writeAuditLog(
        {
          businessId,
          userId: req.authUser!.id,
          userEmail: req.authUser!.email,
          module: 'documents',
          entityType: 'document',
          entityId: created.id,
          action: 'CREATE',
          summary: `Created repository document ${documentNumber} — ${body.title} (v1)`,
        },
        tx,
      );
      return created;
    });
    res.status(201).json({ document: doc });
  } catch (err) {
    handleError(res, err);
  }
});

router.get('/businesses/:businessId/documents/:id/versions', async (req: AuthRequest, res: Response) => {
  try {
    const businessId = paramStr(req, 'businessId');
    const authz = await authorizeBusinessPermission(req, res, businessId, 'documents.approvals_docs.view');
    if (!authz.ok) return;

    const id = paramStr(req, 'id');
    const versions = await db
      .select()
      .from(documentVersions)
      .where(and(eq(documentVersions.documentId, id), eq(documentVersions.businessId, businessId)))
      .orderBy(desc(documentVersions.versionNumber));
    res.json({ versions });
  } catch (err) {
    handleError(res, err);
  }
});

router.post('/businesses/:businessId/documents/:id/versions', async (req: AuthRequest, res: Response) => {
  try {
    const businessId = paramStr(req, 'businessId');
    const authz = await authorizeBusinessPermission(req, res, businessId, 'documents.approvals_docs.edit');
    if (!authz.ok) return;

    const id = paramStr(req, 'id');
    const body = z
      .object({
        contentHtml: z.string().trim().min(3).max(60000),
        fileName: z.string().trim().max(200).optional().nullable(),
        fileReference: z.string().trim().max(255).optional().nullable(),
        changeSummary: z.string().trim().min(2).max(300),
      })
      .parse(req.body);

    const cleanHtml = sanitizeRichTextServer(body.contentHtml);
    if (!cleanHtml) throw new Phase7Error('Document content cannot be empty.', 400);

    const result = await db.transaction(async (tx) => {
      const [doc] = await tx
        .select()
        .from(documents)
        .where(and(eq(documents.id, id), eq(documents.businessId, businessId)))
        .limit(1);
      if (!doc) throw new Phase7Error('Document not found.', 404);

      const nextVer = doc.currentVersion + 1;
      const [ver] = await tx
        .insert(documentVersions)
        .values({
          businessId,
          documentId: doc.id,
          versionNumber: nextVer,
          fileName: body.fileName ?? null,
          fileReference: body.fileReference ?? null,
          contentHtml: cleanHtml,
          changeSummary: body.changeSummary,
          createdBy: req.authUser!.id,
        })
        .returning();

      const [updatedDoc] = await tx
        .update(documents)
        .set({ contentHtml: cleanHtml, currentVersion: nextVer, updatedAt: new Date() })
        .where(eq(documents.id, doc.id))
        .returning();

      await writeAuditLog(
        {
          businessId,
          userId: req.authUser!.id,
          userEmail: req.authUser!.email,
          module: 'documents',
          entityType: 'document',
          entityId: doc.id,
          action: 'EDIT',
          summary: `Published v${nextVer} for ${doc.documentNumber}: ${body.changeSummary}`,
        },
        tx,
      );
      return { document: updatedDoc, version: ver };
    });

    res.status(201).json(result);
  } catch (err) {
    handleError(res, err);
  }
});

export default router;
