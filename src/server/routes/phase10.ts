import { Router, type NextFunction, type Response } from 'express';
import { z } from 'zod';
import { and, desc, eq } from 'drizzle-orm';
import { db } from '../../db/index.ts';
import {
  backupVerifications,
  biSavedViews,
  performanceBenchmarks,
  securityAuditRuns,
} from '../../db/schema.ts';
import {
  authorizeBusinessPermission as authorizeBizPerm,
  requireAuth,
  type AuthRequest,
} from '../../middleware/auth.ts';
import { writeAuditLog as baseWriteAuditLog, type AuditEntryInput } from '../audit.ts';
import { nextDocumentNumber } from '../services/sequence.ts';
import {
  buildSafeBusinessBackupEnvelope,
  computeExecutiveBiReport,
  computePayloadChecksum,
  computeProductionReadiness,
  measureDbPerformanceSnapshot,
  Phase10Error,
  runSecurityAndIntegrityAudit,
  verifyBackupEnvelopeIntegrity,
} from '../services/phase10-engine.ts';
import { buildFullCodeAndDatabaseZip } from '../services/package-archive.ts';

function paramStr(req: { params: Record<string, string | string[] | undefined> }, key: string): string {
  const val = req.params[key];
  return Array.isArray(val) ? val[0] ?? '' : val ?? '';
}

function authorizeBusinessPermission(permissionCode: string) {
  return async (req: AuthRequest, res: Response, next: NextFunction): Promise<void> => {
    const businessId = paramStr(req, 'businessId');
    const authz = await authorizeBizPerm(req, res, businessId, permissionCode);
    if (!authz.ok) return;
    next();
  };
}

async function writeAuditLog(
  entry: Omit<AuditEntryInput, 'userId' | 'userEmail' | 'ipAddress' | 'userAgent'> & { req: AuthRequest },
) {
  const { req, ...rest } = entry;
  await baseWriteAuditLog({
    ...rest,
    userId: req.authUser?.id ?? null,
    userEmail: req.authUser?.email ?? null,
    ipAddress: req.ip ?? null,
    userAgent: req.get('user-agent') ?? null,
  });
}

function handleError(res: Response, err: unknown) {
  if (err instanceof Phase10Error) {
    res.status(err.status).json({ error: err.message });
    return;
  }
  if (err instanceof z.ZodError) {
    res.status(400).json({ error: err.issues[0]?.message || 'Validation error.', issues: err.issues });
    return;
  }
  const pgCode =
    (err as { code?: string; cause?: { code?: string } })?.code ??
    (err as { cause?: { code?: string } })?.cause?.code;
  if (pgCode === '22P02') {
    res.status(400).json({ error: 'Invalid identifier format.' });
    return;
  }
  console.error('Phase 10 route error:', err);
  res.status(500).json({ error: 'Unexpected server error.' });
}

const router = Router();
router.use(requireAuth);

// -----------------------------------------------------------------------------
// 1. EXECUTIVE BI ANALYTICS & SAVED VIEWS
// -----------------------------------------------------------------------------

router.get(
  '/businesses/:businessId/bi/executive',
  authorizeBusinessPermission('accounting.ledger.view'),
  async (req: AuthRequest, res) => {
    try {
      const businessId = paramStr(req, 'businessId');
      const days = Number(req.query['days'] ?? 90);
      const branchIdRaw = req.query['branchId'];
      const branchId =
        typeof branchIdRaw === 'string' && branchIdRaw.trim().length > 0 ? branchIdRaw.trim() : null;

      const report = await computeExecutiveBiReport({
        businessId,
        days: Number.isFinite(days) ? days : 90,
        branchId,
      });

      res.json(report);
    } catch (err) {
      handleError(res, err);
    }
  },
);

router.get(
  '/businesses/:businessId/bi/saved-views',
  authorizeBusinessPermission('accounting.ledger.view'),
  async (req: AuthRequest, res) => {
    try {
      const businessId = paramStr(req, 'businessId');
      const rows = await db
        .select()
        .from(biSavedViews)
        .where(eq(biSavedViews.businessId, businessId))
        .orderBy(desc(biSavedViews.createdAt));
      res.json({ savedViews: rows });
    } catch (err) {
      handleError(res, err);
    }
  },
);

