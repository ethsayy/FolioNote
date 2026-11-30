import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import type { AddressInfo } from 'node:net';
import { createApp } from '../app';
import { LocalDevAuthRepository } from '../db/localDevRepo';
import { LocalDevNotesRepository } from '../db/notesRepo';
import { LocalDevQuizzesRepository } from '../db/quizzesRepo';
import { LocalDevWorkspaceRepository } from '../db/workspaceRepo';
import { loadServerConfig } from '../env';
import { SlidingWindowRateLimiter } from './rateLimit';

function startTestServer(adminPasswordOverride = '') {
  const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'folionote-admin-test-'));
  const authRepo = new LocalDevAuthRepository(path.join(tempDir, 'auth-store.json'));
  const workspaceRepo = new LocalDevWorkspaceRepository(tempDir);
  const notesRepo = new LocalDevNotesRepository(tempDir);
  const quizzesRepo = new LocalDevQuizzesRepository(tempDir);
  const injectedQuizLimiter = new SlidingWindowRateLimiter(1, 60_000);

  const config = loadServerConfig({
    NODE_ENV: 'test',
    GEMINI_API_KEY: '',
    DAILY_NOTE_QUOTA: '6',
    DAILY_QUIZ_QUOTA: '20',
    ADMIN_USERNAME: 'admin',
    ADMIN_PASSWORD: adminPasswordOverride,
  });

  const app = createApp({
    repo: authRepo,
    workspaceRepo,
    notesRepo,
    quizzesRepo,
    quizzesDeps: { rateLimiter: injectedQuizLimiter },
    config,
  });

  const server = http.createServer(app);
  return new Promise<{
    baseUrl: string;
    authRepo: LocalDevAuthRepository;
    notesRepo: LocalDevNotesRepository;
    quizzesRepo: LocalDevQuizzesRepository;
    injectedQuizLimiter: SlidingWindowRateLimiter;
    close: () => Promise<void>;
  }>((resolve) => {
    server.listen(0, '127.0.0.1', () => {
      const addr = server.address() as AddressInfo;
      resolve({
        baseUrl: `http://127.0.0.1:${addr.port}`,
        authRepo,
        notesRepo,
        quizzesRepo,
        injectedQuizLimiter,
        close: () =>
          new Promise<void>((resClose) => {
            server.close(() => {
              fs.rmSync(tempDir, { recursive: true, force: true });
              resClose();
            });
          }),
      });
    });
  });
}

function mergeCookies(existing: string, res: Response): string {
  const jar = new Map<string, string>();
  for (const part of existing.split(';')) {
    const trimmed = part.trim();
    if (!trimmed) continue;
    const idx = trimmed.indexOf('=');
    if (idx > 0) jar.set(trimmed.slice(0, idx), trimmed.slice(idx + 1));
  }
  const setCookies = res.headers.getSetCookie?.() ?? [];
  for (const raw of setCookies) {
    const pair = raw.split(';')[0] ?? '';
    const idx = pair.indexOf('=');
    if (idx > 0) {
      const k = pair.slice(0, idx).trim();
      const v = pair.slice(idx + 1).trim();
      if (!v) jar.delete(k);
      else jar.set(k, v);
    }
  }
  return Array.from(jar.entries())
    .map(([k, v]) => `${k}=${v}`)
    .join('; ');
}

async function jsonReq(
  baseUrl: string,
  route: string,
  options: { method?: string; body?: unknown; cookie?: string } = {}
) {
  const res = await fetch(`${baseUrl}${route}`, {
    method: options.method ?? 'GET',
    headers: {
      'X-Requested-With': 'FolioNote',
      ...(options.body ? { 'Content-Type': 'application/json' } : {}),
      ...(options.cookie ? { Cookie: options.cookie } : {}),
    },
    body: options.body ? JSON.stringify(options.body) : undefined,
  });
  const data = (await res.json().catch(() => null)) as Record<string, unknown> | null;
  return {
    status: res.status,
    data,
    nextCookie: mergeCookies(options.cookie ?? '', res),
  };
}

