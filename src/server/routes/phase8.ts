import { Router, type Response } from 'express';
import Decimal from 'decimal.js';
import { z } from 'zod';
import { and, asc, desc, eq, inArray, or, sql } from 'drizzle-orm';
import { db } from '../../db/index.ts';
import {
  approvalActions,
  approvalDelegations,
  approvalRequests,
  approvalWorkflows,
  approvalWorkflowSteps,
  businessSettings,
  contacts,
  customerPayments,
  documents,
  documentSignatures,
  portalAccounts,
  portalRequests,
  purchaseOrders,
  rfqs,
  rfqSuppliers,
  salesInvoices,
  salesOrders,
  salesQuotations,
  signatureProfiles,
  supplierBankAccounts,
  supplierBankChangeRequests,
  supplierInvoices,
  supplierPayments,
  supplierQuotations,
  users,
  workflowNotifications,
} from '../../db/schema.ts';
import { authorizeBusinessPermission, requireAuth, type AuthRequest } from '../../middleware/auth.ts';
import { sanitizeRichTextServer } from '../../lib/rich-text.ts';
import { writeAuditLog as baseWriteAuditLog, type AuditEntryInput } from '../audit.ts';

async function writeAuditLog(entry: Omit<AuditEntryInput, 'userId' | 'userEmail' | 'ipAddress' | 'userAgent'> & { req: AuthRequest }) {
  const { req, ...rest } = entry;
  await baseWriteAuditLog({
    ...rest,
    userId: req.authUser?.id ?? null,
    userEmail: req.authUser?.email ?? null,
    ipAddress: req.ip ?? null,
    userAgent: req.get('user-agent') ?? null,
  });
}
import { nextDocumentNumber } from '../services/sequence.ts';
import { generateUpperSnakeCode } from '../../lib/sku-barcode.ts';
import {
  computeCanonicalDocumentDigest,
  computePublicKeyFingerprint,
  computeSignatureChainHash,
  createWorkflowNotificationTx,
  ensurePhase8Defaults,
  generatePortalInviteToken,
  getUserBusinessRoleCodes,
  hasActiveDelegation,
  Phase8Error,
  validateSafeImageDataUrl,
  verifyCryptographicSignature,
  verifySignatureChain,
} from '../services/phase8-engine.ts';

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

const reqRichText = z
  .string()
  .min(1)
  .max(40000)
  .transform((v) => sanitizeRichTextServer(v))
  .refine((v) => v.length > 0, 'Content cannot be empty.');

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
  if (err instanceof Phase8Error) {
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
    res.status(409).json({ error: 'A record with this code, email, or reference number already exists.' });
    return;
  }
  if (pgCode === '22P02') {
    res.status(400).json({ error: 'Invalid identifier format.' });
    return;
  }
  console.error('Phase 8 route error:', err);
  res.status(500).json({ error: 'An unexpected error occurred while processing the request.' });
}

// =============================================================================
// 1. SUMMARY & OVERVIEW
// =============================================================================
router.get('/businesses/:businessId/phase8/summary', async (req: AuthRequest, res: Response) => {
  try {
    const businessId = paramStr(req, 'businessId');
    const authz = await authorizeBusinessPermission(req, res, businessId, 'documents.approvals_docs.view');
    if (!authz) return;

    await ensurePhase8Defaults(businessId);

    const [pendingApprovals] = await db
      .select({ c: sql<number>`count(*)::int` })
      .from(approvalRequests)
      .where(and(eq(approvalRequests.businessId, businessId), inArray(approvalRequests.status, ['PENDING', 'ESCALATED'])));

    const [escalatedApprovals] = await db
      .select({ c: sql<number>`count(*)::int` })
      .from(approvalRequests)
      .where(and(eq(approvalRequests.businessId, businessId), eq(approvalRequests.status, 'ESCALATED')));

    const [signatureCount] = await db
      .select({ c: sql<number>`count(*)::int` })
      .from(documentSignatures)
      .where(eq(documentSignatures.businessId, businessId));

    const [cryptoSigCount] = await db
      .select({ c: sql<number>`count(*)::int` })
      .from(documentSignatures)
      .where(
        and(
          eq(documentSignatures.businessId, businessId),
          eq(documentSignatures.verificationClass, 'CRYPTOGRAPHIC_ECDSA_VERIFIED'),
        ),
      );

    const [activePortals] = await db
      .select({ c: sql<number>`count(*)::int` })
      .from(portalAccounts)
      .where(and(eq(portalAccounts.businessId, businessId), eq(portalAccounts.status, 'ACTIVE')));

    const [openPortalReqs] = await db
      .select({ c: sql<number>`count(*)::int` })
      .from(portalRequests)
      .where(and(eq(portalRequests.businessId, businessId), inArray(portalRequests.status, ['OPEN', 'IN_REVIEW'])));

    const [pendingBankChanges] = await db
      .select({ c: sql<number>`count(*)::int` })
      .from(supplierBankChangeRequests)
      .where(
        and(
          eq(supplierBankChangeRequests.businessId, businessId),
          inArray(supplierBankChangeRequests.status, ['PENDING_VERIFICATION', 'VERIFIED']),
        ),
      );

    const [unreadNotifications] = await db
      .select({ c: sql<number>`count(*)::int` })
      .from(workflowNotifications)
      .where(
        and(
          eq(workflowNotifications.businessId, businessId),
          eq(workflowNotifications.isRead, false),
          or(
            eq(workflowNotifications.recipientUserId, req.authUser!.id),
            sql`${workflowNotifications.recipientUserId} IS NULL`,
          ),
        ),
      );

    res.json({
      pendingApprovals: pendingApprovals?.c ?? 0,
      escalatedApprovals: escalatedApprovals?.c ?? 0,
      totalSignatures: signatureCount?.c ?? 0,
      verifiedCryptoSignatures: cryptoSigCount?.c ?? 0,
      activePortalAccounts: activePortals?.c ?? 0,
      openPortalRequests: openPortalReqs?.c ?? 0,
      pendingBankChanges: pendingBankChanges?.c ?? 0,
      unreadNotifications: unreadNotifications?.c ?? 0,
    });
  } catch (err) {
    handleError(res, err);
  }
});

// =============================================================================
// 2. APPROVAL WORKFLOWS & STEPS
// =============================================================================
const workflowStepSchema = z.object({
  stepOrder: z.number().int().min(1).max(20),
  stepName: z.string().trim().min(2).max(120),
  approverRoleCode: z.string().trim().max(64).optional().nullable(),
  approverUserId: z.string().uuid().optional().nullable(),
  escalationRoleCode: z.string().trim().max(64).optional().nullable(),
  escalationUserId: z.string().uuid().optional().nullable(),
  minAmount: numLike.optional().default('0'),
  slaHours: z.number().int().min(1).max(720).optional().default(48),
  canDelegate: z.boolean().optional().default(true),
  requireSignature: z.boolean().optional().default(false),
});

const workflowSchema = z.object({
  code: z
    .string()
    .trim()
    .max(32)
    .optional()
    .default('')
    .transform((v) => v.toUpperCase())
    .refine((v) => !v || (v.length >= 2 && /^[A-Z0-9_-]+$/.test(v)), {
      message: 'Workflow code must be 2–32 letters, numbers, _ or -.',
    }),
  name: z.string().trim().min(2).max(160),
  entityType: z.enum([
    'PURCHASE_REQUISITION',
    'PURCHASE_ORDER',
    'SUPPLIER_INVOICE',
    'EXPENSE',
    'PAYROLL_RUN',
    'DOCUMENT',
    'SALES_QUOTATION',
    'LEAVE_REQUEST',
    'SUPPLIER_BANK_CHANGE',
    'GENERAL',
  ]),
  minAmount: numLike.optional().default('0'),
  maxAmount: numLike.optional().nullable(),
  requireAllSteps: z.boolean().optional().default(true),
  escalationHours: z.number().int().min(1).max(720).optional().default(48),
  description: optRichText,
  isActive: z.boolean().optional().default(true),
  steps: z.array(workflowStepSchema).min(1).max(10),
});

router.get('/businesses/:businessId/approvals/workflows', async (req: AuthRequest, res: Response) => {
  try {
    const businessId = paramStr(req, 'businessId');
    const authz = await authorizeBusinessPermission(req, res, businessId, 'documents.approvals_docs.view');
    if (!authz) return;

    await ensurePhase8Defaults(businessId);

    const workflows = await db
      .select()
      .from(approvalWorkflows)
      .where(eq(approvalWorkflows.businessId, businessId))
      .orderBy(asc(approvalWorkflows.code));

    const steps = await db
      .select()
      .from(approvalWorkflowSteps)
      .where(eq(approvalWorkflowSteps.businessId, businessId))
      .orderBy(asc(approvalWorkflowSteps.stepOrder));

    const stepsByWf = new Map<string, typeof steps>();
    for (const s of steps) {
      const list = stepsByWf.get(s.workflowId) ?? [];
      list.push(s);
      stepsByWf.set(s.workflowId, list);
    }

    res.json({
      workflows: workflows.map((wf) => ({ ...wf, steps: stepsByWf.get(wf.id) ?? [] })),
    });
  } catch (err) {
    handleError(res, err);
  }
});

router.post('/businesses/:businessId/approvals/workflows', async (req: AuthRequest, res: Response) => {
  try {
    const businessId = paramStr(req, 'businessId');
    const authz = await authorizeBusinessPermission(req, res, businessId, 'documents.approvals_docs.create');
    if (!authz) return;

    const input = workflowSchema.parse(req.body);
    const minAmt = new Decimal(input.minAmount).toFixed(4);
    const maxAmt = input.maxAmount != null && String(input.maxAmount).trim() !== '' ? new Decimal(input.maxAmount).toFixed(4) : null;

    const created = await db.transaction(async (tx) => {
      let resolvedCode = input.code;
      if (!resolvedCode) {
        const existing = await tx
          .select({ code: approvalWorkflows.code })
          .from(approvalWorkflows)
          .where(eq(approvalWorkflows.businessId, businessId));
        resolvedCode = generateUpperSnakeCode(
          input.name,
          existing.map((r) => r.code),
          32,
        );
      }

      const [wf] = await tx
        .insert(approvalWorkflows)
        .values({
          businessId,
          code: resolvedCode,
          name: input.name,
          entityType: input.entityType,
          minAmount: minAmt,
          maxAmount: maxAmt,
          requireAllSteps: input.requireAllSteps,
          escalationHours: input.escalationHours,
          description: input.description ?? null,
          isActive: input.isActive,
          createdBy: req.authUser!.id,
        })
        .returning();

      const sortedSteps = [...input.steps].sort((a, b) => a.stepOrder - b.stepOrder);
      const insertedSteps = await tx
        .insert(approvalWorkflowSteps)
        .values(
          sortedSteps.map((s, idx) => ({
            businessId,
            workflowId: wf.id,
            stepOrder: idx + 1,
            stepName: s.stepName,
            approverRoleCode: s.approverRoleCode || null,
            approverUserId: s.approverUserId || null,
            escalationRoleCode: s.escalationRoleCode || null,
            escalationUserId: s.escalationUserId || null,
            minAmount: new Decimal(s.minAmount).toFixed(4),
            slaHours: s.slaHours,
            canDelegate: s.canDelegate,
            requireSignature: s.requireSignature,
          })),
        )
        .returning();

      return { ...wf, steps: insertedSteps };
    });

    await writeAuditLog({
      req,
      businessId,
      module: 'approvals',
      entityType: 'approval_workflow',
      entityId: created.id,
      action: 'CREATE',
      summary: `Created approval workflow ${created.code} (${created.name}) with ${created.steps.length} levels.`,
      afterData: { code: created.code, entityType: created.entityType, steps: created.steps.length },
    });

    res.status(201).json({ workflow: created });
  } catch (err) {
    handleError(res, err);
  }
});