router.post(
  '/businesses/:businessId/bi/saved-views',
  authorizeBusinessPermission('accounting.ledger.view'),
  async (req: AuthRequest, res) => {
    try {
      const businessId = paramStr(req, 'businessId');
      const body = z
        .object({
          name: z.string().trim().min(2).max(100),
          reportType: z
            .enum(['EXECUTIVE_SUMMARY', 'BRANCH_COMPARISON', 'INVENTORY_RISK', 'AR_AP_EXPOSURE'])
            .default('EXECUTIVE_SUMMARY'),
          dateRangeDays: z.number().int().min(7).max(730).default(90),
          branchId: z.string().uuid().optional().nullable(),
        })
        .parse(req.body);

      const [created] = await db
        .insert(biSavedViews)
        .values({
          businessId,
          name: body.name,
          reportType: body.reportType,
          dateRangeDays: body.dateRangeDays,
          branchId: body.branchId ?? null,
          filtersJson: { days: body.dateRangeDays, branchId: body.branchId ?? null },
          createdBy: req.authUser?.id ?? null,
        })
        .returning();

      res.status(201).json({ savedView: created });
    } catch (err) {
      handleError(res, err);
    }
  },
);

router.delete(
  '/businesses/:businessId/bi/saved-views/:id',
  authorizeBusinessPermission('accounting.ledger.view'),
  async (req: AuthRequest, res) => {
    try {
      const businessId = paramStr(req, 'businessId');
      const id = paramStr(req, 'id');
      await db
        .delete(biSavedViews)
        .where(and(eq(biSavedViews.id, id), eq(biSavedViews.businessId, businessId)));
      res.json({ ok: true });
    } catch (err) {
      handleError(res, err);
    }
  },
);

// -----------------------------------------------------------------------------
// 2. AUTOMATED SECURITY & LEDGER INTEGRITY AUDIT
// -----------------------------------------------------------------------------

router.get(
  '/businesses/:businessId/security-audit/runs',
  authorizeBusinessPermission('foundation.audit.view'),
  async (req: AuthRequest, res) => {
    try {
      const businessId = paramStr(req, 'businessId');
      const runs = await db
        .select()
        .from(securityAuditRuns)
        .where(eq(securityAuditRuns.businessId, businessId))
        .orderBy(desc(securityAuditRuns.createdAt))
        .limit(30);
      res.json({ runs });
    } catch (err) {
      handleError(res, err);
    }
  },
);

router.post(
  '/businesses/:businessId/security-audit/run',
  authorizeBusinessPermission('foundation.audit.view'),
  async (req: AuthRequest, res) => {
    try {
      const businessId = paramStr(req, 'businessId');
      const result = await runSecurityAndIntegrityAudit(businessId);

      const saved = await db.transaction(async (tx) => {
        const auditNumber = await nextDocumentNumber(tx, businessId, 'SECURITY_AUDIT', 'SEC-', 'Security Audit Run', {
          padding: 4,
        });
        const [inserted] = await tx
          .insert(securityAuditRuns)
          .values({
            businessId,
            auditNumber,
            overallStatus: result.overallStatus,
            checksTotal: result.checksTotal,
            checksPassed: result.checksPassed,
            checksWarn: result.checksWarn,
            checksFail: result.checksFail,
            findingsJson: result.findings,
            durationMs: result.durationMs,
            runBy: req.authUser?.id ?? null,
            runByEmail: req.authUser?.email ?? null,
          })
          .returning();
        return inserted;
      });

      await writeAuditLog({
        req,
        businessId,
        module: 'SECURITY',
        entityType: 'security_audit_runs',
        entityId: saved.id,
        action: 'CREATE',
        summary: `Executed security & ledger integrity audit ${saved.auditNumber} (${saved.overallStatus}: ${saved.checksPassed}/${saved.checksTotal} passed)`,
      });

      res.status(201).json({ run: saved });
    } catch (err) {
      handleError(res, err);
    }
  },
);

// -----------------------------------------------------------------------------
// 3. POSTGRESQL PERFORMANCE BENCHMARKS
// -----------------------------------------------------------------------------

