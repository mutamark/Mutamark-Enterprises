import crypto from 'crypto';
import { and, asc, eq, isNull } from 'drizzle-orm';
import { db } from '../../db/index.ts';
import {
  approvalDelegations,
  approvalWorkflows,
  approvalWorkflowSteps,
  roles,
  userBusinessRoles,
  workflowNotifications,
} from '../../db/schema.ts';
import type { DbTx } from './sequence.ts';

export class Phase8Error extends Error {
  status: number;
  constructor(status: number, message: string) {
    super(message);
    this.status = status;
  }
}

export function sha256Hex(input: string | Buffer): string {
  return crypto.createHash('sha256').update(input).digest('hex');
}

export function computeCanonicalDocumentDigest(params: {
  entityType: string;
  entityId: string;
  entityReference: string;
  documentVersion: number;
  content: string;
}): string {
  const canonical = JSON.stringify({
    entityType: params.entityType.trim().toUpperCase(),
    entityId: params.entityId.trim(),
    entityReference: params.entityReference.trim(),
    documentVersion: Number(params.documentVersion || 1),
    content: params.content,
  });
  return sha256Hex(canonical);
}

export function computeSignatureChainHash(params: {
  contentSha256: string;
  signerEmail: string;
  signedAtIso: string;
  signatureKind: string;
  verificationClass: string;
  previousSignatureHash: string | null;
  cryptographicSignatureB64: string | null;
}): string {
  const payload = JSON.stringify({
    contentSha256: params.contentSha256,
    signerEmail: params.signerEmail.toLowerCase(),
    signedAtIso: params.signedAtIso,
    signatureKind: params.signatureKind,
    verificationClass: params.verificationClass,
    previousSignatureHash: params.previousSignatureHash ?? 'GENESIS',
    cryptographicSignatureB64: params.cryptographicSignatureB64 ?? '',
  });
  return sha256Hex(payload);
}

/**
 * Strictly validates uploaded/drawn signature images.
 * Permits PNG or JPEG base64 data URLs only (explicitly blocks SVG to prevent script injection).
 */
export function validateSafeImageDataUrl(raw: string | null | undefined): string | null {
  if (!raw) return null;
  const trimmed = raw.trim();
  if (!trimmed) return null;
  if (trimmed.length > 260_000) {
    throw new Phase8Error(400, 'Signature image is too large (max ~190 KB).');
  }
  const match = /^data:(image\/(?:png|jpeg));base64,([A-Za-z0-9+/=]+)$/.exec(trimmed);
  if (!match) {
    throw new Phase8Error(400, 'Signature image must be a base64 PNG or JPEG data URL (SVG is not permitted).');
  }
  return trimmed;
}

export function computePublicKeyFingerprint(publicKeyPem: string): {
  fingerprint: string;
  algorithm: string;
  normalizedPem: string;
} {
  const trimmed = publicKeyPem.trim();
  if (!trimmed.includes('BEGIN PUBLIC KEY')) {
    throw new Phase8Error(400, 'Provide a valid SPKI PEM public key (BEGIN PUBLIC KEY).');
  }
  let keyObj: crypto.KeyObject;
  try {
    keyObj = crypto.createPublicKey({ key: trimmed, format: 'pem', type: 'spki' });
  } catch {
    throw new Phase8Error(400, 'Unable to parse the supplied public key PEM.');
  }
  const der = keyObj.export({ format: 'der', type: 'spki' });
  const fingerprint = sha256Hex(der);
  const asymmetricType = keyObj.asymmetricKeyType ?? 'unknown';
  let algorithm = asymmetricType.toUpperCase();
  if (asymmetricType === 'ec') {
    const details = keyObj.asymmetricKeyDetails;
    const curve = details?.namedCurve ?? 'prime256v1';
    algorithm = `ECDSA-${curve.toUpperCase()}-SHA256`;
  } else if (asymmetricType === 'rsa') {
    algorithm = 'RSA-SHA256';
  } else if (asymmetricType === 'ed25519') {
    algorithm = 'ED25519';
  }
  const normalizedPem = keyObj.export({ format: 'pem', type: 'spki' }).toString();
  return { fingerprint, algorithm, normalizedPem };
}

/**
 * Verifies a detached cryptographic signature over the SHA-256 hex digest string bytes.
 * Supports Web Crypto ECDSA P-256 IEEE P1363 raw signatures as well as DER signatures,
 * RSA-SHA256, and Ed25519.
 */
