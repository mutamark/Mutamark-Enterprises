import type { Request, Response, NextFunction } from 'express';
import { and, eq, inArray, isNull } from 'drizzle-orm';
import { adminAuth } from '../lib/firebase-admin.ts';
import { db } from '../db/index.ts';
import { permissions, rolePermissions, userBusinessRoles, users } from '../db/schema.ts';
import { recordLoginEvent, writeAuditLog } from '../server/audit.ts';
import { verifySessionToken } from '../server/services/password-auth.ts';

export interface AuthUserProfile {
  id: string;
  uid: string;
  email: string;
  fullName: string;
  isSuperAdmin: boolean;
  status: string;
  avatarUrl: string | null;
  phone: string | null;
  jobTitle: string | null;
}

export interface AuthRequest extends Request {
  authUser?: AuthUserProfile;
  firebaseEmail?: string;
}

const BOOTSTRAP_OWNER_EMAIL = 'mutalemwamarius@gmail.com';

export async function getEffectivePermissions(
  user: AuthUserProfile,
  businessId: string,
): Promise<{ hasAccess: boolean; permissions: Set<string>; roleCodes: string[]; branchIds: string[] | null }> {
  if (user.isSuperAdmin) {
    const all = await db.select({ code: permissions.code }).from(permissions);
    return {
      hasAccess: true,
      permissions: new Set(all.map((p) => p.code)),
      roleCodes: ['SUPER_ADMIN'],
      branchIds: null, // unrestricted across all branches
    };
  }

  const assignments = await db
    .select({
      roleId: userBusinessRoles.roleId,
      branchId: userBusinessRoles.branchId,
    })
    .from(userBusinessRoles)
    .where(
      and(
        eq(userBusinessRoles.userId, user.id),
        eq(userBusinessRoles.businessId, businessId),
        eq(userBusinessRoles.isActive, true),
      ),
    );

  if (assignments.length === 0) {
    return { hasAccess: false, permissions: new Set(), roleCodes: [], branchIds: [] };
  }

  const roleIds = [...new Set(assignments.map((a) => a.roleId))];
  const permRows = await db
    .select({ code: permissions.code })
    .from(rolePermissions)
    .innerJoin(permissions, eq(rolePermissions.permissionId, permissions.id))
    .where(inArray(rolePermissions.roleId, roleIds));

  const hasAllBranches = assignments.some((a) => a.branchId === null);
  const branchIds = hasAllBranches
    ? null
    : [...new Set(assignments.map((a) => a.branchId).filter((v): v is string => Boolean(v)))];

  return {
    hasAccess: true,
    permissions: new Set(permRows.map((p) => p.code)),
    roleCodes: roleIds,
    branchIds,
  };
}