router.put('/businesses/:businessId/approvals/workflows/:id', async (req: AuthRequest, res: Response) => {
  try {
    const businessId = paramStr(req, 'businessId');
    const id = paramStr(req, 'id');
    const authz = await authorizeBusinessPermission(req, res, businessId, 'documents.approvals_docs.edit');
    if (!authz) return;

    const input = workflowSchema.partial({ code: true }).parse(req.body);

    const updated = await db.transaction(async (tx) => {
      const [existing] = await tx
        .select()
        .from(approvalWorkflows)
        .where(and(eq(approvalWorkflows.id, id), eq(approvalWorkflows.businessId, businessId)))
        .limit(1);
      if (!existing) throw new Phase8Error(404, 'Approval workflow not found.');

      const minAmt = new Decimal(input.minAmount ?? existing.minAmount).toFixed(4);
      const maxAmt =
        input.maxAmount !== undefined
          ? input.maxAmount != null && String(input.maxAmount).trim() !== ''
            ? new Decimal(input.maxAmount).toFixed(4)
            : null
          : existing.maxAmount;

      const [wf] = await tx
        .update(approvalWorkflows)
        .set({
          name: input.name,
          entityType: input.entityType,
          minAmount: minAmt,
          maxAmount: maxAmt,
          requireAllSteps: input.requireAllSteps,
          escalationHours: input.escalationHours,
          description: input.description ?? null,
          isActive: input.isActive,
          updatedAt: new Date(),
        })
        .where(and(eq(approvalWorkflows.id, id), eq(approvalWorkflows.businessId, businessId)))
        .returning();

      await tx.delete(approvalWorkflowSteps).where(eq(approvalWorkflowSteps.workflowId, id));
      const sortedSteps = [...input.steps].sort((a, b) => a.stepOrder - b.stepOrder);
      const insertedSteps = await tx
        .insert(approvalWorkflowSteps)
        .values(
          sortedSteps.map((s, idx) => ({
            businessId,
            workflowId: wf.id,
            stepOrder: idx + 1,
            stepName: s.stepName,
            approverRoleCode: s.approverRoleCode || null,
            approverUserId: s.approverUserId || null,
            escalationRoleCode: s.escalationRoleCode || null,
            escalationUserId: s.escalationUserId || null,
            minAmount: new Decimal(s.minAmount).toFixed(4),
            slaHours: s.slaHours,
            canDelegate: s.canDelegate,
            requireSignature: s.requireSignature,
          })),
        )
        .returning();

      return { ...wf, steps: insertedSteps };
    });

    await writeAuditLog({
      req,
      businessId,
      module: 'approvals',
      entityType: 'approval_workflow',
      entityId: updated.id,
      action: 'UPDATE',
      summary: `Updated approval workflow ${updated.code}.`,
    });

    res.json({ workflow: updated });
  } catch (err) {
    handleError(res, err);
  }
});

router.delete('/businesses/:businessId/approvals/workflows/:id', async (req: AuthRequest, res: Response) => {
  try {
    const businessId = paramStr(req, 'businessId');
    const id = paramStr(req, 'id');
    const authz = await authorizeBusinessPermission(req, res, businessId, 'documents.approvals_docs.delete');
    if (!authz) return;

    const [wf] = await db
      .update(approvalWorkflows)
      .set({ isActive: false, updatedAt: new Date() })
      .where(and(eq(approvalWorkflows.id, id), eq(approvalWorkflows.businessId, businessId)))
      .returning();

    if (!wf) {
      res.status(404).json({ error: 'Workflow not found.' });
      return;
    }

    await writeAuditLog({
      req,
      businessId,
      module: 'approvals',
      entityType: 'approval_workflow',
      entityId: wf.id,
      action: 'DELETE',
      summary: `Deactivated approval workflow ${wf.code}.`,
    });

    res.json({ workflow: wf });
  } catch (err) {
    handleError(res, err);
  }
});

// =============================================================================
// 3. APPROVAL REQUESTS & ACTIONS
// =============================================================================
router.get('/businesses/:businessId/approvals/requests', async (req: AuthRequest, res: Response) => {
  try {
    const businessId = paramStr(req, 'businessId');
    const authz = await authorizeBusinessPermission(req, res, businessId, 'documents.approvals_docs.view');
    if (!authz) return;

    const statusFilter = queryStr(req, 'status');
    const entityTypeFilter = queryStr(req, 'entityType');

    const rows = await db
      .select({
        request: approvalRequests,
        workflowCode: approvalWorkflows.code,
        workflowName: approvalWorkflows.name,
        requesterName: users.fullName,
      })
      .from(approvalRequests)
      .innerJoin(approvalWorkflows, eq(approvalWorkflows.id, approvalRequests.workflowId))
      .leftJoin(users, eq(users.id, approvalRequests.requestedBy))
      .where(
        and(
          eq(approvalRequests.businessId, businessId),
          statusFilter ? eq(approvalRequests.status, statusFilter) : undefined,
          entityTypeFilter ? eq(approvalRequests.entityType, entityTypeFilter) : undefined,
        ),
      )
      .orderBy(desc(approvalRequests.createdAt));

    res.json({
      requests: rows.map((r) => ({
        ...r.request,
        workflowCode: r.workflowCode,
        workflowName: r.workflowName,
        requesterName: r.requesterName ?? r.request.requestedByEmail ?? 'System',
      })),
    });
  } catch (err) {
    handleError(res, err);
  }
});

router.get('/businesses/:businessId/approvals/requests/:id', async (req: AuthRequest, res: Response) => {
  try {
    const businessId = paramStr(req, 'businessId');
    const id = paramStr(req, 'id');
    const authz = await authorizeBusinessPermission(req, res, businessId, 'documents.approvals_docs.view');
    if (!authz) return;

    const [reqRow] = await db
      .select()
      .from(approvalRequests)
      .where(and(eq(approvalRequests.id, id), eq(approvalRequests.businessId, businessId)))
      .limit(1);

    if (!reqRow) {
      res.status(404).json({ error: 'Approval request not found.' });
      return;
    }

    const [workflow] = await db
      .select()
      .from(approvalWorkflows)
      .where(eq(approvalWorkflows.id, reqRow.workflowId))
      .limit(1);

    const steps = await db
      .select()
      .from(approvalWorkflowSteps)
      .where(eq(approvalWorkflowSteps.workflowId, reqRow.workflowId))
      .orderBy(asc(approvalWorkflowSteps.stepOrder));

    const actions = await db
      .select()
      .from(approvalActions)
      .where(eq(approvalActions.requestId, reqRow.id))
      .orderBy(asc(approvalActions.createdAt));

    const signatures = await db
      .select()
      .from(documentSignatures)
      .where(
        and(
          eq(documentSignatures.businessId, businessId),
          eq(documentSignatures.entityType, 'APPROVAL_REQUEST'),
          eq(documentSignatures.entityId, reqRow.id),
        ),
      )
      .orderBy(asc(documentSignatures.createdAt));

    res.json({ request: reqRow, workflow, steps, actions, signatures });
  } catch (err) {
    handleError(res, err);
  }
});