export function verifyCryptographicSignature(params: {
  publicKeyPem: string;
  contentSha256: string;
  signatureB64: string;
}): { valid: boolean; reason?: string } {
  try {
    const keyObj = crypto.createPublicKey({ key: params.publicKeyPem.trim(), format: 'pem', type: 'spki' });
    const sigBuf = Buffer.from(params.signatureB64.trim(), 'base64');
    if (sigBuf.length === 0) {
      return { valid: false, reason: 'Empty signature bytes.' };
    }
    const dataBuf = Buffer.from(params.contentSha256, 'utf8');
    const keyType = keyObj.asymmetricKeyType;

    if (keyType === 'ed25519') {
      const ok = crypto.verify(null, dataBuf, keyObj, sigBuf);
      return ok ? { valid: true } : { valid: false, reason: 'Ed25519 signature did not match document digest.' };
    }

    if (keyType === 'ec') {
      // Try DER first (Node/OpenSSL), then IEEE P1363 (Web Crypto SubtleCrypto default)
      const okDer = crypto.verify('sha256', dataBuf, keyObj, sigBuf);
      if (okDer) return { valid: true };
      const okP1363 = crypto.verify(
        'sha256',
        dataBuf,
        { key: keyObj, dsaEncoding: 'ieee-p1363' },
        sigBuf,
      );
      return okP1363 ? { valid: true } : { valid: false, reason: 'ECDSA signature did not match document digest.' };
    }

    const ok = crypto.verify('sha256', dataBuf, keyObj, sigBuf);
    return ok ? { valid: true } : { valid: false, reason: 'RSA signature did not match document digest.' };
  } catch (err) {
    return { valid: false, reason: err instanceof Error ? err.message : 'Cryptographic verification failed.' };
  }
}

export function generatePortalInviteToken(): { rawToken: string; tokenHash: string } {
  const rawToken = crypto.randomBytes(24).toString('base64url');
  return { rawToken, tokenHash: sha256Hex(rawToken) };
}

export function verifySignatureChain(
  records: Array<{
    id: string;
    signatureNumber: string;
    contentSha256: string;
    signerEmail: string;
    signedAt: Date | string;
    signatureKind: string;
    verificationClass: string;
    previousSignatureHash: string | null;
    chainHash: string;
    cryptographicSignatureB64: string | null;
    publicKeyPem?: string | null;
  }>,
): {
  intact: boolean;
  total: number;
  verifiedCryptographic: number;
  electronicApprovals: number;
  visualOnlyCount: number;
  issues: string[];
} {
  const issues: string[] = [];
  let prevHash: string | null = null;
  let verifiedCryptographic = 0;
  let electronicApprovals = 0;
  let visualOnlyCount = 0;

  for (const rec of records) {
    if ((rec.previousSignatureHash ?? null) !== prevHash) {
      issues.push(`${rec.signatureNumber}: Broken chain link (previous hash mismatch).`);
    }
    const signedAtIso = rec.signedAt instanceof Date ? rec.signedAt.toISOString() : new Date(rec.signedAt).toISOString();
    const expectedChainHash = computeSignatureChainHash({
      contentSha256: rec.contentSha256,
      signerEmail: rec.signerEmail,
      signedAtIso,
      signatureKind: rec.signatureKind,
      verificationClass: rec.verificationClass,
      previousSignatureHash: rec.previousSignatureHash,
      cryptographicSignatureB64: rec.cryptographicSignatureB64,
    });
    if (expectedChainHash !== rec.chainHash) {
      issues.push(`${rec.signatureNumber}: Tamper-evident chain digest mismatch.`);
    }

    if (rec.signatureKind === 'VISUAL_IMAGE') {
      visualOnlyCount += 1;
    } else if (rec.signatureKind === 'ELECTRONIC_APPROVAL') {
      electronicApprovals += 1;
    } else if (rec.signatureKind === 'CRYPTOGRAPHIC_CERT') {
      if (!rec.publicKeyPem || !rec.cryptographicSignatureB64) {
        issues.push(`${rec.signatureNumber}: Missing public key or cryptographic signature bytes.`);
      } else {
        const res = verifyCryptographicSignature({
          publicKeyPem: rec.publicKeyPem,
          contentSha256: rec.contentSha256,
          signatureB64: rec.cryptographicSignatureB64,
        });
        if (res.valid) verifiedCryptographic += 1;
        else issues.push(`${rec.signatureNumber}: Cryptographic check failed — ${res.reason ?? 'invalid'}`);
      }
    }

    prevHash = rec.chainHash;
  }

  return {
    intact: issues.length === 0,
    total: records.length,
    verifiedCryptographic,
    electronicApprovals,
    visualOnlyCount,
    issues,
  };
}

