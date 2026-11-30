import { Router, type Request, type Response, type NextFunction } from 'express';
import {
  generateRecoveryKey,
  generateSessionToken,
  hashPassword,
  hashRecoveryKey,
  hashSessionToken,
  simulatePasswordVerify,
  verifyPassword,
  verifyRecoveryKey,
} from '../auth/crypto';
import { SlidingWindowRateLimiter } from '../auth/rateLimit';
import { ConflictError, type AuthRepository } from '../db/types';
import type { ServerConfig } from '../env';
import {
  clearSessionCookie,
  createRequireAuth,
  parseCookies,
  SESSION_COOKIE_NAME,
  setSessionCookie,
} from '../middleware/auth';
import {
  loginSchema,
  recoverPasswordSchema,
  registerSchema,
  updateThemeSchema,
} from '../../shared/schemas';

function getClientKey(req: Request, suffix: string): string {
  const forwarded = req.headers['x-forwarded-for'];
  const ip =
    (typeof forwarded === 'string' ? forwarded.split(',')[0].trim() : '') ||
    req.ip ||
    'unknown';
  return `${ip}:${suffix}`;
}

export function createAuthRouter(repo: AuthRepository, config: ServerConfig): Router {
  const router = Router();
  const requireAuth = createRequireAuth(repo);

  const registerLimiter = new SlidingWindowRateLimiter(10, 15 * 60 * 1000);
  const loginLimiter = new SlidingWindowRateLimiter(15, 15 * 60 * 1000);
  const recoverLimiter = new SlidingWindowRateLimiter(8, 15 * 60 * 1000);

  const sessionExpiryIso = () =>
    new Date(Date.now() + config.sessionTtlDays * 24 * 60 * 60 * 1000).toISOString();

  router.post('/auth/register', async (req: Request, res: Response, next: NextFunction) => {
    try {
      const rate = registerLimiter.check(getClientKey(req, 'register'));
      if (!rate.allowed) {
        res.setHeader('Retry-After', String(rate.retryAfterSeconds));
        res.status(429).json({
          error: `Too many registration attempts. Try again in ${rate.retryAfterSeconds} seconds.`,
        });
        return;
      }

      const parsed = registerSchema.safeParse(req.body);
      if (!parsed.success) {
        res.status(400).json({
          error: parsed.error.issues[0]?.message ?? 'Invalid registration details.',
          fieldErrors: parsed.error.flatten().fieldErrors,
        });
        return;
      }

      const { username, password, theme } = parsed.data;
      const passwordHash = await hashPassword(password);
      const recoveryKey = generateRecoveryKey();
      const recoveryKeyHash = await hashRecoveryKey(recoveryKey);

      const { user, profile } = await repo.createUserWithProfile({
        username,
        passwordHash,
        recoveryKeyHash,
        theme,
      });

      const rawToken = generateSessionToken();
      const tokenHash = hashSessionToken(rawToken);
      const expiresAt = sessionExpiryIso();
      await repo.createSession({ userId: user.id, tokenHash, expiresAt });

      setSessionCookie(res, req, rawToken, expiresAt, config.appUrl);
      res.status(201).json({
        user,
        profile,
        recoveryKey,
      });
    } catch (error) {
      if (error instanceof ConflictError) {
        res.status(409).json({
          error: 'Could not complete registration with that username. Please choose a different username.',
        });
        return;
      }
      next(error);
    }
  });

  router.post('/auth/login', async (req: Request, res: Response, next: NextFunction) => {
    try {
      const rate = loginLimiter.check(getClientKey(req, 'login'));
      if (!rate.allowed) {
        res.setHeader('Retry-After', String(rate.retryAfterSeconds));
        res.status(429).json({
          error: `Too many sign-in attempts. Try again in ${rate.retryAfterSeconds} seconds.`,
        });
        return;
      }

      const parsed = loginSchema.safeParse(req.body);
      if (!parsed.success) {
        res.status(400).json({ error: 'Username and password are required.' });
        return;
      }

      const { username, password } = parsed.data;
      const user = await repo.findUserByUsername(username);
      if (!user || user.deletionStatus !== 'active') {
        await simulatePasswordVerify(password);
        res.status(401).json({ error: 'Invalid username or password.' });
        return;
      }

      const valid = await verifyPassword(password, user.passwordHash);
      if (!valid) {
        res.status(401).json({ error: 'Invalid username or password.' });
        return;
      }

      const profile = (await repo.getProfile(user.id)) ?? {
        userId: user.id,
        theme: 'light' as const,
        updatedAt: user.createdAt,
      };

      const rawToken = generateSessionToken();
      const tokenHash = hashSessionToken(rawToken);
      const expiresAt = sessionExpiryIso();
      await repo.createSession({ userId: user.id, tokenHash, expiresAt });

      setSessionCookie(res, req, rawToken, expiresAt, config.appUrl);
      res.json({
        user: {
          id: user.id,
          username: user.username,
          createdAt: user.createdAt,
        },
        profile,
      });
    } catch (error) {
      next(error);
    }
  });

  router.post('/auth/logout', async (req: Request, res: Response, next: NextFunction) => {
    try {
      const cookies = parseCookies(req.headers.cookie);
      const rawToken = cookies[SESSION_COOKIE_NAME];
      if (rawToken) {
        await repo.revokeSessionByTokenHash(hashSessionToken(rawToken));
      }
      clearSessionCookie(res, req, config.appUrl);
      res.json({ ok: true });
    } catch (error) {
      next(error);
    }
  });

  router.get('/auth/session', async (req: Request, res: Response, next: NextFunction) => {
    try {
      const cookies = parseCookies(req.headers.cookie);
      const rawToken = cookies[SESSION_COOKIE_NAME];
      if (!rawToken) {
        res.json({ authenticated: false, user: null, profile: null });
        return;
      }

      const tokenHash = hashSessionToken(rawToken);
      const found = await repo.findActiveSessionWithUser(tokenHash);
      if (!found) {
        clearSessionCookie(res, req, config.appUrl);
        res.json({ authenticated: false, user: null, profile: null });
        return;
      }

      void repo.touchSession(found.session.id).catch(() => {});
      res.json({
        authenticated: true,
        user: found.user,
        profile: found.profile,
      });
    } catch (error) {
      next(error);
    }
  });

  router.get('/auth/me', requireAuth, (req: Request, res: Response) => {
    res.json({
      user: req.auth!.user,
      profile: req.auth!.profile,
    });
  });

  router.post('/auth/recover', async (req: Request, res: Response, next: NextFunction) => {
    try {
      const rate = recoverLimiter.check(getClientKey(req, 'recover'));
      if (!rate.allowed) {
        res.setHeader('Retry-After', String(rate.retryAfterSeconds));
        res.status(429).json({
          error: `Too many recovery attempts. Try again in ${rate.retryAfterSeconds} seconds.`,
        });
        return;
      }

      const parsed = recoverPasswordSchema.safeParse(req.body);
      if (!parsed.success) {
        res.status(400).json({
          error: parsed.error.issues[0]?.message ?? 'Invalid recovery details.',
          fieldErrors: parsed.error.flatten().fieldErrors,
        });
        return;
      }

      const { username, recoveryKey, newPassword } = parsed.data;
      const user = await repo.findUserByUsername(username);
      if (!user || user.deletionStatus !== 'active') {
        await simulatePasswordVerify(recoveryKey);
        res.status(401).json({ error: 'Invalid username or recovery key.' });
        return;
      }

      const keyValid = await verifyRecoveryKey(recoveryKey, user.recoveryKeyHash);
      if (!keyValid) {
        res.status(401).json({ error: 'Invalid username or recovery key.' });
        return;
      }

      const nextPasswordHash = await hashPassword(newPassword);
      const nextRecoveryKey = generateRecoveryKey();
      const nextRecoveryKeyHash = await hashRecoveryKey(nextRecoveryKey);

      await repo.updatePasswordAndRecoveryKey({
        userId: user.id,
        passwordHash: nextPasswordHash,
        recoveryKeyHash: nextRecoveryKeyHash,
      });

      // Revoke every existing session on credential reset
      await repo.revokeAllUserSessions(user.id);
      clearSessionCookie(res, req, config.appUrl);

      res.json({
        recovered: true,
        newRecoveryKey: nextRecoveryKey,
      });
    } catch (error) {
      next(error);
    }
  });

  router.patch('/profile/theme', requireAuth, async (req: Request, res: Response, next: NextFunction) => {
    try {
      const parsed = updateThemeSchema.safeParse(req.body);
      if (!parsed.success) {
        res.status(400).json({ error: 'Invalid theme selection.' });
        return;
      }

      const profile = await repo.updateTheme(req.auth!.user.id, parsed.data.theme);
      res.json({ profile });
    } catch (error) {
      next(error);
    }
  });

  return router;
}
