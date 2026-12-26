import { Router } from 'express';
import { z } from 'zod';
import { eq, sql } from 'drizzle-orm';
import { db } from '../../db/index.ts';
import { userCredentials, users } from '../../db/schema.ts';
import { recordLoginEvent } from '../audit.ts';
import {
  hashPassword,
  safeTimingEqualText,
  signSessionToken,
  verifyPassword,
} from '../services/password-auth.ts';

const BOOTSTRAP_OWNER_EMAIL = 'mutalemwamarius@gmail.com';
const router = Router();

router.get('/auth/login-status', async (_req, res) => {
  try {
    const [credAgg] = await db.select({ count: sql<number>`COUNT(*)::int` }).from(userCredentials);
    const envPasscodeSet = Boolean(process.env['ADMIN_LOGIN_PASSCODE']?.trim());
    const needsPasswordSetup = (credAgg?.count ?? 0) === 0 && !envPasscodeSet;

    let bootstrapEmailHint: string | null = null;
    if (needsPasswordSetup) {
      const [owner] = await db
        .select({ email: users.email })
        .from(users)
        .where(eq(users.isSuperAdmin, true))
        .limit(1);
      bootstrapEmailHint = owner?.email ?? BOOTSTRAP_OWNER_EMAIL;
    }

    res.json({
      needsPasswordSetup,
      envPasscodeSet,
      bootstrapEmailHint,
    });
  } catch (err) {
    console.error('Login status check failed:', err);
    res.status(500).json({ error: 'Unable to check workspace authentication status.' });
  }
});

router.post('/auth/setup-password', async (req, res) => {
  try {
    const body = z
      .object({
        email: z.string().trim().email().transform((v) => v.toLowerCase()),
        password: z.string().min(8, 'Password must be at least 8 characters.').max(128),
      })
      .parse(req.body ?? {});

    if (process.env['ADMIN_LOGIN_PASSCODE']?.trim()) {
      res.status(409).json({
        error: 'An environment admin passcode is configured. Use the Email & Password sign-in form.',
      });
      return;
    }

    const result = await db.transaction(async (tx) => {
      // Serialize first-run password claim to prevent concurrent setup races
      await tx.execute(sql`SELECT pg_advisory_xact_lock(902101)`);

      const [credAgg] = await tx.select({ count: sql<number>`COUNT(*)::int` }).from(userCredentials);
      if ((credAgg?.count ?? 0) > 0) {
        return { conflict: 'Initial administrator password is already configured. Sign in with your email and password.' };
      }

      let [target] = await tx.select().from(users).where(eq(users.email, body.email)).limit(1);

      if (!target) {
        if (body.email !== BOOTSTRAP_OWNER_EMAIL) {
          return { forbidden: 'First-run password setup is restricted to an authorized workspace owner account.' };
        }
        const [created] = await tx
          .insert(users)
          .values({
            uid: `local-${BOOTSTRAP_OWNER_EMAIL}`,
            email: BOOTSTRAP_OWNER_EMAIL,
            fullName: 'Marius Mutalemwa',
            isSuperAdmin: true,
            status: 'ACTIVE',
            jobTitle: 'Super Administrator',
            lastLoginAt: new Date(),
          })
          .returning();
        target = created;
      } else {
        if (!target.isSuperAdmin && target.email !== BOOTSTRAP_OWNER_EMAIL) {
          return { forbidden: 'First-run password setup is restricted to the Super Administrator account.' };
        }
        if (target.status !== 'ACTIVE') {
          return { forbidden: 'Account is not active. Contact your administrator.' };
        }
      }

      const passwordHash = hashPassword(body.password);
      await tx.insert(userCredentials).values({
        userId: target.id,
        passwordHash,
      });

      await tx
        .update(users)
        .set({ lastLoginAt: new Date(), updatedAt: new Date() })
        .where(eq(users.id, target.id));

      return { user: target };
    });

    if ('conflict' in result && result.conflict) {
      res.status(409).json({ error: result.conflict });
      return;
    }
    if ('forbidden' in result && result.forbidden) {
      res.status(403).json({ error: result.forbidden });
      return;
    }

    const user = result.user!;
    await recordLoginEvent({
      userId: user.id,
      email: user.email,
      eventType: 'LOGIN_SUCCESS',
      ipAddress: req.ip ?? null,
      userAgent: req.get('user-agent') ?? null,
    });

    const token = signSessionToken({ id: user.id, email: user.email });
    res.status(201).json({
      token,
      user: {
        id: user.id,
        uid: user.uid,
        email: user.email,
        fullName: user.fullName,
        isSuperAdmin: user.isSuperAdmin,
        status: user.status,
      },
    });
  } catch (err) {
    if (err instanceof z.ZodError) {
      res.status(400).json({ error: err.issues[0]?.message || 'Invalid password setup details.' });
      return;
    }
    console.error('Password setup failed:', err);
    res.status(500).json({ error: 'Unable to complete password setup.' });
  }
});