router.post('/businesses/:businessId/approvals/requests', async (req: AuthRequest, res: Response) => {
  try {
    const businessId = paramStr(req, 'businessId');
    const authz = await authorizeBusinessPermission(req, res, businessId, 'documents.approvals_docs.create');
    if (!authz) return;

    const input = z
      .object({
        workflowId: z.string().uuid().optional(),
        entityType: z.string().trim().min(2).max(40),
        entityId: z.string().trim().max(120).optional().nullable(),
        entityReference: z.string().trim().max(120).optional().nullable(),
        title: z.string().trim().min(3).max(200),
        description: optRichText,
        amount: numLike.optional().default('0'),
        currency: z.string().trim().max(8).optional().default('TZS'),
        priority: z.enum(['LOW', 'NORMAL', 'HIGH', 'URGENT']).optional().default('NORMAL'),
      })
      .parse(req.body);

    await ensurePhase8Defaults(businessId);
    const amountDec = new Decimal(input.amount);
    if (amountDec.isNegative()) throw new Phase8Error(400, 'Amount cannot be negative.');

    const created = await db.transaction(async (tx) => {
      let workflow: typeof approvalWorkflows.$inferSelect | undefined;
      if (input.workflowId) {
        [workflow] = await tx
          .select()
          .from(approvalWorkflows)
          .where(
            and(
              eq(approvalWorkflows.id, input.workflowId),
              eq(approvalWorkflows.businessId, businessId),
              eq(approvalWorkflows.isActive, true),
            ),
          )
          .limit(1);
      } else {
        const candidates = await tx
          .select()
          .from(approvalWorkflows)
          .where(
            and(
              eq(approvalWorkflows.businessId, businessId),
              eq(approvalWorkflows.entityType, input.entityType),
              eq(approvalWorkflows.isActive, true),
            ),
          )
          .orderBy(asc(approvalWorkflows.minAmount));
        workflow = candidates.find((w) => amountDec.gte(w.minAmount) && (!w.maxAmount || amountDec.lte(w.maxAmount))) ?? candidates[0];
      }

      if (!workflow) {
        throw new Phase8Error(400, `No active approval workflow configured for ${input.entityType}.`);
      }

      const allSteps = await tx
        .select()
        .from(approvalWorkflowSteps)
        .where(eq(approvalWorkflowSteps.workflowId, workflow.id))
        .orderBy(asc(approvalWorkflowSteps.stepOrder));

      const applicableSteps = allSteps.filter((s) => amountDec.gte(s.minAmount));
      const effectiveSteps = applicableSteps.length > 0 ? applicableSteps : allSteps.slice(0, 1);
      const firstStep = effectiveSteps[0];
      const dueAt = new Date(Date.now() + (firstStep?.slaHours ?? workflow.escalationHours) * 3600 * 1000);

      const requestNumber = await nextDocumentNumber(tx, businessId, 'APPROVAL_REQUEST', 'APR-', 'Approval Request', {
        padding: 4,
        includeYear: true,
        resetFrequency: 'YEARLY',
      });

      const [reqRow] = await tx
        .insert(approvalRequests)
        .values({
          businessId,
          requestNumber,
          workflowId: workflow.id,
          entityType: input.entityType,
          entityId: input.entityId ?? null,
          entityReference: input.entityReference ?? null,
          title: input.title,
          description: input.description ?? null,
          amount: amountDec.toFixed(4),
          currency: input.currency,
          currentStepOrder: firstStep?.stepOrder ?? 1,
          totalSteps: effectiveSteps.length,
          status: 'PENDING',
          priority: input.priority,
          dueAt,
          requestedBy: req.authUser!.id,
          requestedByEmail: req.authUser!.email,
        })
        .returning();

      await tx.insert(approvalActions).values({
        businessId,
        requestId: reqRow.id,
        stepOrder: firstStep?.stepOrder ?? 1,
        stepName: firstStep?.stepName ?? 'Submission',
        action: 'SUBMITTED',
        actorUserId: req.authUser!.id,
        actorName: req.authUser!.fullName,
        actorEmail: req.authUser!.email,
        comment: input.description ?? null,
      });

      await createWorkflowNotificationTx(tx, {
        businessId,
        recipientUserId: firstStep?.approverUserId ?? null,
        category: 'APPROVAL',
        title: `Approval needed: ${requestNumber}`,
        message: `${input.title} (${input.currency} ${amountDec.toFixed(2)}) is awaiting ${firstStep?.stepName ?? 'Level 1 review'}.`,
        entityType: 'APPROVAL_REQUEST',
        entityId: reqRow.id,
      });

      return reqRow;
    });

    await writeAuditLog({
      req,
      businessId,
      module: 'approvals',
      entityType: 'approval_request',
      entityId: created.id,
      action: 'CREATE',
      summary: `Submitted approval request ${created.requestNumber}: ${created.title}.`,
    });

    res.status(201).json({ request: created });
  } catch (err) {
    handleError(res, err);
  }
});

router.post('/businesses/:businessId/approvals/requests/:id/action', async (req: AuthRequest, res: Response) => {
  try {
    const businessId = paramStr(req, 'businessId');
    const id = paramStr(req, 'id');
    const input = z
      .object({
        action: z.enum(['APPROVE', 'REJECT', 'COMMENT', 'DELEGATE', 'ESCALATE', 'CANCEL']),
        comment: optRichText,
        delegateToUserId: z.string().uuid().optional().nullable(),
      })
      .parse(req.body);

    const permNeeded =
      input.action === 'REJECT'
        ? 'documents.approvals_docs.reject'
        : input.action === 'COMMENT'
          ? 'documents.approvals_docs.view'
          : 'documents.approvals_docs.approve';
    const authz = await authorizeBusinessPermission(req, res, businessId, permNeeded);
    if (!authz) return;

    const actorRoles = await getUserBusinessRoleCodes(req.authUser!.id, businessId);

    const result = await db.transaction(async (tx) => {
      const [reqRow] = await tx
        .select()
        .from(approvalRequests)
        .where(and(eq(approvalRequests.id, id), eq(approvalRequests.businessId, businessId)))
        .limit(1);

      if (!reqRow) throw new Phase8Error(404, 'Approval request not found.');
      if (input.action !== 'COMMENT' && !['PENDING', 'ESCALATED'].includes(reqRow.status)) {
        throw new Phase8Error(400, `Cannot perform ${input.action} on a ${reqRow.status} request.`);
      }

      const [settings] = await tx
        .select({ enforceMakerChecker: businessSettings.enforceMakerChecker })
        .from(businessSettings)
        .where(eq(businessSettings.businessId, businessId))
        .limit(1);

      const allSteps = await tx
        .select()
        .from(approvalWorkflowSteps)
        .where(eq(approvalWorkflowSteps.workflowId, reqRow.workflowId))
        .orderBy(asc(approvalWorkflowSteps.stepOrder));

      const currentStep =
        allSteps.find((s) => s.stepOrder === reqRow.currentStepOrder) ?? allSteps[0];

      // Maker-checker check for non-super-admins on self-submitted requests
      if (
        ['APPROVE', 'REJECT'].includes(input.action) &&
        settings?.enforceMakerChecker &&
        !req.authUser!.isSuperAdmin &&
        reqRow.requestedBy === req.authUser!.id
      ) {
        throw new Phase8Error(403, 'Maker-checker policy prevents you from approving or rejecting your own request.');
      }

      // Check step authorization or active delegation for APPROVE/REJECT
      if (['APPROVE', 'REJECT'].includes(input.action) && currentStep && !req.authUser!.isSuperAdmin) {
        const directRoleMatch = currentStep.approverRoleCode && actorRoles.includes(currentStep.approverRoleCode);
        const directUserMatch = currentStep.approverUserId && currentStep.approverUserId === req.authUser!.id;
        const escalationMatch =
          reqRow.status === 'ESCALATED' &&
          ((currentStep.escalationRoleCode && actorRoles.includes(currentStep.escalationRoleCode)) ||
            (currentStep.escalationUserId && currentStep.escalationUserId === req.authUser!.id));
        const delegatedMatch = await hasActiveDelegation(
          tx,
          businessId,
          req.authUser!.id,
          reqRow.entityType,
          currentStep.approverUserId,
        );
        const adminOverride = actorRoles.includes('BUSINESS_ADMIN') || actorRoles.includes('SUPER_ADMIN');
        if (!directRoleMatch && !directUserMatch && !escalationMatch && !delegatedMatch && !adminOverride) {
          throw new Phase8Error(
            403,
            `This step requires ${currentStep.approverRoleCode ?? 'the assigned approver'} or an active delegation.`,
          );
        }
      }

      // If step requires signature before final approval, verify signature exists on this request
      if (input.action === 'APPROVE' && currentStep?.requireSignature) {
        const sigs = await tx
          .select({ id: documentSignatures.id })
          .from(documentSignatures)
          .where(
            and(
              eq(documentSignatures.businessId, businessId),
              eq(documentSignatures.entityType, 'APPROVAL_REQUEST'),
              eq(documentSignatures.entityId, reqRow.id),
            ),
          )
          .limit(1);
        if (sigs.length === 0) {
          throw new Phase8Error(
            400,
            'This approval level requires a recorded signature (electronic, visual, or cryptographic) before approval.',
          );
        }
      }

      let nextStatus = reqRow.status;
      let nextStepOrder = reqRow.currentStepOrder;
      let completedAt: Date | null = reqRow.completedAt;
      let dueAt = reqRow.dueAt;

      if (input.action === 'APPROVE') {
        const amountDec = new Decimal(reqRow.amount);
        const nextStep = allSteps.find(
          (s) => s.stepOrder > reqRow.currentStepOrder && amountDec.gte(s.minAmount),
        );
        if (nextStep) {
          nextStepOrder = nextStep.stepOrder;
          nextStatus = 'PENDING';
          dueAt = new Date(Date.now() + nextStep.slaHours * 3600 * 1000);
          await createWorkflowNotificationTx(tx, {
            businessId,
            recipientUserId: nextStep.approverUserId ?? null,
            category: 'APPROVAL',
            title: `${reqRow.requestNumber} advanced to ${nextStep.stepName}`,
            message: `${reqRow.title} was approved at ${currentStep?.stepName ?? 'prior step'} and awaits your review.`,
            entityType: 'APPROVAL_REQUEST',
            entityId: reqRow.id,
          });
        } else {
          nextStatus = 'APPROVED';
          completedAt = new Date();
          await createWorkflowNotificationTx(tx, {
            businessId,
            recipientUserId: reqRow.requestedBy,
            category: 'APPROVAL',
            title: `${reqRow.requestNumber} fully approved`,
            message: `${reqRow.title} received all required approvals.`,
            entityType: 'APPROVAL_REQUEST',
            entityId: reqRow.id,
          });
        }
      } else if (input.action === 'REJECT') {
        if (!input.comment) throw new Phase8Error(400, 'Please enter a rejection reason.');
        nextStatus = 'REJECTED';
        completedAt = new Date();
        await createWorkflowNotificationTx(tx, {
          businessId,
          recipientUserId: reqRow.requestedBy,
          category: 'APPROVAL',
          title: `${reqRow.requestNumber} rejected`,
          message: `${reqRow.title} was rejected by ${req.authUser!.fullName}.`,
          entityType: 'APPROVAL_REQUEST',
          entityId: reqRow.id,
        });
      } else if (input.action === 'ESCALATE') {
        nextStatus = 'ESCALATED';
        await createWorkflowNotificationTx(tx, {
          businessId,
          recipientUserId: currentStep?.escalationUserId ?? null,
          category: 'ESCALATION',
          title: `Escalated: ${reqRow.requestNumber}`,
          message: `${reqRow.title} was escalated for urgent attention (${currentStep?.escalationRoleCode ?? 'Management'}).`,
          entityType: 'APPROVAL_REQUEST',
          entityId: reqRow.id,
        });
      } else if (input.action === 'CANCEL') {
        nextStatus = 'CANCELLED';
        completedAt = new Date();
      } else if (input.action === 'DELEGATE') {
        if (!input.delegateToUserId) throw new Phase8Error(400, 'Select a user to delegate this request to.');
        if (currentStep && !currentStep.canDelegate) {
          throw new Phase8Error(400, 'Delegation is disabled on this approval step.');
        }
        await createWorkflowNotificationTx(tx, {
          businessId,
          recipientUserId: input.delegateToUserId,
          category: 'APPROVAL',
          title: `Delegated approval: ${reqRow.requestNumber}`,
          message: `${req.authUser!.fullName} delegated "${reqRow.title}" to you.`,
          entityType: 'APPROVAL_REQUEST',
          entityId: reqRow.id,
        });
      }

      const [updated] = await tx
        .update(approvalRequests)
        .set({
          status: nextStatus,
          currentStepOrder: nextStepOrder,
          completedAt,
          dueAt,
          updatedAt: new Date(),
        })
        .where(eq(approvalRequests.id, reqRow.id))
        .returning();

      const actionName =
        input.action === 'APPROVE'
          ? 'APPROVED'
          : input.action === 'REJECT'
            ? 'REJECTED'
            : input.action === 'COMMENT'
              ? 'COMMENTED'
              : input.action === 'DELEGATE'
                ? 'DELEGATED'
                : input.action === 'ESCALATE'
                  ? 'ESCALATED'
                  : 'CANCELLED';

      await tx.insert(approvalActions).values({
        businessId,
        requestId: reqRow.id,
        stepOrder: reqRow.currentStepOrder,
        stepName: currentStep?.stepName ?? null,
        action: actionName,
        actorUserId: req.authUser!.id,
        actorName: req.authUser!.fullName,
        actorEmail: req.authUser!.email,
        delegatedToUserId: input.delegateToUserId ?? null,
        comment: input.comment ?? null,
      });

      return updated;
    });

    await writeAuditLog({
      req,
      businessId,
      module: 'approvals',
      entityType: 'approval_request',
      entityId: result.id,
      action: input.action === 'APPROVE' ? 'APPROVE' : input.action === 'REJECT' ? 'REJECT' : 'UPDATE',
      summary: `${input.action} on approval request ${result.requestNumber} -> ${result.status}.`,
    });

    res.json({ request: result });
  } catch (err) {
    handleError(res, err);
  }
});

