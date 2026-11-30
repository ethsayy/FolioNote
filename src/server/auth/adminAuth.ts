import crypto from 'node:crypto';
import type { Request, Response } from 'express';
import {
  generateSessionToken,
  hashSessionToken,
  simulatePasswordVerify,
  verifyPassword,
} from './crypto';
import { DatabaseConfigurationError } from '../db/supabaseError';
import type { AuthRepository } from '../db/types';
import type { ServerConfig } from '../env';
import {
  clearSessionCookie,
  createStatelessAdminToken,
  setAdminSessionCookie,
} from '../middleware/auth';

export function constantTimeEqualsSecret(input: string, expected: string): boolean {
  const inputDigest = crypto.createHash('sha256').update(input).digest();
  const expectedDigest = crypto.createHash('sha256').update(expected).digest();
  return crypto.timingSafeEqual(inputDigest, expectedDigest);
}

export async function getAdminSetupStatus(
  repo: AuthRepository,
  config: ServerConfig
): Promise<{
  envPasswordConfigured: boolean;
  needsSetup: boolean;
}> {
  if (config.adminPassword) {
    return { envPasswordConfigured: true, needsSetup: false };
  }
  const stored = await repo.getAdminCredential(config.adminUsername);
  return {
    envPasswordConfigured: false,
    needsSetup: !stored,
  };
}

export async function verifyAdminPassword(
  config: ServerConfig,
  repo: AuthRepository,
  username: string,
  password: string
): Promise<{ valid: boolean; needsSetup: boolean }> {
  if (username !== config.adminUsername) {
    await simulatePasswordVerify(password);
    return { valid: false, needsSetup: false };
  }

  if (config.adminPassword) {
    return {
      valid: constantTimeEqualsSecret(password, config.adminPassword),
      needsSetup: false,
    };
  }

  const stored = await repo.getAdminCredential(config.adminUsername);
  if (!stored) {
    await simulatePasswordVerify(password);
    return { valid: false, needsSetup: true };
  }

  const valid = await verifyPassword(password, stored.passwordHash);
  return { valid, needsSetup: false };
}

export async function issueAdminSession(
  req: Request,
  res: Response,
  repo: AuthRepository,
  config: ServerConfig
): Promise<void> {
  const expiresAt = new Date(
    Date.now() + Math.min(config.sessionTtlDays, 7) * 24 * 60 * 60 * 1000
  ).toISOString();

  // Revoke any active student session cookie when signing in as admin
  clearSessionCookie(res, req, config.appUrl);

  const rawToken = generateSessionToken();
  const tokenHash = hashSessionToken(rawToken);
  try {
    await repo.createAdminSession({
      username: config.adminUsername,
      tokenHash,
      expiresAt,
    });
    setAdminSessionCookie(res, req, rawToken, expiresAt, config.appUrl);
  } catch (err) {
    // If ADMIN_PASSWORD env override is configured before migration 0005 is applied,
    // allow signed stateless admin token fallback so admin access is never locked out.
    if (config.adminPassword && err instanceof DatabaseConfigurationError) {
      const statelessToken = createStatelessAdminToken(
        config.adminUsername,
        expiresAt,
        config
      );
      setAdminSessionCookie(res, req, statelessToken, expiresAt, config.appUrl);
      return;
    }
    throw err;
  }
}