export async function createWorkflowNotificationTx(
  tx: DbTx,
  params: {
    businessId: string;
    recipientUserId?: string | null;
    recipientPortalAccountId?: string | null;
    category: 'APPROVAL' | 'SIGNATURE' | 'ESCALATION' | 'PORTAL_ENQUIRY' | 'BANK_CHANGE' | 'SYSTEM';
    title: string;
    message: string;
    entityType?: string | null;
    entityId?: string | null;
  },
) {
  await tx.insert(workflowNotifications).values({
    businessId: params.businessId,
    recipientUserId: params.recipientUserId ?? null,
    recipientPortalAccountId: params.recipientPortalAccountId ?? null,
    category: params.category,
    title: params.title,
    message: params.message,
    entityType: params.entityType ?? null,
    entityId: params.entityId ?? null,
    isRead: false,
  });
}

export async function getUserBusinessRoleCodes(userId: string, businessId: string): Promise<string[]> {
  const rows = await db
    .select({ code: roles.code })
    .from(userBusinessRoles)
    .innerJoin(roles, eq(roles.id, userBusinessRoles.roleId))
    .where(
      and(
        eq(userBusinessRoles.userId, userId),
        eq(userBusinessRoles.businessId, businessId),
        eq(userBusinessRoles.isActive, true),
      ),
    );
  return rows.map((r) => r.code);
}

export async function hasActiveDelegation(
  tx: DbTx,
  businessId: string,
  delegateUserId: string,
  entityType: string,
  delegatorUserId: string | null,
): Promise<boolean> {
  if (!delegatorUserId) return false;
  const today = new Date().toISOString().slice(0, 10);
  const rows = await tx
    .select({
      entityType: approvalDelegations.entityType,
      startDate: approvalDelegations.startDate,
      endDate: approvalDelegations.endDate,
    })
    .from(approvalDelegations)
    .where(
      and(
        eq(approvalDelegations.businessId, businessId),
        eq(approvalDelegations.delegatorUserId, delegatorUserId),
        eq(approvalDelegations.delegateUserId, delegateUserId),
        eq(approvalDelegations.isActive, true),
      ),
    );

  return rows.some(
    (d) =>
      d.startDate <= today &&
      d.endDate >= today &&
      (d.entityType === null || d.entityType === entityType),
  );
}