// =============================================================================
// 4. APPROVAL DELEGATIONS
// =============================================================================
router.get('/businesses/:businessId/approvals/delegations', async (req: AuthRequest, res: Response) => {
  try {
    const businessId = paramStr(req, 'businessId');
    const authz = await authorizeBusinessPermission(req, res, businessId, 'documents.approvals_docs.view');
    if (!authz) return;

    const allUsers = await db.select({ id: users.id, fullName: users.fullName, email: users.email }).from(users);
    const userMap = new Map(allUsers.map((u) => [u.id, u]));

    const rows = await db
      .select()
      .from(approvalDelegations)
      .where(eq(approvalDelegations.businessId, businessId))
      .orderBy(desc(approvalDelegations.createdAt));

    res.json({
      delegations: rows.map((d) => ({
        ...d,
        delegatorName: userMap.get(d.delegatorUserId)?.fullName ?? 'Unknown',
        delegateName: userMap.get(d.delegateUserId)?.fullName ?? 'Unknown',
      })),
    });
  } catch (err) {
    handleError(res, err);
  }
});

router.post('/businesses/:businessId/approvals/delegations', async (req: AuthRequest, res: Response) => {
  try {
    const businessId = paramStr(req, 'businessId');
    const authz = await authorizeBusinessPermission(req, res, businessId, 'documents.approvals_docs.approve');
    if (!authz) return;

    const input = z
      .object({
        delegatorUserId: z.string().uuid().optional(),
        delegateUserId: z.string().uuid(),
        entityType: z.string().trim().max(40).optional().nullable(),
        startDate: dateSchema,
        endDate: dateSchema,
        reason: optRichText,
      })
      .parse(req.body);

    const delegatorId = input.delegatorUserId ?? req.authUser!.id;
    if (delegatorId === input.delegateUserId) {
      throw new Phase8Error(400, 'Cannot delegate approvals to yourself.');
    }
    if (input.endDate < input.startDate) {
      throw new Phase8Error(400, 'End date cannot be earlier than start date.');
    }

    const [row] = await db
      .insert(approvalDelegations)
      .values({
        businessId,
        delegatorUserId: delegatorId,
        delegateUserId: input.delegateUserId,
        entityType: input.entityType || null,
        startDate: input.startDate,
        endDate: input.endDate,
        reason: input.reason ?? null,
        isActive: true,
        createdBy: req.authUser!.id,
      })
      .returning();

    await writeAuditLog({
      req,
      businessId,
      module: 'approvals',
      entityType: 'approval_delegation',
      entityId: row.id,
      action: 'CREATE',
      summary: `Created approval delegation (${input.startDate} to ${input.endDate}).`,
    });

    res.status(201).json({ delegation: row });
  } catch (err) {
    handleError(res, err);
  }
});

router.delete('/businesses/:businessId/approvals/delegations/:id', async (req: AuthRequest, res: Response) => {
  try {
    const businessId = paramStr(req, 'businessId');
    const id = paramStr(req, 'id');
    const authz = await authorizeBusinessPermission(req, res, businessId, 'documents.approvals_docs.approve');
    if (!authz) return;

    const [row] = await db
      .update(approvalDelegations)
      .set({ isActive: false })
      .where(and(eq(approvalDelegations.id, id), eq(approvalDelegations.businessId, businessId)))
      .returning();

    if (!row) {
      res.status(404).json({ error: 'Delegation not found.' });
      return;
    }
    res.json({ delegation: row });
  } catch (err) {
    handleError(res, err);
  }
});

// =============================================================================
// 5. NOTIFICATIONS
// =============================================================================
router.get('/businesses/:businessId/notifications', async (req: AuthRequest, res: Response) => {
  try {
    const businessId = paramStr(req, 'businessId');
    const authz = await authorizeBusinessPermission(req, res, businessId, 'documents.approvals_docs.view');
    if (!authz) return;

    const rows = await db
      .select()
      .from(workflowNotifications)
      .where(
        and(
          eq(workflowNotifications.businessId, businessId),
          or(
            eq(workflowNotifications.recipientUserId, req.authUser!.id),
            sql`${workflowNotifications.recipientUserId} IS NULL`,
          ),
        ),
      )
      .orderBy(desc(workflowNotifications.createdAt))
      .limit(100);

    res.json({ notifications: rows });
  } catch (err) {
    handleError(res, err);
  }
});

router.post('/businesses/:businessId/notifications/:id/read', async (req: AuthRequest, res: Response) => {
  try {
    const businessId = paramStr(req, 'businessId');
    const id = paramStr(req, 'id');
    const authz = await authorizeBusinessPermission(req, res, businessId, 'documents.approvals_docs.view');
    if (!authz) return;

    const [row] = await db
      .update(workflowNotifications)
      .set({ isRead: true, readAt: new Date() })
      .where(and(eq(workflowNotifications.id, id), eq(workflowNotifications.businessId, businessId)))
      .returning();

    if (!row) {
      res.status(404).json({ error: 'Notification not found.' });
      return;
    }
    res.json({ notification: row });
  } catch (err) {
    handleError(res, err);
  }
});

router.post('/businesses/:businessId/notifications/read-all', async (req: AuthRequest, res: Response) => {
  try {
    const businessId = paramStr(req, 'businessId');
    const authz = await authorizeBusinessPermission(req, res, businessId, 'documents.approvals_docs.view');
    if (!authz) return;

    await db
      .update(workflowNotifications)
      .set({ isRead: true, readAt: new Date() })
      .where(
        and(
          eq(workflowNotifications.businessId, businessId),
          eq(workflowNotifications.isRead, false),
          or(
            eq(workflowNotifications.recipientUserId, req.authUser!.id),
            sql`${workflowNotifications.recipientUserId} IS NULL`,
          ),
        ),
      );
    res.json({ ok: true });
  } catch (err) {
    handleError(res, err);
  }
});

// =============================================================================
// 6. DIGITAL SIGNATURES (EXPLICIT VISUAL / ELECTRONIC / CRYPTOGRAPHIC SPLIT)
// =============================================================================
router.get('/businesses/:businessId/signatures/profiles', async (req: AuthRequest, res: Response) => {
  try {
    const businessId = paramStr(req, 'businessId');
    const authz = await authorizeBusinessPermission(req, res, businessId, 'documents.approvals_docs.view');
    if (!authz) return;

    const rows = await db
      .select({
        profile: signatureProfiles,
        userName: users.fullName,
        userEmail: users.email,
      })
      .from(signatureProfiles)
      .innerJoin(users, eq(users.id, signatureProfiles.userId))
      .where(and(eq(signatureProfiles.businessId, businessId), eq(signatureProfiles.isActive, true)))
      .orderBy(desc(signatureProfiles.createdAt));

    res.json({
      profiles: rows.map((r) => ({ ...r.profile, userName: r.userName, userEmail: r.userEmail })),
    });
  } catch (err) {
    handleError(res, err);
  }
});

router.post('/businesses/:businessId/signatures/profiles', async (req: AuthRequest, res: Response) => {
  try {
    const businessId = paramStr(req, 'businessId');
    const authz = await authorizeBusinessPermission(req, res, businessId, 'documents.approvals_docs.sign');
    if (!authz) return;

    const input = z
      .object({
        label: z.string().trim().min(2).max(120),
        signatureKind: z.enum(['VISUAL_IMAGE', 'ELECTRONIC_APPROVAL', 'CRYPTOGRAPHIC_CERT']),
        imageDataUrl: z.string().max(260000).optional().nullable(),
        publicKeyPem: z.string().max(8000).optional().nullable(),
        issuerLabel: z.string().trim().max(160).optional().nullable(),
        isDefault: z.boolean().optional().default(false),
      })
      .parse(req.body);

    let imageDataUrl: string | null = null;
    let publicKeyPem: string | null = null;
    let keyAlgorithm: string | null = null;
    let keyFingerprint: string | null = null;
    let issuerLabel = input.issuerLabel || null;

    if (input.signatureKind === 'VISUAL_IMAGE') {
      imageDataUrl = validateSafeImageDataUrl(input.imageDataUrl);
      if (!imageDataUrl) {
        throw new Phase8Error(400, 'Draw or upload a PNG/JPEG image for a visual signature profile.');
      }
      issuerLabel = 'Visual Image Only (Not Cryptographic Verification)';
    } else if (input.signatureKind === 'CRYPTOGRAPHIC_CERT') {
      if (!input.publicKeyPem) {
        throw new Phase8Error(400, 'A SPKI PEM public key is required for a cryptographic signature profile.');
      }
      const parsed = computePublicKeyFingerprint(input.publicKeyPem);
      publicKeyPem = parsed.normalizedPem;
      keyAlgorithm = parsed.algorithm;
      keyFingerprint = parsed.fingerprint;
      issuerLabel = issuerLabel || 'Self-Managed Asymmetric Key (Non-CA)';
    } else {
      issuerLabel = 'Authenticated Electronic Approval (SHA-256 Digest)';
    }

    const [created] = await db
      .insert(signatureProfiles)
      .values({
        businessId,
        userId: req.authUser!.id,
        label: input.label,
        signatureKind: input.signatureKind,
        imageDataUrl,
        publicKeyPem,
        keyAlgorithm,
        keyFingerprint,
        issuerLabel,
        isDefault: input.isDefault,
        isActive: true,
      })
      .returning();

    await writeAuditLog({
      req,
      businessId,
      module: 'signatures',
      entityType: 'signature_profile',
      entityId: created.id,
      action: 'CREATE',
      summary: `Created ${created.signatureKind} signature profile "${created.label}".`,
    });

    res.status(201).json({ profile: created });
  } catch (err) {
    handleError(res, err);
  }
});