router.get(
  '/businesses/:businessId/performance/snapshots',
  authorizeBusinessPermission('foundation.settings.view'),
  async (req: AuthRequest, res) => {
    try {
      const businessId = paramStr(req, 'businessId');
      const rows = await db
        .select()
        .from(performanceBenchmarks)
        .where(eq(performanceBenchmarks.businessId, businessId))
        .orderBy(desc(performanceBenchmarks.createdAt))
        .limit(25);
      res.json({ snapshots: rows });
    } catch (err) {
      handleError(res, err);
    }
  },
);

router.post(
  '/businesses/:businessId/performance/measure',
  authorizeBusinessPermission('foundation.settings.view'),
  async (req: AuthRequest, res) => {
    try {
      const businessId = paramStr(req, 'businessId');
      const snap = await measureDbPerformanceSnapshot();
      const [created] = await db
        .insert(performanceBenchmarks)
        .values({
          businessId,
          dbLatencyMs: snap.dbLatencyMs,
          activeConnections: snap.activeConnections,
          publicTableCount: snap.publicTableCount,
          totalRowsEstimate: snap.totalRowsEstimate,
          indexHitRatio: snap.indexHitRatio,
          metricsJson: snap.metricsJson,
          measuredBy: req.authUser?.id ?? null,
        })
        .returning();
      res.status(201).json({ snapshot: created });
    } catch (err) {
      handleError(res, err);
    }
  },
);

// -----------------------------------------------------------------------------
// 4. BACKUP EXPORT & CHECKSUM RESTORE VERIFICATION
// -----------------------------------------------------------------------------

router.get(
  '/businesses/:businessId/backups',
  authorizeBusinessPermission('foundation.settings.view'),
  async (req: AuthRequest, res) => {
    try {
      const businessId = paramStr(req, 'businessId');
      const rows = await db
        .select()
        .from(backupVerifications)
        .where(eq(backupVerifications.businessId, businessId))
        .orderBy(desc(backupVerifications.createdAt))
        .limit(30);
      res.json({ backups: rows });
    } catch (err) {
      handleError(res, err);
    }
  },
);

router.post(
  '/businesses/:businessId/backups/export',
  authorizeBusinessPermission('foundation.settings.manage_settings'),
  async (req: AuthRequest, res) => {
    try {
      const businessId = paramStr(req, 'businessId');
      const body = z
        .object({
          scope: z.enum(['BUSINESS_FULL', 'ACCOUNTING_ONLY', 'INVENTORY_MASTER']).default('BUSINESS_FULL'),
          notes: z.string().trim().max(300).optional().nullable(),
        })
        .parse(req.body ?? {});

      const backupCode = await db.transaction(async (tx) =>
        nextDocumentNumber(tx, businessId, 'BACKUP_SNAPSHOT', 'BKP-', 'Backup Verification Snapshot', {
          padding: 4,
        }),
      );

      const envelope = await buildSafeBusinessBackupEnvelope({
        businessId,
        backupCode,
        scope: body.scope,
      });

      const integrity = verifyBackupEnvelopeIntegrity(envelope);
      const { byteLength } = computePayloadChecksum(envelope);

      const [record] = await db
        .insert(backupVerifications)
        .values({
          businessId,
          backupCode,
          scope: body.scope,
          tableCount: integrity.tableCount,
          recordCount: integrity.recordCount,
          payloadBytes: byteLength,
          checksumSha256: envelope.checksumSha256!,
          status: integrity.valid ? 'VERIFIED' : 'FAILED',
          verifiedBy: req.authUser?.id ?? null,
          verifiedByEmail: req.authUser?.email ?? null,
          notes: body.notes ?? null,
        })
        .returning();

      await writeAuditLog({
        req,
        businessId,
        module: 'BACKUP',
        entityType: 'backup_verifications',
        entityId: record.id,
        action: 'EXPORT',
        summary: `Exported verified ${body.scope} backup ${backupCode} (${record.recordCount} records, SHA-256 ${record.checksumSha256.slice(0, 12)}...)`,
      });

      res.status(201).json({ backup: record, archive: envelope });
    } catch (err) {
      handleError(res, err);
    }
  },
);