router.post('/auth/login', async (req, res) => {
  try {
    const body = z
      .object({
        email: z.string().trim().email().transform((v) => v.toLowerCase()),
        password: z.string().min(1, 'Password is required.').max(128),
      })
      .parse(req.body ?? {});

    const [user] = await db.select().from(users).where(eq(users.email, body.email)).limit(1);
    if (!user) {
      await recordLoginEvent({
        userId: null,
        email: body.email,
        eventType: 'LOGIN_DENIED',
        ipAddress: req.ip ?? null,
        userAgent: req.get('user-agent') ?? null,
      });
      res.status(401).json({ error: 'Invalid email or password.' });
      return;
    }

    if (user.status !== 'ACTIVE') {
      await recordLoginEvent({
        userId: user.id,
        email: user.email,
        eventType: 'LOGIN_DENIED',
        ipAddress: req.ip ?? null,
        userAgent: req.get('user-agent') ?? null,
      });
      res.status(403).json({
        error: `Account is ${user.status.toLowerCase()}. Contact your Mutamark ERP administrator.`,
      });
      return;
    }

    const envPasscode = process.env['ADMIN_LOGIN_PASSCODE']?.trim();
    let authenticated = false;

    if (envPasscode && user.isSuperAdmin && safeTimingEqualText(body.password, envPasscode)) {
      authenticated = true;
    } else {
      const [cred] = await db
        .select()
        .from(userCredentials)
        .where(eq(userCredentials.userId, user.id))
        .limit(1);
      if (cred && verifyPassword(body.password, cred.passwordHash)) {
        authenticated = true;
      }
    }

    if (!authenticated) {
      await recordLoginEvent({
        userId: user.id,
        email: user.email,
        eventType: 'LOGIN_DENIED',
        ipAddress: req.ip ?? null,
        userAgent: req.get('user-agent') ?? null,
      });
      res.status(401).json({ error: 'Invalid email or password.' });
      return;
    }

    await db
      .update(users)
      .set({ lastLoginAt: new Date(), updatedAt: new Date() })
      .where(eq(users.id, user.id));

    await recordLoginEvent({
      userId: user.id,
      email: user.email,
      eventType: 'LOGIN_SUCCESS',
      ipAddress: req.ip ?? null,
      userAgent: req.get('user-agent') ?? null,
    });

    const token = signSessionToken({ id: user.id, email: user.email });
    res.json({
      token,
      user: {
        id: user.id,
        uid: user.uid,
        email: user.email,
        fullName: user.fullName,
        isSuperAdmin: user.isSuperAdmin,
        status: user.status,
      },
    });
  } catch (err) {
    if (err instanceof z.ZodError) {
      res.status(400).json({ error: err.issues[0]?.message || 'Enter a valid email and password.' });
      return;
    }
    console.error('Email/password login failed:', err);
    res.status(500).json({ error: 'Unable to sign in right now.' });
  }
});

export default router;