router.delete('/businesses/:businessId/signatures/profiles/:id', async (req: AuthRequest, res: Response) => {
  try {
    const businessId = paramStr(req, 'businessId');
    const id = paramStr(req, 'id');
    const authz = await authorizeBusinessPermission(req, res, businessId, 'documents.approvals_docs.sign');
    if (!authz) return;

    const [row] = await db
      .update(signatureProfiles)
      .set({ isActive: false })
      .where(
        and(
          eq(signatureProfiles.id, id),
          eq(signatureProfiles.businessId, businessId),
          req.authUser!.isSuperAdmin ? undefined : eq(signatureProfiles.userId, req.authUser!.id),
        ),
      )
      .returning();

    if (!row) {
      res.status(404).json({ error: 'Signature profile not found.' });
      return;
    }
    res.json({ profile: row });
  } catch (err) {
    handleError(res, err);
  }
});

router.post('/businesses/:businessId/signatures/digest', async (req: AuthRequest, res: Response) => {
  try {
    const businessId = paramStr(req, 'businessId');
    const authz = await authorizeBusinessPermission(req, res, businessId, 'documents.approvals_docs.sign');
    if (!authz) return;

    const input = z
      .object({
        entityType: z.string().trim().min(2).max(40),
        entityId: z.string().trim().min(1).max(120),
        entityReference: z.string().trim().min(1).max(120),
        documentVersion: z.number().int().min(1).default(1),
        content: z.string().max(100000).default(''),
      })
      .parse(req.body);

    const contentSha256 = computeCanonicalDocumentDigest(input);
    res.json({ contentSha256 });
  } catch (err) {
    handleError(res, err);
  }
});

router.get('/businesses/:businessId/signatures', async (req: AuthRequest, res: Response) => {
  try {
    const businessId = paramStr(req, 'businessId');
    const authz = await authorizeBusinessPermission(req, res, businessId, 'documents.approvals_docs.view');
    if (!authz) return;

    const entityTypeFilter = queryStr(req, 'entityType');
    const entityIdFilter = queryStr(req, 'entityId');
    const kindFilter = queryStr(req, 'signatureKind');

    const rows = await db
      .select()
      .from(documentSignatures)
      .where(
        and(
          eq(documentSignatures.businessId, businessId),
          entityTypeFilter ? eq(documentSignatures.entityType, entityTypeFilter) : undefined,
          entityIdFilter ? eq(documentSignatures.entityId, entityIdFilter) : undefined,
          kindFilter ? eq(documentSignatures.signatureKind, kindFilter) : undefined,
        ),
      )
      .orderBy(desc(documentSignatures.signedAt));

    res.json({ signatures: rows });
  } catch (err) {
    handleError(res, err);
  }
});

router.post('/businesses/:businessId/signatures/sign', async (req: AuthRequest, res: Response) => {
  try {
    const businessId = paramStr(req, 'businessId');
    const authz = await authorizeBusinessPermission(req, res, businessId, 'documents.approvals_docs.sign');
    if (!authz) return;

    const input = z
      .object({
        entityType: z.enum(['DOCUMENT', 'HR_DOCUMENT', 'APPROVAL_REQUEST', 'PURCHASE_ORDER', 'SALES_INVOICE', 'QUOTATION']),
        entityId: z.string().trim().min(1).max(120),
        entityReference: z.string().trim().min(1).max(120),
        documentVersion: z.number().int().min(1).default(1),
        content: z.string().max(100000).default(''),
        signatureKind: z.enum(['VISUAL_IMAGE', 'ELECTRONIC_APPROVAL', 'CRYPTOGRAPHIC_CERT']),
        signatureProfileId: z.string().uuid().optional().nullable(),
        visualImageDataUrl: z.string().max(260000).optional().nullable(),
        cryptographicSignatureB64: z.string().max(8000).optional().nullable(),
        publicKeyPem: z.string().max(8000).optional().nullable(),
        reason: z.string().trim().max(400).optional().nullable(),
      })
      .parse(req.body);

    const contentSha256 = computeCanonicalDocumentDigest({
      entityType: input.entityType,
      entityId: input.entityId,
      entityReference: input.entityReference,
      documentVersion: input.documentVersion,
      content: input.content,
    });

    const roleCodes = await getUserBusinessRoleCodes(req.authUser!.id, businessId);
    const signerRole = req.authUser!.isSuperAdmin ? 'SUPER_ADMIN' : roleCodes[0] ?? 'USER';

    const created = await db.transaction(async (tx) => {
      let profile: typeof signatureProfiles.$inferSelect | undefined;
      if (input.signatureProfileId) {
        [profile] = await tx
          .select()
          .from(signatureProfiles)
          .where(
            and(
              eq(signatureProfiles.id, input.signatureProfileId),
              eq(signatureProfiles.businessId, businessId),
              eq(signatureProfiles.isActive, true),
            ),
          )
          .limit(1);
        if (!profile) throw new Phase8Error(404, 'Signature profile not found.');
        if (profile.signatureKind !== input.signatureKind) {
          throw new Phase8Error(400, 'Selected signature profile type does not match the chosen signing method.');
        }
      }

      let verificationClass: string;
      let visualImageSnapshot: string | null = null;
      let publicKeyFingerprint: string | null = null;
      let cryptographicSignatureB64: string | null = null;

      if (input.signatureKind === 'VISUAL_IMAGE') {
        const rawImg = input.visualImageDataUrl ?? profile?.imageDataUrl ?? null;
        visualImageSnapshot = validateSafeImageDataUrl(rawImg);
        if (!visualImageSnapshot) {
          throw new Phase8Error(400, 'Provide a PNG/JPEG signature image or select a visual signature profile.');
        }
        // STRICT SRS p.13 RULE: never represent a visual signature image as cryptographic verification.
        verificationClass = 'VISUAL_ONLY_NOT_CRYPTOGRAPHIC';
      } else if (input.signatureKind === 'ELECTRONIC_APPROVAL') {
        verificationClass = 'AUTHENTICATED_ELECTRONIC_APPROVAL';
      } else {
        const pem = input.publicKeyPem ?? profile?.publicKeyPem ?? null;
        if (!pem || !input.cryptographicSignatureB64) {
          throw new Phase8Error(
            400,
            'Cryptographic signing requires a registered SPKI public key PEM and a detached signature over the SHA-256 digest.',
          );
        }
        const keyInfo = computePublicKeyFingerprint(pem);
        const check = verifyCryptographicSignature({
          publicKeyPem: keyInfo.normalizedPem,
          contentSha256,
          signatureB64: input.cryptographicSignatureB64,
        });
        if (!check.valid) {
          throw new Phase8Error(400, `Cryptographic signature verification failed: ${check.reason ?? 'signature mismatch'}.`);
        }
        verificationClass = 'CRYPTOGRAPHIC_ECDSA_VERIFIED';
        publicKeyFingerprint = keyInfo.fingerprint;
        cryptographicSignatureB64 = input.cryptographicSignatureB64.trim();
      }

      const [prevSig] = await tx
        .select({ chainHash: documentSignatures.chainHash })
        .from(documentSignatures)
        .where(
          and(
            eq(documentSignatures.businessId, businessId),
            eq(documentSignatures.entityType, input.entityType),
            eq(documentSignatures.entityId, input.entityId),
          ),
        )
        .orderBy(desc(documentSignatures.createdAt))
        .limit(1);

      const signedAt = new Date();
      const previousSignatureHash = prevSig?.chainHash ?? null;
      const chainHash = computeSignatureChainHash({
        contentSha256,
        signerEmail: req.authUser!.email,
        signedAtIso: signedAt.toISOString(),
        signatureKind: input.signatureKind,
        verificationClass,
        previousSignatureHash,
        cryptographicSignatureB64,
      });

      const signatureNumber = await nextDocumentNumber(tx, businessId, 'DOCUMENT_SIGNATURE', 'SIG-', 'Document Signature', {
        padding: 4,
        includeYear: true,
        resetFrequency: 'YEARLY',
      });

      const [sig] = await tx
        .insert(documentSignatures)
        .values({
          businessId,
          signatureNumber,
          entityType: input.entityType,
          entityId: input.entityId,
          entityReference: input.entityReference,
          documentVersion: input.documentVersion,
          signatureProfileId: profile?.id ?? null,
          signatureKind: input.signatureKind,
          verificationClass,
          signerUserId: req.authUser!.id,
          signerName: req.authUser!.fullName,
          signerEmail: req.authUser!.email,
          signerRole,
          signedAt,
          contentSha256,
          previousSignatureHash,
          chainHash,
          cryptographicSignatureB64,
          publicKeyFingerprint,
          visualImageSnapshot,
          reason: input.reason ?? null,
          ipAddress: req.ip ?? null,
          userAgent: req.get('user-agent') ?? null,
        })
        .returning();

      if (input.entityType === 'APPROVAL_REQUEST') {
        await tx.insert(approvalActions).values({
          businessId,
          requestId: input.entityId,
          stepOrder: 1,
          stepName: 'Signature Recorded',
          action: 'SIGNED',
          actorUserId: req.authUser!.id,
          actorName: req.authUser!.fullName,
          actorEmail: req.authUser!.email,
          comment: `Signed (${sig.verificationClass}) as ${sig.signatureNumber}.`,
        });
      }

      await createWorkflowNotificationTx(tx, {
        businessId,
        category: 'SIGNATURE',
        title: `Signed: ${input.entityReference}`,
        message: `${req.authUser!.fullName} recorded ${sig.signatureKind} (${sig.verificationClass}) as ${sig.signatureNumber}.`,
        entityType: input.entityType,
        entityId: input.entityId,
      });

      return sig;
    });

    await writeAuditLog({
      req,
      businessId,
      module: 'signatures',
      entityType: 'document_signature',
      entityId: created.id,
      action: 'SIGN',
      summary: `Recorded ${created.signatureKind} (${created.verificationClass}) on ${created.entityReference} (${created.signatureNumber}).`,
    });

    res.status(201).json({ signature: created });
  } catch (err) {
    handleError(res, err);
  }
});

