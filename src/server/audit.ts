import { db } from '../db/index.ts';
import { auditLogs, loginHistory } from '../db/schema.ts';

type DbExecutor = Pick<typeof db, 'insert'>;

export interface AuditEntryInput {
  businessId?: string | null;
  branchId?: string | null;
  userId?: string | null;
  userEmail?: string | null;
  module: string;
  entityType: string;
  entityId?: string | null;
  action: string;
  summary: string;
  beforeData?: Record<string, unknown> | null;
  afterData?: Record<string, unknown> | null;
  ipAddress?: string | null;
  userAgent?: string | null;
}

function sanitizeAuditPayload(payload?: Record<string, unknown> | null): Record<string, unknown> | null {
  if (!payload) return null;
  const redactKeys = new Set(['password', 'token', 'secret', 'apiKey', 'authorization', 'idToken']);
  const out: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(payload)) {
    if (redactKeys.has(key)) {
      out[key] = '[REDACTED]';
    } else {
      out[key] = value;
    }
  }
  return out;
}

export async function writeAuditLog(entry: AuditEntryInput, tx: DbExecutor = db): Promise<void> {
  await tx.insert(auditLogs).values({
    businessId: entry.businessId ?? null,
    branchId: entry.branchId ?? null,
    userId: entry.userId ?? null,
    userEmail: entry.userEmail ?? null,
    module: entry.module,
    entityType: entry.entityType,
    entityId: entry.entityId ?? null,
    action: entry.action,
    summary: entry.summary,
    beforeData: sanitizeAuditPayload(entry.beforeData),
    afterData: sanitizeAuditPayload(entry.afterData),
    ipAddress: entry.ipAddress ?? null,
    userAgent: entry.userAgent ?? null,
  });
}

export async function recordLoginEvent(params: {
  userId?: string | null;
  email?: string | null;
  eventType: 'LOGIN_SUCCESS' | 'LOGIN_DENIED' | 'LOGOUT';
  ipAddress?: string | null;
  userAgent?: string | null;
}): Promise<void> {
  try {
    await db.insert(loginHistory).values({
      userId: params.userId ?? null,
      email: params.email ?? null,
      eventType: params.eventType,
      ipAddress: params.ipAddress ?? null,
      userAgent: params.userAgent ?? null,
    });
  } catch (error) {
    console.error('Failed to record login event:', error);
  }
}
