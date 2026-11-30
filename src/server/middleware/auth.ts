import crypto from 'node:crypto';
import type { NextFunction, Request, Response } from 'express';
import { hashSessionToken } from '../auth/crypto';
import type { AuthRepository, StoredSession } from '../db/types';
import type { ServerConfig } from '../env';
import type { PublicUser, UserProfile } from '../../shared/schemas';

export const SESSION_COOKIE_NAME = 'fn_session';
export const ADMIN_SESSION_COOKIE_NAME = 'fn_admin_session';

const EPHEMERAL_ADMIN_HMAC_SECRET = crypto.randomBytes(32).toString('hex');

export interface AuthContext {
  user: PublicUser;
  profile: UserProfile;
  session: StoredSession;
}

export interface AdminAuthContext {
  username: string;
  sessionId: string;
}

declare global {
  namespace Express {
    interface Request {
      auth?: AuthContext;
      adminAuth?: AdminAuthContext;
    }
  }
}

export function parseCookies(cookieHeader: string | undefined): Record<string, string> {
  if (!cookieHeader) return {};
  const result: Record<string, string> = {};
  for (const part of cookieHeader.split(';')) {
    const idx = part.indexOf('=');
    if (idx <= 0) continue;
    const key = part.slice(0, idx).trim();
    const val = part.slice(idx + 1).trim();
    if (key) {
      try {
        result[key] = decodeURIComponent(val);
      } catch {
        result[key] = val;
      }
    }
  }
  return result;
}

function isLocalHostname(hostHeader: string): boolean {
  const hostOnly = hostHeader.split(':')[0].trim().toLowerCase();
  return hostOnly === 'localhost' || hostOnly === '127.0.0.1' || hostOnly === '::1';
}

export function isHttpsRequest(req: Request, appUrl = ''): boolean {
  const forwardedProto = req.headers['x-forwarded-proto'];
  if (typeof forwardedProto === 'string') {
    const firstProto = forwardedProto.split(',')[0].trim().toLowerCase();
    if (firstProto === 'https') return true;
  }

  const forwarded = req.headers.forwarded;
  if (typeof forwarded === 'string' && /proto=https\b/i.test(forwarded)) {
    return true;
  }

  if (String(req.headers['x-forwarded-ssl'] ?? '').toLowerCase() === 'on') {
    return true;
  }

  if (req.secure || req.protocol === 'https') {
    return true;
  }

  const origin = req.headers.origin;
  if (typeof origin === 'string' && origin.toLowerCase().startsWith('https://')) {
    return true;
  }

  const referer = req.headers.referer;
  if (typeof referer === 'string' && referer.toLowerCase().startsWith('https://')) {
    return true;
  }

  const forwardedHost = req.headers['x-forwarded-host'];
  const effectiveHost =
    (typeof forwardedHost === 'string' ? forwardedHost.split(',')[0].trim() : '') ||
    req.headers.host ||
    '';

  if (
    appUrl.toLowerCase().startsWith('https://') &&
    effectiveHost &&
    !isLocalHostname(effectiveHost)
  ) {
    return true;
  }

  return false;
}

function setNamedCookie(
  res: Response,
  req: Request,
  name: string,
  value: string,
  maxAgeSec: number,
  appUrl = ''
): void {
  const safeMaxAge = Number.isFinite(maxAgeSec) ? Math.max(0, Math.floor(maxAgeSec)) : 0;
  const parts = [
    `${name}=${encodeURIComponent(value)}`,
    'Path=/',
    'HttpOnly',
    `Max-Age=${safeMaxAge}`,
  ];

  if (isHttpsRequest(req, appUrl)) {
    parts.push('Secure', 'SameSite=None', 'Partitioned');
  } else {
    parts.push('SameSite=Lax');
  }

  res.append('Set-Cookie', parts.join('; '));
}

export function setSessionCookie(
  res: Response,
  req: Request,
  rawToken: string,
  expiresAtIso: string,
  appUrl = ''
): void {
  const maxAgeSec = Math.max(
    0,
    Math.floor((Date.parse(expiresAtIso) - Date.now()) / 1000)
  );
  setNamedCookie(res, req, SESSION_COOKIE_NAME, rawToken, maxAgeSec, appUrl);
}

export function clearSessionCookie(res: Response, req: Request, appUrl = ''): void {
  setNamedCookie(res, req, SESSION_COOKIE_NAME, '', 0, appUrl);
}

export function setAdminSessionCookie(
  res: Response,
  req: Request,
  rawToken: string,
  expiresAtIso: string,
  appUrl = ''
): void {
  const maxAgeSec = Math.max(
    0,
    Math.floor((Date.parse(expiresAtIso) - Date.now()) / 1000)
  );
  setNamedCookie(res, req, ADMIN_SESSION_COOKIE_NAME, rawToken, maxAgeSec, appUrl);
}

export function clearAdminSessionCookie(res: Response, req: Request, appUrl = ''): void {
  setNamedCookie(res, req, ADMIN_SESSION_COOKIE_NAME, '', 0, appUrl);
}

function getAdminHmacSecret(config: ServerConfig): string {
  const envSecret = process.env.ADMIN_SESSION_SECRET?.trim();
  if (envSecret) return envSecret;
  if (config.adminPassword) {
    return crypto
      .createHash('sha256')
      .update(`folionote-admin:${config.adminUsername}:${config.adminPassword}`)
      .digest('hex');
  }
  return EPHEMERAL_ADMIN_HMAC_SECRET;
}