router.get('/businesses/:businessId/signatures/verify/:entityType/:entityId', async (req: AuthRequest, res: Response) => {
  try {
    const businessId = paramStr(req, 'businessId');
    const entityType = paramStr(req, 'entityType');
    const entityId = paramStr(req, 'entityId');
    const authz = await authorizeBusinessPermission(req, res, businessId, 'documents.approvals_docs.view');
    if (!authz) return;

    const rows = await db
      .select({
        sig: documentSignatures,
        publicKeyPem: signatureProfiles.publicKeyPem,
      })
      .from(documentSignatures)
      .leftJoin(signatureProfiles, eq(signatureProfiles.id, documentSignatures.signatureProfileId))
      .where(
        and(
          eq(documentSignatures.businessId, businessId),
          eq(documentSignatures.entityType, entityType),
          eq(documentSignatures.entityId, entityId),
        ),
      )
      .orderBy(asc(documentSignatures.createdAt));

    const result = verifySignatureChain(
      rows.map((r) => ({
        ...r.sig,
        publicKeyPem: r.publicKeyPem,
      })),
    );

    res.json({ verification: result, signatures: rows.map((r) => r.sig) });
  } catch (err) {
    handleError(res, err);
  }
});

// =============================================================================
// 7. CUSTOMER & SUPPLIER PORTAL ACCOUNTS, REQUESTS & SCOPED WORKSPACES
// =============================================================================
router.get('/businesses/:businessId/portals/accounts', async (req: AuthRequest, res: Response) => {
  try {
    const businessId = paramStr(req, 'businessId');
    const authz = await authorizeBusinessPermission(req, res, businessId, 'documents.approvals_docs.view');
    if (!authz) return;

    const portalType = queryStr(req, 'portalType');
    const rows = await db
      .select({
        account: portalAccounts,
        contactCode: contacts.code,
        contactName: contacts.name,
        contactType: contacts.contactType,
      })
      .from(portalAccounts)
      .innerJoin(contacts, eq(contacts.id, portalAccounts.contactId))
      .where(
        and(
          eq(portalAccounts.businessId, businessId),
          portalType ? eq(portalAccounts.portalType, portalType) : undefined,
        ),
      )
      .orderBy(desc(portalAccounts.createdAt));

    res.json({
      accounts: rows.map((r) => ({
        id: r.account.id,
        businessId: r.account.businessId,
        contactId: r.account.contactId,
        portalType: r.account.portalType,
        email: r.account.email,
        displayName: r.account.displayName,
        status: r.account.status,
        lastAccessAt: r.account.lastAccessAt,
        inviteExpiresAt: r.account.inviteExpiresAt,
        notes: r.account.notes,
        createdAt: r.account.createdAt,
        contactCode: r.contactCode,
        contactName: r.contactName,
        contactType: r.contactType,
      })),
    });
  } catch (err) {
    handleError(res, err);
  }
});

router.post('/businesses/:businessId/portals/accounts', async (req: AuthRequest, res: Response) => {
  try {
    const businessId = paramStr(req, 'businessId');
    const authz = await authorizeBusinessPermission(req, res, businessId, 'documents.approvals_docs.create');
    if (!authz) return;

    const input = z
      .object({
        contactId: z.string().uuid(),
        portalType: z.enum(['CUSTOMER', 'SUPPLIER']),
        email: z.string().trim().email().max(160),
        displayName: z.string().trim().min(2).max(160),
        notes: optRichText,
        activateImmediately: z.boolean().optional().default(true),
      })
      .parse(req.body);

    const [contact] = await db
      .select()
      .from(contacts)
      .where(and(eq(contacts.id, input.contactId), eq(contacts.businessId, businessId)))
      .limit(1);
    if (!contact) throw new Phase8Error(404, 'Contact not found in this business.');
    if (input.portalType === 'CUSTOMER' && !['CUSTOMER', 'BOTH'].includes(contact.contactType)) {
      throw new Phase8Error(400, 'Selected contact is not classified as a Customer.');
    }
    if (input.portalType === 'SUPPLIER' && !['SUPPLIER', 'BOTH'].includes(contact.contactType)) {
      throw new Phase8Error(400, 'Selected contact is not classified as a Supplier.');
    }

    const { rawToken, tokenHash } = generatePortalInviteToken();
    const inviteExpiresAt = new Date(Date.now() + 7 * 24 * 3600 * 1000);

    const [created] = await db
      .insert(portalAccounts)
      .values({
        businessId,
        contactId: input.contactId,
        portalType: input.portalType,
        email: input.email.toLowerCase(),
        displayName: input.displayName,
        inviteTokenHash: tokenHash,
        inviteExpiresAt,
        status: input.activateImmediately ? 'ACTIVE' : 'PENDING_APPROVAL',
        approvedBy: input.activateImmediately ? req.authUser!.id : null,
        approvedAt: input.activateImmediately ? new Date() : null,
        notes: input.notes ?? null,
        createdBy: req.authUser!.id,
      })
      .returning();

    await writeAuditLog({
      req,
      businessId,
      module: 'portals',
      entityType: 'portal_account',
      entityId: created.id,
      action: 'CREATE',
      summary: `Registered ${created.portalType} portal account for ${created.displayName} (${created.email}).`,
    });

    res.status(201).json({
      account: {
        id: created.id,
        contactId: created.contactId,
        portalType: created.portalType,
        email: created.email,
        displayName: created.displayName,
        status: created.status,
        inviteExpiresAt: created.inviteExpiresAt,
      },
      oneTimeInviteToken: rawToken,
    });
  } catch (err) {
    handleError(res, err);
  }
});

router.post('/businesses/:businessId/portals/accounts/:id/status', async (req: AuthRequest, res: Response) => {
  try {
    const businessId = paramStr(req, 'businessId');
    const id = paramStr(req, 'id');
    const authz = await authorizeBusinessPermission(req, res, businessId, 'documents.approvals_docs.approve');
    if (!authz) return;

    const input = z.object({ status: z.enum(['ACTIVE', 'SUSPENDED', 'REVOKED']) }).parse(req.body);

    const [updated] = await db
      .update(portalAccounts)
      .set({
        status: input.status,
        approvedBy: input.status === 'ACTIVE' ? req.authUser!.id : undefined,
        approvedAt: input.status === 'ACTIVE' ? new Date() : undefined,
        updatedAt: new Date(),
      })
      .where(and(eq(portalAccounts.id, id), eq(portalAccounts.businessId, businessId)))
      .returning();

    if (!updated) {
      res.status(404).json({ error: 'Portal account not found.' });
      return;
    }

    await writeAuditLog({
      req,
      businessId,
      module: 'portals',
      entityType: 'portal_account',
      entityId: updated.id,
      action: 'UPDATE',
      summary: `Changed portal account ${updated.email} status to ${updated.status}.`,
    });

    res.json({ account: updated });
  } catch (err) {
    handleError(res, err);
  }
});

router.get('/businesses/:businessId/portals/requests', async (req: AuthRequest, res: Response) => {
  try {
    const businessId = paramStr(req, 'businessId');
    const authz = await authorizeBusinessPermission(req, res, businessId, 'documents.approvals_docs.view');
    if (!authz) return;

    const portalType = queryStr(req, 'portalType');
    const statusFilter = queryStr(req, 'status');
    const contactId = queryStr(req, 'contactId');

    const rows = await db
      .select({
        request: portalRequests,
        contactCode: contacts.code,
        contactName: contacts.name,
      })
      .from(portalRequests)
      .innerJoin(contacts, eq(contacts.id, portalRequests.contactId))
      .where(
        and(
          eq(portalRequests.businessId, businessId),
          portalType ? eq(portalRequests.portalType, portalType) : undefined,
          statusFilter ? eq(portalRequests.status, statusFilter) : undefined,
          contactId ? eq(portalRequests.contactId, contactId) : undefined,
        ),
      )
      .orderBy(desc(portalRequests.createdAt));

    res.json({
      requests: rows.map((r) => ({ ...r.request, contactCode: r.contactCode, contactName: r.contactName })),
    });
  } catch (err) {
    handleError(res, err);
  }
});

router.post('/businesses/:businessId/portals/requests', async (req: AuthRequest, res: Response) => {
  try {
    const businessId = paramStr(req, 'businessId');
    const authz = await authorizeBusinessPermission(req, res, businessId, 'documents.approvals_docs.create');
    if (!authz) return;

    const input = z
      .object({
        portalType: z.enum(['CUSTOMER', 'SUPPLIER']),
        contactId: z.string().uuid(),
        portalAccountId: z.string().uuid().optional().nullable(),
        requestType: z.enum([
          'ENQUIRY',
          'SERVICE_REQUEST',
          'QUOTE_FEEDBACK',
          'DELIVERY_NOTICE',
          'INVOICE_SUBMISSION',
          'DOCUMENT_SUBMISSION',
          'SUPPORT',
        ]),
        subject: z.string().trim().min(3).max(200),
        bodyHtml: reqRichText,
        referenceNumber: z.string().trim().max(100).optional().nullable(),
        amount: numLike.optional().nullable(),
        expectedDate: dateSchema.optional().nullable(),
      })
      .parse(req.body);

    const created = await db.transaction(async (tx) => {
      const requestNumber = await nextDocumentNumber(tx, businessId, 'PORTAL_REQUEST', 'PRQ-', 'Portal Request', {
        padding: 4,
        includeYear: true,
        resetFrequency: 'YEARLY',
      });

      const [row] = await tx
        .insert(portalRequests)
        .values({
          businessId,
          requestNumber,
          portalType: input.portalType,
          contactId: input.contactId,
          portalAccountId: input.portalAccountId ?? null,
          requestType: input.requestType,
          subject: input.subject,
          bodyHtml: input.bodyHtml,
          referenceNumber: input.referenceNumber ?? null,
          amount: input.amount != null && String(input.amount).trim() !== '' ? new Decimal(input.amount).toFixed(4) : null,
          expectedDate: input.expectedDate ?? null,
          status: 'OPEN',
        })
        .returning();

      await createWorkflowNotificationTx(tx, {
        businessId,
        category: 'PORTAL_ENQUIRY',
        title: `${input.portalType} portal: ${requestNumber}`,
        message: `${input.requestType.replace('_', ' ')} — ${input.subject}`,
        entityType: 'PORTAL_REQUEST',
        entityId: row.id,
      });

      return row;
    });

    await writeAuditLog({
      req,
      businessId,
      module: 'portals',
      entityType: 'portal_request',
      entityId: created.id,
      action: 'CREATE',
      summary: `Submitted ${created.portalType} portal request ${created.requestNumber}: ${created.subject}.`,
    });

    res.status(201).json({ request: created });
  } catch (err) {
    handleError(res, err);
  }
});

