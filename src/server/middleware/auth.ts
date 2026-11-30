import type { NextFunction, Request, Response } from 'express';
import { hashSessionToken } from '../auth/crypto';
import type { AuthRepository, StoredSession } from '../db/types';
import type { PublicUser, UserProfile } from '../../shared/schemas';

export const SESSION_COOKIE_NAME = 'fn_session';

export interface AuthContext {
  user: PublicUser;
  profile: UserProfile;
  session: StoredSession;
}

declare global {
  namespace Express {
    interface Request {
      auth?: AuthContext;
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
  const parts = [
    `${SESSION_COOKIE_NAME}=${encodeURIComponent(rawToken)}`,
    'Path=/',
    'HttpOnly',
    `Max-Age=${maxAgeSec}`,
  ];

  if (isHttpsRequest(req, appUrl)) {
    parts.push('Secure', 'SameSite=None', 'Partitioned');
  } else {
    parts.push('SameSite=Lax');
  }

  res.append('Set-Cookie', parts.join('; '));
}

export function clearSessionCookie(res: Response, req: Request, appUrl = ''): void {
  const parts = [
    `${SESSION_COOKIE_NAME}=`,
    'Path=/',
    'HttpOnly',
    'Max-Age=0',
  ];

  if (isHttpsRequest(req, appUrl)) {
    parts.push('Secure', 'SameSite=None', 'Partitioned');
  } else {
    parts.push('SameSite=Lax');
  }

  res.append('Set-Cookie', parts.join('; '));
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
