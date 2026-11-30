import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import type { AddressInfo } from 'node:net';
import {
  generateRecoveryKey,
  generateSessionToken,
  hashPassword,
  hashRecoveryKey,
  hashSessionToken,
  verifyPassword,
  verifyRecoveryKey,
} from './crypto';
import { SlidingWindowRateLimiter } from './rateLimit';
import { loadServerConfig, normalizeSupabaseUrl } from '../env';
import { LocalDevAuthRepository } from '../db/localDevRepo';
import { classifySupabaseError, DatabaseConfigurationError } from '../db/supabaseError';
import { createApp } from '../app';
import { registerSchema, usernameSchema } from '../../shared/schemas';

test('username schema normalizes case/whitespace and rejects emails', () => {
  const valid = usernameSchema.parse('  Student_01  ');
  assert.equal(valid, 'student_01');

  const emailAttempt = usernameSchema.safeParse('student@example.com');
  assert.equal(emailAttempt.success, false);

  const registerMatch = registerSchema.safeParse({
    username: 'TestUser',
    password: 'Password1!',
    confirmPassword: 'Password2!',
  });
  assert.equal(registerMatch.success, false);
});

test('scrypt password hashing and verification', async () => {
  const hash = await hashPassword('StudyPass123!');
  assert.ok(hash.startsWith('scrypt$'));
  assert.equal(await verifyPassword('StudyPass123!', hash), true);
  assert.equal(await verifyPassword('WrongPass123!', hash), false);
});

test('recovery key generation normalizes formatting and verifies securely', async () => {
  const key = generateRecoveryKey();
  assert.match(key, /^FN-[A-Z0-9]{4}(-[A-Z0-9]{4}){5}$/);

  const hash = await hashRecoveryKey(key);
  assert.equal(await verifyRecoveryKey(key, hash), true);
  assert.equal(await verifyRecoveryKey(key.toLowerCase().replace(/-/g, ' '), hash), true);
  assert.equal(await verifyRecoveryKey('FN-AAAA-BBBB-CCCC-DDDD-EEEE-FFFF', hash), false);
});

test('session tokens hash deterministically with SHA-256', () => {
  const token = generateSessionToken();
  assert.ok(token.length >= 32);
  const hashA = hashSessionToken(token);
  const hashB = hashSessionToken(token);
  assert.equal(hashA, hashB);
  assert.notEqual(hashA, token);
});

test('sliding window rate limiter blocks after max attempts', () => {
  const limiter = new SlidingWindowRateLimiter(3, 60_000);
  const base = 1_000_000;
  assert.equal(limiter.check('ip1', base).allowed, true);
  assert.equal(limiter.check('ip1', base + 100).allowed, true);
  assert.equal(limiter.check('ip1', base + 200).allowed, true);
  const blocked = limiter.check('ip1', base + 300);
  assert.equal(blocked.allowed, false);
  assert.ok(blocked.retryAfterSeconds >= 1);
  assert.equal(limiter.check('ip1', base + 61_000).allowed, true);
});

test('env validation enforces Supabase credentials in production', () => {
  assert.throws(
    () =>
      loadServerConfig({
        NODE_ENV: 'production',
        SUPABASE_URL: '',
        SUPABASE_SERVICE_ROLE_KEY: '',
      }),
    /Missing required production environment variables/
  );

  const prodConfig = loadServerConfig({
    NODE_ENV: 'production',
    SUPABASE_URL: 'https://example.supabase.co',
    SUPABASE_SERVICE_ROLE_KEY: 'service-role-placeholder',
  });
  assert.equal(prodConfig.backendMode, 'supabase');
  assert.equal(prodConfig.dailyNoteQuota, 6);
});

test('normalizeSupabaseUrl strips /rest/v1 paths, quotes, and converts dashboard URLs', () => {
  assert.equal(
    normalizeSupabaseUrl('https://projref123.supabase.co/rest/v1/'),
    'https://projref123.supabase.co'
  );
  assert.equal(
    normalizeSupabaseUrl('"https://projref123.supabase.co/auth/v1"'),
    'https://projref123.supabase.co'
  );
  assert.equal(
    normalizeSupabaseUrl('https://supabase.com/dashboard/project/projref123/settings/api'),
    'https://projref123.supabase.co'
  );
  assert.equal(
    normalizeSupabaseUrl('https://custom-proxy.example.com/supabase/rest/v1'),
    'https://custom-proxy.example.com/supabase'
  );
});