router.post('/businesses/:businessId/portals/requests/:id/respond', async (req: AuthRequest, res: Response) => {
  try {
    const businessId = paramStr(req, 'businessId');
    const id = paramStr(req, 'id');
    const authz = await authorizeBusinessPermission(req, res, businessId, 'documents.approvals_docs.edit');
    if (!authz) return;

    const input = z
      .object({
        status: z.enum(['IN_REVIEW', 'RESPONDED', 'RESOLVED', 'CLOSED']),
        staffResponseHtml: optRichText,
      })
      .parse(req.body);

    const [updated] = await db
      .update(portalRequests)
      .set({
        status: input.status,
        staffResponseHtml: input.staffResponseHtml ?? undefined,
        respondedBy: req.authUser!.id,
        respondedAt: new Date(),
        updatedAt: new Date(),
      })
      .where(and(eq(portalRequests.id, id), eq(portalRequests.businessId, businessId)))
      .returning();

    if (!updated) {
      res.status(404).json({ error: 'Portal request not found.' });
      return;
    }

    res.json({ request: updated });
  } catch (err) {
    handleError(res, err);
  }
});

// Scoped Customer Portal Workspace
router.get('/businesses/:businessId/portals/customer/:contactId/workspace', async (req: AuthRequest, res: Response) => {
  try {
    const businessId = paramStr(req, 'businessId');
    const contactId = paramStr(req, 'contactId');
    const authz = await authorizeBusinessPermission(req, res, businessId, 'documents.approvals_docs.view');
    if (!authz) return;

    const [customer] = await db
      .select()
      .from(contacts)
      .where(and(eq(contacts.id, contactId), eq(contacts.businessId, businessId)))
      .limit(1);
    if (!customer) {
      res.status(404).json({ error: 'Customer not found.' });
      return;
    }

    const [quotes, orders, invoices, payments, requests, sharedDocs] = await Promise.all([
      db
        .select()
        .from(salesQuotations)
        .where(and(eq(salesQuotations.businessId, businessId), eq(salesQuotations.customerId, contactId)))
        .orderBy(desc(salesQuotations.createdAt)),
      db
        .select()
        .from(salesOrders)
        .where(and(eq(salesOrders.businessId, businessId), eq(salesOrders.customerId, contactId)))
        .orderBy(desc(salesOrders.createdAt)),
      db
        .select()
        .from(salesInvoices)
        .where(and(eq(salesInvoices.businessId, businessId), eq(salesInvoices.customerId, contactId)))
        .orderBy(desc(salesInvoices.createdAt)),
      db
        .select()
        .from(customerPayments)
        .where(and(eq(customerPayments.businessId, businessId), eq(customerPayments.customerId, contactId)))
        .orderBy(desc(customerPayments.postedAt)),
      db
        .select()
        .from(portalRequests)
        .where(
          and(
            eq(portalRequests.businessId, businessId),
            eq(portalRequests.contactId, contactId),
            eq(portalRequests.portalType, 'CUSTOMER'),
          ),
        )
        .orderBy(desc(portalRequests.createdAt)),
      db
        .select({
          id: documents.id,
          documentNumber: documents.documentNumber,
          title: documents.title,
          category: documents.category,
          currentVersion: documents.currentVersion,
          updatedAt: documents.updatedAt,
        })
        .from(documents)
        .where(and(eq(documents.businessId, businessId), eq(documents.accessLevel, 'STANDARD'), eq(documents.status, 'ACTIVE')))
        .orderBy(desc(documents.updatedAt))
        .limit(20),
    ]);

    const totalInvoiced = invoices.reduce((acc, inv) => acc.plus(inv.totalAmount), new Decimal(0));
    const totalPaid = payments.reduce((acc, p) => acc.plus(p.amount), new Decimal(0));
    const totalBalance = invoices.reduce((acc, inv) => acc.plus(inv.balanceDue), new Decimal(0));

    res.json({
      customer,
      statementSummary: {
        totalInvoiced: totalInvoiced.toFixed(4),
        totalPaid: totalPaid.toFixed(4),
        balanceDue: totalBalance.toFixed(4),
      },
      quotations: quotes,
      orders,
      invoices,
      payments,
      requests,
      documents: sharedDocs,
    });
  } catch (err) {
    handleError(res, err);
  }
});

// Scoped Supplier Portal Workspace
router.get('/businesses/:businessId/portals/supplier/:contactId/workspace', async (req: AuthRequest, res: Response) => {
  try {
    const businessId = paramStr(req, 'businessId');
    const contactId = paramStr(req, 'contactId');
    const authz = await authorizeBusinessPermission(req, res, businessId, 'documents.approvals_docs.view');
    if (!authz) return;

    const [supplier] = await db
      .select()
      .from(contacts)
      .where(and(eq(contacts.id, contactId), eq(contacts.businessId, businessId)))
      .limit(1);
    if (!supplier) {
      res.status(404).json({ error: 'Supplier not found.' });
      return;
    }

    const [invitedRfqs, quotes, pos, invoices, payments, bankAccounts, bankChangeReqs, requests] = await Promise.all([
      db
        .select({
          rfq: rfqs,
          inviteStatus: rfqSuppliers.status,
        })
        .from(rfqSuppliers)
        .innerJoin(rfqs, eq(rfqs.id, rfqSuppliers.rfqId))
        .where(and(eq(rfqSuppliers.businessId, businessId), eq(rfqSuppliers.supplierId, contactId)))
        .orderBy(desc(rfqs.createdAt)),
      db
        .select()
        .from(supplierQuotations)
        .where(and(eq(supplierQuotations.businessId, businessId), eq(supplierQuotations.supplierId, contactId)))
        .orderBy(desc(supplierQuotations.createdAt)),
      db
        .select()
        .from(purchaseOrders)
        .where(and(eq(purchaseOrders.businessId, businessId), eq(purchaseOrders.supplierId, contactId)))
        .orderBy(desc(purchaseOrders.createdAt)),
      db
        .select()
        .from(supplierInvoices)
        .where(and(eq(supplierInvoices.businessId, businessId), eq(supplierInvoices.supplierId, contactId)))
        .orderBy(desc(supplierInvoices.createdAt)),
      db
        .select()
        .from(supplierPayments)
        .where(and(eq(supplierPayments.businessId, businessId), eq(supplierPayments.supplierId, contactId)))
        .orderBy(desc(supplierPayments.postedAt)),
      db
        .select()
        .from(supplierBankAccounts)
        .where(and(eq(supplierBankAccounts.businessId, businessId), eq(supplierBankAccounts.supplierId, contactId)))
        .limit(1),
      db
        .select()
        .from(supplierBankChangeRequests)
        .where(and(eq(supplierBankChangeRequests.businessId, businessId), eq(supplierBankChangeRequests.supplierId, contactId)))
        .orderBy(desc(supplierBankChangeRequests.createdAt)),
      db
        .select()
        .from(portalRequests)
        .where(
          and(
            eq(portalRequests.businessId, businessId),
            eq(portalRequests.contactId, contactId),
            eq(portalRequests.portalType, 'SUPPLIER'),
          ),
        )
        .orderBy(desc(portalRequests.createdAt)),
    ]);

    const totalPayable = invoices.reduce((acc, inv) => acc.plus(inv.balanceDue), new Decimal(0));
    const totalPaid = payments.reduce((acc, p) => acc.plus(p.amount), new Decimal(0));

    res.json({
      supplier,
      payableSummary: {
        totalPayable: totalPayable.toFixed(4),
        totalPaid: totalPaid.toFixed(4),
      },
      rfqs: invitedRfqs.map((r) => ({ ...r.rfq, inviteStatus: r.inviteStatus })),
      quotations: quotes,
      purchaseOrders: pos,
      invoices,
      payments,
      verifiedBankAccount: bankAccounts[0] ?? null,
      bankChangeRequests: bankChangeReqs,
      requests,
    });
  } catch (err) {
    handleError(res, err);
  }
});

// =============================================================================
// 8. AUTHORIZATION-GATED SUPPLIER BANK CHANGE REQUESTS (SRS p.13)
// =============================================================================
router.get('/businesses/:businessId/portals/bank-changes', async (req: AuthRequest, res: Response) => {
  try {
    const businessId = paramStr(req, 'businessId');
    const authz = await authorizeBusinessPermission(req, res, businessId, 'documents.approvals_docs.view');
    if (!authz) return;

    const rows = await db
      .select({
        change: supplierBankChangeRequests,
        supplierCode: contacts.code,
        supplierName: contacts.name,
      })
      .from(supplierBankChangeRequests)
      .innerJoin(contacts, eq(contacts.id, supplierBankChangeRequests.supplierId))
      .where(eq(supplierBankChangeRequests.businessId, businessId))
      .orderBy(desc(supplierBankChangeRequests.createdAt));

    res.json({
      requests: rows.map((r) => ({ ...r.change, supplierCode: r.supplierCode, supplierName: r.supplierName })),
    });
  } catch (err) {
    handleError(res, err);
  }
});