export async function ensurePhase8DefaultsTx(tx: DbTx, businessId: string): Promise<void> {
  const existing = await tx
    .select({ id: approvalWorkflows.id })
    .from(approvalWorkflows)
    .where(eq(approvalWorkflows.businessId, businessId))
    .limit(1);

  if (existing.length > 0) return;

  const seedWorkflows: Array<{
    code: string;
    name: string;
    entityType: string;
    minAmount: string;
    escalationHours: number;
    description: string;
    steps: Array<{
      stepOrder: number;
      stepName: string;
      approverRoleCode: string;
      escalationRoleCode: string;
      minAmount: string;
      slaHours: number;
      requireSignature: boolean;
    }>;
  }> = [
    {
      code: 'WF-PO-STD',
      name: 'Purchase Order Multi-Level Approval',
      entityType: 'PURCHASE_ORDER',
      minAmount: '0.0000',
      escalationHours: 48,
      description: 'Standard two-tier PO authorization for procurement commitments.',
      steps: [
        {
          stepOrder: 1,
          stepName: 'Branch Manager Review',
          approverRoleCode: 'BRANCH_MANAGER',
          escalationRoleCode: 'BUSINESS_ADMIN',
          minAmount: '0.0000',
          slaHours: 24,
          requireSignature: false,
        },
        {
          stepOrder: 2,
          stepName: 'Executive Authorization',
          approverRoleCode: 'BUSINESS_ADMIN',
          escalationRoleCode: 'SUPER_ADMIN',
          minAmount: '1000000.0000',
          slaHours: 48,
          requireSignature: true,
        },
      ],
    },
    {
      code: 'WF-EXP-STD',
      name: 'Expense Voucher Approval',
      entityType: 'EXPENSE',
      minAmount: '0.0000',
      escalationHours: 24,
      description: 'Finance verification and management sign-off for operating expenses.',
      steps: [
        {
          stepOrder: 1,
          stepName: 'Accountant Verification',
          approverRoleCode: 'ACCOUNTANT',
          escalationRoleCode: 'BUSINESS_ADMIN',
          minAmount: '0.0000',
          slaHours: 24,
          requireSignature: false,
        },
        {
          stepOrder: 2,
          stepName: 'Admin Sign-Off',
          approverRoleCode: 'BUSINESS_ADMIN',
          escalationRoleCode: 'SUPER_ADMIN',
          minAmount: '500000.0000',
          slaHours: 24,
          requireSignature: false,
        },
      ],
    },
    {
      code: 'WF-PAY-RUN',
      name: 'Payroll Run Authorization',
      entityType: 'PAYROLL_RUN',
      minAmount: '0.0000',
      escalationHours: 24,
      description: 'Three-level maker-checker payroll approval prior to bank disbursement.',
      steps: [
        {
          stepOrder: 1,
          stepName: 'HR Officer Certification',
          approverRoleCode: 'HR_OFFICER',
          escalationRoleCode: 'BUSINESS_ADMIN',
          minAmount: '0.0000',
          slaHours: 12,
          requireSignature: false,
        },
        {
          stepOrder: 2,
          stepName: 'Finance & Statutory Review',
          approverRoleCode: 'ACCOUNTANT',
          escalationRoleCode: 'BUSINESS_ADMIN',
          minAmount: '0.0000',
          slaHours: 12,
          requireSignature: false,
        },
        {
          stepOrder: 3,
          stepName: 'Final Release Authorization',
          approverRoleCode: 'BUSINESS_ADMIN',
          escalationRoleCode: 'SUPER_ADMIN',
          minAmount: '0.0000',
          slaHours: 24,
          requireSignature: true,
        },
      ],
    },
    {
      code: 'WF-BANK-CHG',
      name: 'Supplier Bank Detail Change Control',
      entityType: 'SUPPLIER_BANK_CHANGE',
      minAmount: '0.0000',
      escalationHours: 24,
      description: 'Mandatory dual-control verification and authorization for supplier bank updates.',
      steps: [
        {
          stepOrder: 1,
          stepName: 'Treasury Call-Back Verification',
          approverRoleCode: 'ACCOUNTANT',
          escalationRoleCode: 'BUSINESS_ADMIN',
          minAmount: '0.0000',
          slaHours: 24,
          requireSignature: false,
        },
        {
          stepOrder: 2,
          stepName: 'Authorized Bank Update Approval',
          approverRoleCode: 'BUSINESS_ADMIN',
          escalationRoleCode: 'SUPER_ADMIN',
          minAmount: '0.0000',
          slaHours: 24,
          requireSignature: true,
        },
      ],
    },
  ];

  for (const wf of seedWorkflows) {
    const [inserted] = await tx
      .insert(approvalWorkflows)
      .values({
        businessId,
        code: wf.code,
        name: wf.name,
        entityType: wf.entityType,
        minAmount: wf.minAmount,
        requireAllSteps: true,
        escalationHours: wf.escalationHours,
        description: wf.description,
        isActive: true,
      })
      .onConflictDoNothing()
      .returning();

    if (inserted) {
      await tx.insert(approvalWorkflowSteps).values(
        wf.steps.map((s) => ({
          businessId,
          workflowId: inserted.id,
          stepOrder: s.stepOrder,
          stepName: s.stepName,
          approverRoleCode: s.approverRoleCode,
          escalationRoleCode: s.escalationRoleCode,
          minAmount: s.minAmount,
          slaHours: s.slaHours,
          canDelegate: true,
          requireSignature: s.requireSignature,
        })),
      );
    }
  }
}

export async function ensurePhase8Defaults(businessId: string): Promise<void> {
  await db.transaction(async (tx) => {
    await ensurePhase8DefaultsTx(tx, businessId);
  });
}

export async function getWorkflowSteps(workflowId: string) {
  return db
    .select()
    .from(approvalWorkflowSteps)
    .where(eq(approvalWorkflowSteps.workflowId, workflowId))
    .orderBy(asc(approvalWorkflowSteps.stepOrder));
}

export async function getBusinessSystemRoleOptions() {
  return db
    .select({ code: roles.code, name: roles.name })
    .from(roles)
    .where(and(isNull(roles.businessId), eq(roles.isActive, true)))
    .orderBy(asc(roles.name));
}