test('classifySupabaseError identifies missing schema, bad key, RLS, and bad URL safely', () => {
  const missingTable = classifySupabaseError('Failed to query user', {
    code: 'PGRST205',
    message: "Could not find the table 'public.users' in the schema cache",
  });
  assert.ok(missingTable instanceof DatabaseConfigurationError);
  assert.match(missingTable.message, /0001_initial_schema\.sql/);

  const badKey = classifySupabaseError('Failed to query user', {
    message: 'Invalid API key',
  });
  assert.ok(badKey instanceof DatabaseConfigurationError);
  assert.match(badKey.message, /SUPABASE_SERVICE_ROLE_KEY/);

  const rlsDenied = classifySupabaseError('Failed to create user', {
    code: '42501',
    message: 'new row violates row-level security policy for table "users"',
  });
  assert.ok(rlsDenied instanceof DatabaseConfigurationError);
  assert.match(rlsDenied.message, /service_role/);

  const badPath = classifySupabaseError('Failed to query user', {
    message: 'Invalid path specified in request URL',
  });
  assert.ok(badPath instanceof DatabaseConfigurationError);
  assert.match(badPath.message, /SUPABASE_URL/);
});

test('end-to-end Phase 1 auth routes: register, duplicate rejection, protected routes, logout, recovery rotation, CSRF', async () => {
  const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'folionote-test-'));
  const storePath = path.join(tempDir, 'auth-store.json');
  const repo = new LocalDevAuthRepository(storePath);
  const config = loadServerConfig({
    NODE_ENV: 'test',
    ALLOW_LOCAL_DEV_STORE: 'true',
  });
  const app = createApp({ repo, config });

  const server = http.createServer(app);
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const { port } = server.address() as AddressInfo;
  const baseUrl = `http://127.0.0.1:${port}`;

  try {
    // 1. Unauthenticated /api/auth/me returns 401
    const unauthRes = await fetch(`${baseUrl}/api/auth/me`);
    assert.equal(unauthRes.status, 401);

    // 2. CSRF protection blocks state-changing POST without Origin or X-Requested-With
    const csrfBlocked = await fetch(`${baseUrl}/api/auth/login`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ username: 'anyone', password: 'Password1!' }),
    });
    assert.equal(csrfBlocked.status, 403);

    // 3. Register new account with dark theme preference
    const regRes = await fetch(`${baseUrl}/api/auth/register`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'X-Requested-With': 'FolioNote',
      },
      body: JSON.stringify({
        username: 'Alex_Student',
        password: 'StudyPassword1!',
        confirmPassword: 'StudyPassword1!',
        theme: 'dark',
      }),
    });
    assert.equal(regRes.status, 201);
    const setCookie = regRes.headers.get('set-cookie') ?? '';
    assert.ok(setCookie.includes('fn_session='));
    assert.ok(setCookie.includes('HttpOnly'));

    const cookiePair = setCookie.split(';')[0];
    const regBody = (await regRes.json()) as {
      user: { id: string; username: string };
      profile: { theme: string };
      recoveryKey: string;
    };
    assert.equal(regBody.user.username, 'alex_student');
    assert.equal(regBody.profile.theme, 'dark');
    assert.match(regBody.recoveryKey, /^FN-/);

    // 4. Duplicate normalized username returns 409
    const dupRes = await fetch(`${baseUrl}/api/auth/register`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'X-Requested-With': 'FolioNote',
      },
      body: JSON.stringify({
        username: 'ALEX_STUDENT',
        password: 'StudyPassword1!',
        confirmPassword: 'StudyPassword1!',
        theme: 'light',
      }),
    });
    assert.equal(dupRes.status, 409);

    // 5. Authenticated /api/auth/me succeeds and preserves theme
    const meRes = await fetch(`${baseUrl}/api/auth/me`, {
      headers: { Cookie: cookiePair },
    });
    assert.equal(meRes.status, 200);
    const meBody = (await meRes.json()) as {
      user: { username: string };
      profile: { theme: string };
    };
    assert.equal(meBody.user.username, 'alex_student');
    assert.equal(meBody.profile.theme, 'dark');

    // 6. Logout revokes session
    const logoutRes = await fetch(`${baseUrl}/api/auth/logout`, {
      method: 'POST',
      headers: {
        Cookie: cookiePair,
        'X-Requested-With': 'FolioNote',
      },
    });
    assert.equal(logoutRes.status, 200);

    const meAfterLogout = await fetch(`${baseUrl}/api/auth/me`, {
      headers: { Cookie: cookiePair },
    });
    assert.equal(meAfterLogout.status, 401);

    // 7. Wrong password rejected with generic message
    const badLogin = await fetch(`${baseUrl}/api/auth/login`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'X-Requested-With': 'FolioNote',
      },
      body: JSON.stringify({
        username: 'alex_student',
        password: 'WrongPassword1!',
      }),
    });
    assert.equal(badLogin.status, 401);
    const badLoginBody = (await badLogin.json()) as { error: string };
    assert.equal(badLoginBody.error, 'Invalid username or password.');

    // 8. Recovery reset rotates recovery key and updates password
    const recoverRes = await fetch(`${baseUrl}/api/auth/recover`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'X-Requested-With': 'FolioNote',
      },
      body: JSON.stringify({
        username: 'alex_student',
        recoveryKey: regBody.recoveryKey,
        newPassword: 'NewStudyPassword2!',
        confirmNewPassword: 'NewStudyPassword2!',
      }),
    });
    assert.equal(recoverRes.status, 200);
    const recoverBody = (await recoverRes.json()) as {
      recovered: boolean;
      newRecoveryKey: string;
    };
    assert.equal(recoverBody.recovered, true);
    assert.notEqual(recoverBody.newRecoveryKey, regBody.recoveryKey);

    // Old password now fails; new password succeeds
    const oldPassLogin = await fetch(`${baseUrl}/api/auth/login`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'X-Requested-With': 'FolioNote',
      },
      body: JSON.stringify({
        username: 'alex_student',
        password: 'StudyPassword1!',
      }),
    });
    assert.equal(oldPassLogin.status, 401);

    const newPassLogin = await fetch(`${baseUrl}/api/auth/login`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'X-Requested-With': 'FolioNote',
      },
      body: JSON.stringify({
        username: 'alex_student',
        password: 'NewStudyPassword2!',
      }),
    });
    assert.equal(newPassLogin.status, 200);
  } finally {
    await new Promise<void>((resolve) => server.close(() => resolve()));
    fs.rmSync(tempDir, { recursive: true, force: true });
  }
});