test('admin account bootstrap, login, student isolation, and ethsayy limit resets', async () => {
  const ctx = await startTestServer();
  try {
    // 1. "admin" username is reserved from student registration
    const regAdmin = await jsonReq(ctx.baseUrl, '/api/auth/register', {
      method: 'POST',
      body: {
        username: 'admin',
        password: 'StudentPass123!',
        confirmPassword: 'StudentPass123!',
      },
    });
    assert.equal(regAdmin.status, 409);

    // 2. Register student "ethsayy"
    const regUser = await jsonReq(ctx.baseUrl, '/api/auth/register', {
      method: 'POST',
      body: {
        username: 'ethsayy',
        password: 'StudentPass123!',
        confirmPassword: 'StudentPass123!',
      },
    });
    assert.equal(regUser.status, 201);
    const studentCookie = regUser.nextCookie;
    const ethsayyId = (regUser.data!.user as { id: string }).id;

    // 3. Consume note quota (2/6), quiz quota (1/20), and hit quiz rate limiter for ethsayy
    const r1 = await ctx.notesRepo.reserveGenerationQuota({
      userId: ethsayyId,
      dailyLimit: 6,
      idempotencyKey: 'note-1',
    });
    assert.equal(r1.kind, 'reserved');
    if (r1.kind === 'reserved') {
      await ctx.notesRepo.markQuotaSucceeded({
        reservationId: r1.reservationId,
        userId: ethsayyId,
        noteId: 'note-id-1',
      });
    }
    const r2 = await ctx.notesRepo.reserveGenerationQuota({
      userId: ethsayyId,
      dailyLimit: 6,
      idempotencyKey: 'note-2',
    });
    assert.equal(r2.kind, 'reserved');

    const q1 = await ctx.quizzesRepo.reserveQuizQuota({
      userId: ethsayyId,
      dailyLimit: 20,
      idempotencyKey: 'quiz-1',
    });
    assert.equal(q1.kind, 'reserved');
    assert.equal(ctx.injectedQuizLimiter.check(`generate-quiz:${ethsayyId}`).allowed, true);
    assert.equal(ctx.injectedQuizLimiter.check(`generate-quiz:${ethsayyId}`).allowed, false);

    // 4. Student session cannot access admin endpoints
    const forbiddenUsers = await jsonReq(ctx.baseUrl, '/api/admin/users', {
      cookie: studentCookie,
    });
    assert.equal(forbiddenUsers.status, 401);

    const forbiddenReset = await jsonReq(ctx.baseUrl, '/api/admin/limits/reset', {
      method: 'POST',
      cookie: studentCookie,
      body: { username: 'ethsayy', target: 'all' },
    });
    assert.equal(forbiddenReset.status, 401);

    // 5. Admin session initially needs first-run setup
    const initStatus = await jsonReq(ctx.baseUrl, '/api/admin/session');
    assert.equal(initStatus.status, 200);
    assert.equal(initStatus.data?.needsSetup, true);
    assert.equal(initStatus.data?.authenticated, false);

    // 6. Initialize admin account password via /api/admin/bootstrap
    const adminPass = 'AdminVaultPass#2026!';
    const bootstrapRes = await jsonReq(ctx.baseUrl, '/api/admin/bootstrap', {
      method: 'POST',
      body: { password: adminPass, confirmPassword: adminPass },
    });
    assert.equal(bootstrapRes.status, 201);
    assert.equal(bootstrapRes.data?.initialized, true);
    let adminCookie = bootstrapRes.nextCookie;

    // Second bootstrap attempt is permanently locked (409)
    const secondBootstrap = await jsonReq(ctx.baseUrl, '/api/admin/bootstrap', {
      method: 'POST',
      body: { password: 'OtherPassword123!', confirmPassword: 'OtherPassword123!' },
    });
    assert.equal(secondBootstrap.status, 409);

    // 7. Admin can list users safely (no passwordHash / recoveryKeyHash exposed)
    const usersRes = await jsonReq(ctx.baseUrl, '/api/admin/users?search=ethsayy', {
      cookie: adminCookie,
    });
    assert.equal(usersRes.status, 200);
    const listed = usersRes.data?.users as Array<Record<string, unknown>>;
    assert.equal(listed.length, 1);
    assert.equal(listed[0].username, 'ethsayy');
    assert.equal((listed[0].noteQuota as { usedToday: number }).usedToday, 2);
    assert.equal((listed[0].quizQuota as { usedToday: number }).usedToday, 1);
    assert.equal('passwordHash' in listed[0], false);
    assert.equal('recoveryKeyHash' in listed[0], false);

    // 8. Reset note limits only for ethsayy -> note quota becomes 0/6, quiz stays 1/20
    const resetNotesRes = await jsonReq(ctx.baseUrl, '/api/admin/limits/reset', {
      method: 'POST',
      cookie: adminCookie,
      body: { username: 'ethsayy', target: 'notes' },
    });
    assert.equal(resetNotesRes.status, 200);
    assert.equal(resetNotesRes.data?.releasedNoteCount, 2);
    const afterNoteReset = resetNotesRes.data?.user as {
      noteQuota: { usedToday: number; remaining: number };
      quizQuota: { usedToday: number };
    };
    assert.equal(afterNoteReset.noteQuota.usedToday, 0);
    assert.equal(afterNoteReset.noteQuota.remaining, 6);
    assert.equal(afterNoteReset.quizQuota.usedToday, 1);

    // 9. Reset all limits for ethsayy -> clears quizzes + rate limiters too
    const resetAllRes = await jsonReq(ctx.baseUrl, '/api/admin/limits/reset', {
      method: 'POST',
      cookie: adminCookie,
      body: { username: 'ethsayy', target: 'all' },
    });
    assert.equal(resetAllRes.status, 200);
    assert.equal(resetAllRes.data?.releasedQuizCount, 1);
    assert.equal(
      (resetAllRes.data?.user as { quizQuota: { usedToday: number } }).quizQuota.usedToday,
      0
    );
    assert.equal(ctx.injectedQuizLimiter.check(`generate-quiz:${ethsayyId}`).allowed, true);

    // 10. Rotate admin password & verify login via /api/auth/login with username "admin"
    const rotatedPass = 'RotatedAdminPass#99!';
    const rotateRes = await jsonReq(ctx.baseUrl, '/api/admin/rotate-password', {
      method: 'POST',
      cookie: adminCookie,
      body: {
        currentPassword: adminPass,
        newPassword: rotatedPass,
        confirmNewPassword: rotatedPass,
      },
    });
    assert.equal(rotateRes.status, 200);
    assert.equal(rotateRes.data?.rotated, true);

    // Old session should now be revoked
    const staleRes = await jsonReq(ctx.baseUrl, '/api/admin/users', {
      cookie: adminCookie,
    });
    assert.equal(staleRes.status, 401);

    // Sign in on /api/auth/login as "admin"
    const loginViaStudentEndpoint = await jsonReq(ctx.baseUrl, '/api/auth/login', {
      method: 'POST',
      body: { username: 'admin', password: rotatedPass },
    });
    assert.equal(loginViaStudentEndpoint.status, 200);
    assert.equal(loginViaStudentEndpoint.data?.isAdmin, true);
    adminCookie = loginViaStudentEndpoint.nextCookie;

    const authedUsers = await jsonReq(ctx.baseUrl, '/api/admin/users', {
      cookie: adminCookie,
    });
    assert.equal(authedUsers.status, 200);
  } finally {
    await ctx.close();
  }
});

test('ADMIN_PASSWORD env override skips setup and authorizes /api/admin/login', async () => {
  const envSecret = 'EnvConfiguredSecret#42';
  const ctx = await startTestServer(envSecret);
  try {
    const statusRes = await jsonReq(ctx.baseUrl, '/api/admin/session');
    assert.equal(statusRes.status, 200);
    assert.equal(statusRes.data?.needsSetup, false);
    assert.equal(statusRes.data?.envPasswordConfigured, true);

    const badLogin = await jsonReq(ctx.baseUrl, '/api/admin/login', {
      method: 'POST',
      body: { username: 'admin', password: 'WrongPassword!' },
    });
    assert.equal(badLogin.status, 401);

    const goodLogin = await jsonReq(ctx.baseUrl, '/api/admin/login', {
      method: 'POST',
      body: { username: 'admin', password: envSecret },
    });
    assert.equal(goodLogin.status, 200);
    assert.equal(goodLogin.data?.authenticated, true);

    const usersRes = await jsonReq(ctx.baseUrl, '/api/admin/users', {
      cookie: goodLogin.nextCookie,
    });
    assert.equal(usersRes.status, 200);
  } finally {
    await ctx.close();
  }
});