router.post('/businesses/:businessId/portals/bank-changes', async (req: AuthRequest, res: Response) => {
  try {
    const businessId = paramStr(req, 'businessId');
    const authz = await authorizeBusinessPermission(req, res, businessId, 'documents.approvals_docs.create');
    if (!authz) return;

    const input = z
      .object({
        supplierId: z.string().uuid(),
        portalAccountId: z.string().uuid().optional().nullable(),
        bankName: z.string().trim().min(2).max(120),
        accountName: z.string().trim().min(2).max(160),
        accountNumber: z.string().trim().min(4).max(64),
        branchName: z.string().trim().max(120).optional().nullable(),
        swiftCode: z.string().trim().max(32).optional().nullable(),
        mobileMoneyProvider: z.string().trim().max(60).optional().nullable(),
        mobileMoneyNumber: z.string().trim().max(40).optional().nullable(),
        reason: reqRichText,
      })
      .parse(req.body);

    const [supplier] = await db
      .select()
      .from(contacts)
      .where(and(eq(contacts.id, input.supplierId), eq(contacts.businessId, businessId)))
      .limit(1);
    if (!supplier) throw new Phase8Error(404, 'Supplier not found.');

    await ensurePhase8Defaults(businessId);

    const created = await db.transaction(async (tx) => {
      const requestNumber = await nextDocumentNumber(
        tx,
        businessId,
        'SUPPLIER_BANK_CHANGE',
        'SBC-',
        'Supplier Bank Change',
        { padding: 4, includeYear: true, resetFrequency: 'YEARLY' },
      );

      // Link to approval workflow if active
      const [wf] = await tx
        .select()
        .from(approvalWorkflows)
        .where(
          and(
            eq(approvalWorkflows.businessId, businessId),
            eq(approvalWorkflows.entityType, 'SUPPLIER_BANK_CHANGE'),
            eq(approvalWorkflows.isActive, true),
          ),
        )
        .limit(1);

      let approvalRequestId: string | null = null;
      if (wf) {
        const apprNum = await nextDocumentNumber(tx, businessId, 'APPROVAL_REQUEST', 'APR-', 'Approval Request', {
          padding: 4,
          includeYear: true,
          resetFrequency: 'YEARLY',
        });
        const [apr] = await tx
          .insert(approvalRequests)
          .values({
            businessId,
            requestNumber: apprNum,
            workflowId: wf.id,
            entityType: 'SUPPLIER_BANK_CHANGE',
            entityId: supplier.id,
            entityReference: requestNumber,
            title: `Bank detail change for ${supplier.name}`,
            description: input.reason,
            amount: '0.0000',
            currentStepOrder: 1,
            totalSteps: 2,
            status: 'PENDING',
            priority: 'HIGH',
            requestedBy: req.authUser!.id,
            requestedByEmail: req.authUser!.email,
          })
          .returning();
        approvalRequestId = apr.id;
      }

      const [change] = await tx
        .insert(supplierBankChangeRequests)
        .values({
          businessId,
          requestNumber,
          supplierId: input.supplierId,
          portalAccountId: input.portalAccountId ?? null,
          bankName: input.bankName,
          accountName: input.accountName,
          accountNumber: input.accountNumber,
          branchName: input.branchName ?? null,
          swiftCode: input.swiftCode ?? null,
          mobileMoneyProvider: input.mobileMoneyProvider ?? null,
          mobileMoneyNumber: input.mobileMoneyNumber ?? null,
          reason: input.reason,
          status: 'PENDING_VERIFICATION',
          requestedByUserId: req.authUser!.id,
          requestedByEmail: req.authUser!.email,
          approvalRequestId,
        })
        .returning();

      await createWorkflowNotificationTx(tx, {
        businessId,
        category: 'BANK_CHANGE',
        title: `Verification required: ${requestNumber}`,
        message: `Bank details change requested for ${supplier.name} (${input.bankName} · ${input.accountNumber.slice(-4).padStart(input.accountNumber.length, '•')}). Independent verification and authorization required.`,
        entityType: 'SUPPLIER_BANK_CHANGE',
        entityId: change.id,
      });

      return change;
    });

    await writeAuditLog({
      req,
      businessId,
      module: 'portals',
      entityType: 'supplier_bank_change',
      entityId: created.id,
      action: 'CREATE',
      summary: `Submitted supplier bank detail change request ${created.requestNumber} for ${supplier.name} (pending verification & authorization).`,
    });

    res.status(201).json({ request: created });
  } catch (err) {
    handleError(res, err);
  }
});

router.post('/businesses/:businessId/portals/bank-changes/:id/verify', async (req: AuthRequest, res: Response) => {
  try {
    const businessId = paramStr(req, 'businessId');
    const id = paramStr(req, 'id');
    const authz = await authorizeBusinessPermission(req, res, businessId, 'documents.approvals_docs.approve');
    if (!authz) return;

    const input = z.object({ verificationNotes: optRichText }).parse(req.body);

    const updated = await db.transaction(async (tx) => {
      const [row] = await tx
        .select()
        .from(supplierBankChangeRequests)
        .where(and(eq(supplierBankChangeRequests.id, id), eq(supplierBankChangeRequests.businessId, businessId)))
        .limit(1);
      if (!row) throw new Phase8Error(404, 'Bank change request not found.');
      if (row.status !== 'PENDING_VERIFICATION') {
        throw new Phase8Error(400, `Cannot verify a request in ${row.status} status.`);
      }

      const [settings] = await tx
        .select({ enforceMakerChecker: businessSettings.enforceMakerChecker })
        .from(businessSettings)
        .where(eq(businessSettings.businessId, businessId))
        .limit(1);
      if (settings?.enforceMakerChecker && !req.authUser!.isSuperAdmin && row.requestedByUserId === req.authUser!.id) {
        throw new Phase8Error(403, 'Independent verifier required: requester cannot verify their own bank change request.');
      }

      const [resRow] = await tx
        .update(supplierBankChangeRequests)
        .set({
          status: 'VERIFIED',
          verifiedByUserId: req.authUser!.id,
          verifiedAt: new Date(),
          verificationNotes: input.verificationNotes ?? 'Verified via supplier confirmation.',
          updatedAt: new Date(),
        })
        .where(eq(supplierBankChangeRequests.id, id))
        .returning();

      if (row.approvalRequestId) {
        await tx
          .update(approvalRequests)
          .set({ currentStepOrder: 2, updatedAt: new Date() })
          .where(eq(approvalRequests.id, row.approvalRequestId));
        await tx.insert(approvalActions).values({
          businessId,
          requestId: row.approvalRequestId,
          stepOrder: 1,
          stepName: 'Treasury Call-Back Verification',
          action: 'APPROVED',
          actorUserId: req.authUser!.id,
          actorName: req.authUser!.fullName,
          actorEmail: req.authUser!.email,
          comment: input.verificationNotes ?? 'Bank details verified.',
        });
      }

      await createWorkflowNotificationTx(tx, {
        businessId,
        category: 'BANK_CHANGE',
        title: `Authorization needed: ${row.requestNumber}`,
        message: `Bank change ${row.requestNumber} has been verified and now awaits final management authorization.`,
        entityType: 'SUPPLIER_BANK_CHANGE',
        entityId: row.id,
      });

      return resRow;
    });

    await writeAuditLog({
      req,
      businessId,
      module: 'portals',
      entityType: 'supplier_bank_change',
      entityId: updated.id,
      action: 'UPDATE',
      summary: `Verified supplier bank detail change ${updated.requestNumber}.`,
    });

    res.json({ request: updated });
  } catch (err) {
    handleError(res, err);
  }
});

router.post('/businesses/:businessId/portals/bank-changes/:id/authorize', async (req: AuthRequest, res: Response) => {
  try {
    const businessId = paramStr(req, 'businessId');
    const id = paramStr(req, 'id');
    const authz = await authorizeBusinessPermission(req, res, businessId, 'documents.approvals_docs.approve');
    if (!authz) return;

    const input = z
      .object({
        decision: z.enum(['APPROVE', 'REJECT']),
        notes: optRichText,
      })
      .parse(req.body);

    const updated = await db.transaction(async (tx) => {
      const [row] = await tx
        .select()
        .from(supplierBankChangeRequests)
        .where(and(eq(supplierBankChangeRequests.id, id), eq(supplierBankChangeRequests.businessId, businessId)))
        .limit(1);
      if (!row) throw new Phase8Error(404, 'Bank change request not found.');
      if (input.decision === 'APPROVE' && row.status !== 'VERIFIED') {
        throw new Phase8Error(400, 'Bank change request must pass verification before final authorization.');
      }
      if (input.decision === 'REJECT' && !['PENDING_VERIFICATION', 'VERIFIED'].includes(row.status)) {
        throw new Phase8Error(400, `Cannot reject a request in ${row.status} status.`);
      }

      const [settings] = await tx
        .select({ enforceMakerChecker: businessSettings.enforceMakerChecker })
        .from(businessSettings)
        .where(eq(businessSettings.businessId, businessId))
        .limit(1);

      if (
        input.decision === 'APPROVE' &&
        settings?.enforceMakerChecker &&
        !req.authUser!.isSuperAdmin &&
        row.verifiedByUserId === req.authUser!.id
      ) {
        throw new Phase8Error(403, 'Dual-control policy requires a different authorizer from the verifier.');
      }

      if (input.decision === 'REJECT') {
        const [rejected] = await tx
          .update(supplierBankChangeRequests)
          .set({
            status: 'REJECTED',
            approvedByUserId: req.authUser!.id,
            approvedAt: new Date(),
            rejectionReason: input.notes ?? 'Rejected during authorization.',
            updatedAt: new Date(),
          })
          .where(eq(supplierBankChangeRequests.id, id))
          .returning();

        if (row.approvalRequestId) {
          await tx
            .update(approvalRequests)
            .set({ status: 'REJECTED', completedAt: new Date(), updatedAt: new Date() })
            .where(eq(approvalRequests.id, row.approvalRequestId));
        }
        return rejected;
      }

      const [approved] = await tx
        .update(supplierBankChangeRequests)
        .set({
          status: 'APPROVED',
          approvedByUserId: req.authUser!.id,
          approvedAt: new Date(),
          approvalNotes: input.notes ?? 'Authorized.',
          updatedAt: new Date(),
        })
        .where(eq(supplierBankChangeRequests.id, id))
        .returning();

      // Upsert authoritative supplier bank account record ONLY after verification + authorization
      await tx
        .insert(supplierBankAccounts)
        .values({
          businessId,
          supplierId: row.supplierId,
          bankName: row.bankName,
          accountName: row.accountName,
          accountNumber: row.accountNumber,
          branchName: row.branchName,
          swiftCode: row.swiftCode,
          mobileMoneyProvider: row.mobileMoneyProvider,
          mobileMoneyNumber: row.mobileMoneyNumber,
          lastChangeRequestId: row.id,
          verifiedAt: row.verifiedAt,
          authorizedByUserId: req.authUser!.id,
          updatedAt: new Date(),
        })
        .onConflictDoUpdate({
          target: [supplierBankAccounts.businessId, supplierBankAccounts.supplierId],
          set: {
            bankName: row.bankName,
            accountName: row.accountName,
            accountNumber: row.accountNumber,
            branchName: row.branchName,
            swiftCode: row.swiftCode,
            mobileMoneyProvider: row.mobileMoneyProvider,
            mobileMoneyNumber: row.mobileMoneyNumber,
            lastChangeRequestId: row.id,
            verifiedAt: row.verifiedAt,
            authorizedByUserId: req.authUser!.id,
            updatedAt: new Date(),
          },
        });

      if (row.approvalRequestId) {
        await tx
          .update(approvalRequests)
          .set({ status: 'APPROVED', completedAt: new Date(), updatedAt: new Date() })
          .where(eq(approvalRequests.id, row.approvalRequestId));
        await tx.insert(approvalActions).values({
          businessId,
          requestId: row.approvalRequestId,
          stepOrder: 2,
          stepName: 'Authorized Bank Update Approval',
          action: 'APPROVED',
          actorUserId: req.authUser!.id,
          actorName: req.authUser!.fullName,
          actorEmail: req.authUser!.email,
          comment: input.notes ?? 'Authorized and applied to supplier bank master.',
        });
      }

      return approved;
    });

    await writeAuditLog({
      req,
      businessId,
      module: 'portals',
      entityType: 'supplier_bank_change',
      entityId: updated.id,
      action: input.decision === 'APPROVE' ? 'APPROVE' : 'REJECT',
      summary: `${input.decision} supplier bank change ${updated.requestNumber} -> ${updated.status}.`,
    });

    res.json({ request: updated });
  } catch (err) {
    handleError(res, err);
  }
});

export default router;