export const requireAuth = async (req: AuthRequest, res: Response, next: NextFunction): Promise<void> => {
  const authHeader = req.headers.authorization;
  if (!authHeader || !authHeader.startsWith('Bearer ')) {
    res.status(401).json({ error: 'Authentication required. Please sign in.' });
    return;
  }

  const token = authHeader.slice('Bearer '.length).trim();
  if (!token) {
    res.status(401).json({ error: 'Authentication token is empty.' });
    return;
  }

  try {
    if (token.startsWith('mtm.')) {
      const verified = verifySessionToken(token);
      if (!verified) {
        res.status(401).json({ error: 'Session expired or invalid. Please sign in again.' });
        return;
      }

      const [existing] = await db
        .select()
        .from(users)
        .where(and(eq(users.id, verified.sub), eq(users.email, verified.email)))
        .limit(1);

      if (!existing) {
        res.status(401).json({ error: 'User account not found.' });
        return;
      }

      if (existing.status !== 'ACTIVE') {
        await recordLoginEvent({
          userId: existing.id,
          email: existing.email,
          eventType: 'LOGIN_DENIED',
          ipAddress: req.ip ?? null,
          userAgent: req.get('user-agent') ?? null,
        });
        res.status(403).json({
          error: `Account is ${existing.status.toLowerCase()}. Contact your Mutamark ERP administrator.`,
        });
        return;
      }

      req.authUser = {
        id: existing.id,
        uid: existing.uid,
        email: existing.email,
        fullName: existing.fullName,
        isSuperAdmin: existing.isSuperAdmin,
        status: existing.status,
        avatarUrl: existing.avatarUrl,
        phone: existing.phone,
        jobTitle: existing.jobTitle,
      };
      req.firebaseEmail = existing.email;
      next();
      return;
    }

    const decoded = await adminAuth.verifyIdToken(token);
    const email = (decoded.email ?? '').trim().toLowerCase();
    if (!email) {
      res.status(401).json({ error: 'Authenticated account must include an email address.' });
      return;
    }

    const displayName = decoded.name?.trim() || email.split('@')[0];
    const picture = decoded.picture ?? null;

    // Look up existing user by uid or email
    let [existing] = await db
      .select()
      .from(users)
      .where(eq(users.uid, decoded.uid))
      .limit(1);

    if (!existing) {
      // Check if an admin pre-invited this email
      const [invited] = await db
        .select()
        .from(users)
        .where(eq(users.email, email))
        .limit(1);

      if (invited) {
        const [updated] = await db
          .update(users)
          .set({
            uid: decoded.uid,
            fullName: invited.fullName || displayName,
            avatarUrl: picture ?? invited.avatarUrl,
            status: invited.status === 'INVITED' ? 'ACTIVE' : invited.status,
            lastLoginAt: new Date(),
            updatedAt: new Date(),
          })
          .where(eq(users.id, invited.id))
          .returning();
        existing = updated;
      } else {
        // Bootstrap owner as Super Admin when email is verified by Firebase Auth
        const isFirstOwner = decoded.email_verified === true && email === BOOTSTRAP_OWNER_EMAIL;
        const [created] = await db
          .insert(users)
          .values({
            uid: decoded.uid,
            email,
            fullName: displayName,
            avatarUrl: picture,
            isSuperAdmin: isFirstOwner,
            status: 'ACTIVE',
            jobTitle: isFirstOwner ? 'Super Administrator' : null,
            lastLoginAt: new Date(),
          })
          .onConflictDoUpdate({
            target: users.uid,
            set: { lastLoginAt: new Date(), updatedAt: new Date() },
          })
          .returning();
        existing = created;

        await recordLoginEvent({
          userId: existing.id,
          email: existing.email,
          eventType: 'LOGIN_SUCCESS',
          ipAddress: req.ip ?? null,
          userAgent: req.get('user-agent') ?? null,
        });
      }
    } else if (existing.status === 'ACTIVE') {
      // Ensure verified bootstrap owner retains Super Admin capability
      const shouldPromote =
        !existing.isSuperAdmin && decoded.email_verified === true && email === BOOTSTRAP_OWNER_EMAIL;
      await db
        .update(users)
        .set({
          avatarUrl: picture ?? existing.avatarUrl,
          isSuperAdmin: shouldPromote ? true : existing.isSuperAdmin,
          lastLoginAt: new Date(),
        })
        .where(eq(users.id, existing.id));
      if (shouldPromote) {
        existing = { ...existing, isSuperAdmin: true };
      }
    }

    if (existing.status === 'SUSPENDED' || existing.status === 'LOCKED') {
      await recordLoginEvent({
        userId: existing.id,
        email: existing.email,
        eventType: 'LOGIN_DENIED',
        ipAddress: req.ip ?? null,
        userAgent: req.get('user-agent') ?? null,
      });
      res.status(403).json({
        error: `Account is ${existing.status.toLowerCase()}. Contact your Mutamark ERP administrator.`,
      });
      return;
    }

    req.authUser = {
      id: existing.id,
      uid: existing.uid,
      email: existing.email,
      fullName: existing.fullName,
      isSuperAdmin: existing.isSuperAdmin,
      status: existing.status,
      avatarUrl: existing.avatarUrl,
      phone: existing.phone,
      jobTitle: existing.jobTitle,
    };
    req.firebaseEmail = email;
    next();
  } catch (error) {
    console.error('Token verification failed:', error);
    res.status(401).json({ error: 'Invalid or expired authentication session.' });
  }
};

export async function authorizeBusinessPermission(
  req: AuthRequest,
  res: Response,
  businessId: string,
  requiredPermission: string,
): Promise<{ ok: true; branchIds: string[] | null } | { ok: false }> {
  const user = req.authUser;
  if (!user) {
    res.status(401).json({ error: 'Authentication required.' });
    return { ok: false };
  }

  const effective = await getEffectivePermissions(user, businessId);
  if (!effective.hasAccess || !effective.permissions.has(requiredPermission)) {
    await writeAuditLog({
      businessId,
      userId: user.id,
      userEmail: user.email,
      module: 'security',
      entityType: 'permission',
      entityId: requiredPermission,
      action: 'ACCESS_DENIED',
      summary: `Denied ${requiredPermission} for ${user.email}`,
      ipAddress: req.ip ?? null,
      userAgent: req.get('user-agent') ?? null,
    });
    res.status(403).json({ error: `Permission denied: requires ${requiredPermission}.` });
    return { ok: false };
  }

  return { ok: true, branchIds: effective.branchIds };
}

export function requireSuperAdmin(req: AuthRequest, res: Response, next: NextFunction): void {
  if (!req.authUser?.isSuperAdmin) {
    res.status(403).json({ error: 'Super Administrator privileges are required.' });
    return;
  }
  next();
}