router.post(
  '/businesses/:businessId/backups/verify-restore',
  authorizeBusinessPermission('foundation.settings.manage_settings'),
  async (req: AuthRequest, res) => {
    try {
      const businessId = paramStr(req, 'businessId');
      const body = z
        .object({
          archive: z.record(z.string(), z.unknown()).optional(),
          backupId: z.string().uuid().optional(),
        })
        .parse(req.body ?? {});

      if (body.archive) {
        const check = verifyBackupEnvelopeIntegrity(body.archive);
        const archiveBizId = (body.archive as Record<string, unknown>)['businessId'];
        if (archiveBizId && archiveBizId !== businessId) {
          throw new Phase10Error('Backup archive belongs to a different business.', 403);
        }

        let updatedRecord = null;
        if (check.valid && check.computedSha256) {
          const [matched] = await db
            .update(backupVerifications)
            .set({
              status: 'RESTORE_TEST_PASSED',
              verifiedBy: req.authUser?.id ?? null,
              verifiedByEmail: req.authUser?.email ?? null,
              verifiedAt: new Date(),
            })
            .where(
              and(
                eq(backupVerifications.businessId, businessId),
                eq(backupVerifications.checksumSha256, check.computedSha256),
              ),
            )
            .returning();
          updatedRecord = matched ?? null;
        }

        res.json({ verification: check, updatedRecord });
        return;
      }

      if (body.backupId) {
        const [existing] = await db
          .select()
          .from(backupVerifications)
          .where(and(eq(backupVerifications.id, body.backupId), eq(backupVerifications.businessId, businessId)))
          .limit(1);
        if (!existing) {
          res.status(404).json({ error: 'Backup record not found.' });
          return;
        }

        // Re-verify live structural export for that scope and mark dry-run restore readiness tested
        const scope =
          existing.scope === 'ACCOUNTING_ONLY' || existing.scope === 'INVENTORY_MASTER'
            ? existing.scope
            : 'BUSINESS_FULL';
        const fresh = await buildSafeBusinessBackupEnvelope({
          businessId,
          backupCode: existing.backupCode,
          scope,
        });
        const check = verifyBackupEnvelopeIntegrity(fresh);

        const [updated] = await db
          .update(backupVerifications)
          .set({
            status: check.valid ? 'RESTORE_TEST_PASSED' : 'FAILED',
            verifiedBy: req.authUser?.id ?? null,
            verifiedByEmail: req.authUser?.email ?? null,
            verifiedAt: new Date(),
          })
          .where(eq(backupVerifications.id, existing.id))
          .returning();

        await writeAuditLog({
          req,
          businessId,
          module: 'BACKUP',
          entityType: 'backup_verifications',
          entityId: existing.id,
          action: 'UPDATE',
          summary: `Ran dry-run restore verification for ${existing.backupCode} (${updated.status})`,
        });

        res.json({ verification: check, updatedRecord: updated });
        return;
      }

      throw new Phase10Error('Provide either an archive JSON object or backupId to verify.');
    } catch (err) {
      handleError(res, err);
    }
  },
);

router.get(
  '/businesses/:businessId/backups/code-db-package',
  authorizeBusinessPermission('foundation.settings.manage_settings'),
  async (req: AuthRequest, res) => {
    try {
      if (!req.authUser?.isSuperAdmin) {
        res.status(403).json({ error: 'Only a Super Administrator may export the complete Code + Database package.' });
        return;
      }
      const businessId = paramStr(req, 'businessId');
      const pkg = await buildFullCodeAndDatabaseZip();

      await writeAuditLog({
        req,
        businessId,
        module: 'BACKUP',
        entityType: 'system_code_db_archive',
        entityId: null,
        action: 'EXPORT',
        summary: `Exported combined Code + Database ZIP (${pkg.codeFileCount} source files, ${pkg.tableCount} DB tables, ${pkg.totalRowCount} rows)`,
      });

      res.setHeader('Content-Type', 'application/zip');
      res.setHeader('Content-Disposition', `attachment; filename="${pkg.filename}"`);
      res.setHeader('Cache-Control', 'no-store');
      res.send(pkg.buffer);
    } catch (err) {
      handleError(res, err);
    }
  },
);

// -----------------------------------------------------------------------------
// 5. PRODUCTION DEPLOYMENT READINESS
// -----------------------------------------------------------------------------

router.get(
  '/businesses/:businessId/production-readiness',
  authorizeBusinessPermission('foundation.settings.view'),
  async (req: AuthRequest, res) => {
    try {
      const businessId = paramStr(req, 'businessId');
      const readiness = await computeProductionReadiness(businessId);
      res.json(readiness);
    } catch (err) {
      handleError(res, err);
    }
  },
);

export default router;