test('session cookie sets Secure; SameSite=None; Partitioned for HTTPS Origin behind HTTP proxy', async () => {
  const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'folionote-cookie-test-'));
  const repo = new LocalDevAuthRepository(path.join(tempDir, 'auth.json'));
  const config = loadServerConfig({
    NODE_ENV: 'test',
    APP_URL: 'https://ais-dev-example.run.app',
    ALLOW_LOCAL_DEV_STORE: 'true',
  });
  const app = createApp({ repo, config });
  const server = http.createServer(app);
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const { port } = server.address() as AddressInfo;
  const baseUrl = `http://127.0.0.1:${port}`;

  try {
    const httpsOriginRes = await fetch(`${baseUrl}/api/auth/register`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'X-Requested-With': 'FolioNote',
        Origin: 'https://ais-dev-example.run.app',
      },
      body: JSON.stringify({
        username: 'iframe_student',
        password: 'StudyPassword1!',
        confirmPassword: 'StudyPassword1!',
        theme: 'light',
      }),
    });
    assert.equal(httpsOriginRes.status, 201);
    const cookieHeader = httpsOriginRes.headers.get('set-cookie') ?? '';
    assert.match(cookieHeader, /Secure/);
    assert.match(cookieHeader, /SameSite=None/);
    assert.match(cookieHeader, /Partitioned/);

    const localHttpRes = await fetch(`${baseUrl}/api/auth/logout`, {
      method: 'POST',
      headers: {
        'X-Requested-With': 'FolioNote',
      },
    });
    assert.equal(localHttpRes.status, 200);
    const localCookie = localHttpRes.headers.get('set-cookie') ?? '';
    assert.match(localCookie, /SameSite=Lax/);
    assert.doesNotMatch(localCookie, /SameSite=None/);
  } finally {
    await new Promise<void>((resolve) => server.close(() => resolve()));
    fs.rmSync(tempDir, { recursive: true, force: true });
  }
});