export function createStatelessAdminToken(
  username: string,
  expiresAtIso: string,
  config: ServerConfig
): string {
  const expMs = Date.parse(expiresAtIso);
  const nonce = crypto.randomBytes(12).toString('hex');
  const payload = Buffer.from(JSON.stringify({ u: username, exp: expMs, n: nonce }), 'utf8').toString(
    'base64url'
  );
  const sig = crypto
    .createHmac('sha256', getAdminHmacSecret(config))
    .update(payload)
    .digest('base64url');
  return `stateless.${payload}.${sig}`;
}

export function verifyStatelessAdminToken(
  rawToken: string,
  config: ServerConfig
): { username: string; sessionId: string } | null {
  if (!config.adminPassword || !rawToken.startsWith('stateless.')) {
    return null;
  }
  const parts = rawToken.split('.');
  if (parts.length !== 3) return null;
  const [, payload, sig] = parts;
  const expectedSig = crypto
    .createHmac('sha256', getAdminHmacSecret(config))
    .update(payload)
    .digest('base64url');

  const sigBuf = Buffer.from(sig);
  const expectedBuf = Buffer.from(expectedSig);
  if (sigBuf.length !== expectedBuf.length || !crypto.timingSafeEqual(sigBuf, expectedBuf)) {
    return null;
  }

  try {
    const decoded = JSON.parse(Buffer.from(payload, 'base64url').toString('utf8')) as {
      u?: string;
      exp?: number;
      n?: string;
    };
    if (
      typeof decoded.u !== 'string' ||
      decoded.u !== config.adminUsername ||
      typeof decoded.exp !== 'number' ||
      decoded.exp <= Date.now()
    ) {
      return null;
    }
    return {
      username: decoded.u,
      sessionId: `stateless:${decoded.n ?? 'session'}`,
    };
  } catch {
    return null;
  }
}

export function verifyCsrfOrigin(appUrl: string) {
  return (req: Request, res: Response, next: NextFunction): void => {
    const method = req.method.toUpperCase();
    if (method === 'GET' || method === 'HEAD' || method === 'OPTIONS') {
      next();
      return;
    }

    const origin = req.headers.origin;
    const referer = req.headers.referer;
    const forwardedHost = req.headers['x-forwarded-host'];
    const hostHeader =
      (typeof forwardedHost === 'string' ? forwardedHost.split(',')[0].trim() : '') ||
      req.headers.host ||
      '';

    const allowedHosts = new Set<string>();
    if (hostHeader) allowedHosts.add(hostHeader.toLowerCase());
    if (appUrl) {
      try {
        allowedHosts.add(new URL(appUrl).host.toLowerCase());
      } catch {
        // Ignore malformed APP_URL
      }
    }

    let sourceHost: string | null = null;
    if (typeof origin === 'string' && origin !== 'null') {
      try {
        sourceHost = new URL(origin).host.toLowerCase();
      } catch {
        res.status(403).json({ error: 'Invalid request origin.' });
        return;
      }
    } else if (typeof referer === 'string') {
      try {
        sourceHost = new URL(referer).host.toLowerCase();
      } catch {
        res.status(403).json({ error: 'Invalid request referer.' });
        return;
      }
    }

    if (sourceHost && allowedHosts.size > 0 && !allowedHosts.has(sourceHost)) {
      res.status(403).json({ error: 'Cross-origin state-changing request rejected.' });
      return;
    }

    // Require explicit XHR/fetch header or JSON content-type for non-same-origin/missing-origin calls
    const customHeader = req.headers['x-requested-with'];
    if (!sourceHost && customHeader !== 'FolioNote') {
      res.status(403).json({ error: 'Missing required CSRF verification header.' });
      return;
    }

    next();
  };
}

export function createRequireAuth(repo: AuthRepository, appUrl = '') {
  return async (req: Request, res: Response, next: NextFunction): Promise<void> => {
    try {
      const cookies = parseCookies(req.headers.cookie);
      const rawToken = cookies[SESSION_COOKIE_NAME];
      if (!rawToken) {
        res.status(401).json({ error: 'Authentication required.' });
        return;
      }

      const tokenHash = hashSessionToken(rawToken);
      const found = await repo.findActiveSessionWithUser(tokenHash);
      if (!found) {
        clearSessionCookie(res, req, appUrl);
        res.status(401).json({ error: 'Session expired or invalid. Please sign in again.' });
        return;
      }

      req.auth = found;
      // Fire-and-forget session activity touch
      void repo.touchSession(found.session.id).catch(() => {});
      next();
    } catch (error) {
      next(error);
    }
  };
}

export async function resolveAdminSession(
  req: Request,
  repo: AuthRepository,
  config: ServerConfig
): Promise<AdminAuthContext | null> {
  const cookies = parseCookies(req.headers.cookie);
  const rawToken = cookies[ADMIN_SESSION_COOKIE_NAME];
  if (!rawToken) {
    return null;
  }

  if (rawToken.startsWith('stateless.')) {
    return verifyStatelessAdminToken(rawToken, config);
  }

  const tokenHash = hashSessionToken(rawToken);
  const found = await repo.findActiveAdminSession(tokenHash);
  if (!found || found.username !== config.adminUsername) {
    return null;
  }

  void repo.touchAdminSession(found.id).catch(() => {});
  return {
    username: found.username,
    sessionId: found.id,
  };
}

export function createRequireAdmin(repo: AuthRepository, config: ServerConfig) {
  return async (req: Request, res: Response, next: NextFunction): Promise<void> => {
    try {
      const admin = await resolveAdminSession(req, repo, config);
      if (!admin) {
        clearAdminSessionCookie(res, req, config.appUrl);
        res.status(401).json({ error: 'Admin authentication required.' });
        return;
      }
      req.adminAuth = admin;
      next();
    } catch (error) {
      next(error);
    }
  };
}
