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
import { executeAccountDeletion } from './accountDeletion';
import { SlidingWindowRateLimiter } from './rateLimit';
import { loadServerConfig, normalizeSupabaseUrl } from '../env';
import { LocalDevAuthRepository } from '../db/localDevRepo';
import { LocalDevNotesRepository } from '../db/notesRepo';
import { LocalDevQuizzesRepository } from '../db/quizzesRepo';
import { LocalDevWorkspaceRepository } from '../db/workspaceRepo';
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

test('POST /api/auth/rotate-recovery-key validates current password and invalidates previous recovery key', async () => {
  const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'folionote-rotate-key-test-'));
  const repo = new LocalDevAuthRepository(path.join(tempDir, 'auth.json'));
  const workspaceRepo = new LocalDevWorkspaceRepository(path.join(tempDir, 'workspace'));
  const notesRepo = new LocalDevNotesRepository(path.join(tempDir, 'notes'));
  const quizzesRepo = new LocalDevQuizzesRepository(path.join(tempDir, 'quizzes'));
  const config = loadServerConfig({
    NODE_ENV: 'test',
    ALLOW_LOCAL_DEV_STORE: 'true',
  });
  const app = createApp({ repo, workspaceRepo, notesRepo, quizzesRepo, config });
  const server = http.createServer(app);
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const { port } = server.address() as AddressInfo;
  const baseUrl = `http://127.0.0.1:${port}`;

  try {
    const regRes = await fetch(`${baseUrl}/api/auth/register`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-Requested-With': 'FolioNote' },
      body: JSON.stringify({
        username: 'rotate_student',
        password: 'Password1!',
        confirmPassword: 'Password1!',
        theme: 'light',
      }),
    });
    assert.equal(regRes.status, 201);
    const cookiePair = (regRes.headers.get('set-cookie') ?? '').split(';')[0];
    const regBody = (await regRes.json()) as { recoveryKey: string };

    // Wrong current password rejected
    const badRotate = await fetch(`${baseUrl}/api/auth/rotate-recovery-key`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'X-Requested-With': 'FolioNote',
        Cookie: cookiePair,
      },
      body: JSON.stringify({ password: 'WrongPassword1!' }),
    });
    assert.equal(badRotate.status, 401);

    // Valid password rotates key
    const okRotate = await fetch(`${baseUrl}/api/auth/rotate-recovery-key`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'X-Requested-With': 'FolioNote',
        Cookie: cookiePair,
      },
      body: JSON.stringify({ password: 'Password1!' }),
    });
    assert.equal(okRotate.status, 200);
    const rotateBody = (await okRotate.json()) as { rotated: boolean; newRecoveryKey: string };
    assert.equal(rotateBody.rotated, true);
    assert.match(rotateBody.newRecoveryKey, /^FN-/);
    assert.notEqual(rotateBody.newRecoveryKey, regBody.recoveryKey);

    // Previous recovery key is now invalid
    const oldRecover = await fetch(`${baseUrl}/api/auth/recover`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-Requested-With': 'FolioNote' },
      body: JSON.stringify({
        username: 'rotate_student',
        recoveryKey: regBody.recoveryKey,
        newPassword: 'Password2!',
        confirmNewPassword: 'Password2!',
      }),
    });
    assert.equal(oldRecover.status, 401);

    // Newly rotated recovery key works
    const newRecover = await fetch(`${baseUrl}/api/auth/recover`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-Requested-With': 'FolioNote' },
      body: JSON.stringify({
        username: 'rotate_student',
        recoveryKey: rotateBody.newRecoveryKey,
        newPassword: 'Password2!',
        confirmNewPassword: 'Password2!',
      }),
    });
    assert.equal(newRecover.status, 200);
  } finally {
    await new Promise<void>((resolve) => server.close(() => resolve()));
    fs.rmSync(tempDir, { recursive: true, force: true });
  }
});

test('POST /api/auth/delete-account cascades deletion across all repos & buckets, isolates User B, revokes all sessions, and releases username', async () => {
  const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'folionote-delete-cascade-test-'));
  const workspaceDir = path.join(tempDir, 'workspace');
  const notesDir = path.join(tempDir, 'notes');
  const quizzesDir = path.join(tempDir, 'quizzes');

  const repo = new LocalDevAuthRepository(path.join(tempDir, 'auth.json'));
  const workspaceRepo = new LocalDevWorkspaceRepository(workspaceDir);
  const notesRepo = new LocalDevNotesRepository(notesDir);
  const quizzesRepo = new LocalDevQuizzesRepository(quizzesDir);
  const config = loadServerConfig({
    NODE_ENV: 'test',
    ALLOW_LOCAL_DEV_STORE: 'true',
  });
  const app = createApp({
    repo,
    workspaceRepo,
    notesRepo,
    quizzesRepo,
    config,
    authDeps: { deletionRetryDelayMs: 0 },
  });
  const server = http.createServer(app);
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const { port } = server.address() as AddressInfo;
  const baseUrl = `http://127.0.0.1:${port}`;

  const seedUserData = async (userId: string, label: string) => {
    const srcIntent = await workspaceRepo.createUploadIntent({
      userId,
      purpose: 'source_material',
      originalName: `${label}-lecture.txt`,
      mimeType: 'text/plain',
      sizeBytes: 12,
      extension: 'txt',
    });
    const srcToken = new URL(srcIntent.target.uploadUrl, 'http://localhost').searchParams.get('token')!;
    await workspaceRepo.saveLocalUploadBytes!({
      uploadId: srcIntent.record.id,
      userId,
      token: srcToken,
      bytes: Buffer.from(`source ${label}`),
    });

    const fmtIntent = await workspaceRepo.createUploadIntent({
      userId,
      purpose: 'formatting_reference',
      originalName: `${label}-ref.txt`,
      mimeType: 'text/plain',
      sizeBytes: 9,
      extension: 'txt',
    });
    const fmtToken = new URL(fmtIntent.target.uploadUrl, 'http://localhost').searchParams.get('token')!;
    await workspaceRepo.saveLocalUploadBytes!({
      uploadId: fmtIntent.record.id,
      userId,
      token: fmtToken,
      bytes: Buffer.from(`ref ${label}`),
    });

    const profile = await workspaceRepo.createCustomFormattingProfile({
      userId,
      name: `${label} Custom Style`,
      profileJson: {
        name: `${label} Custom Style`,
        headingHierarchy: ['H1', 'H2'],
        organization: 'Topic outlines',
        definitions: 'Bold terms',
        lists: ['Bullets'],
        examples: true,
        tables: 'Compact tables',
        summarySection: true,
        tone: 'Clear academic',
        formattingRules: ['Keep concise bullets'],
      },
      uploads: [fmtIntent.record],
    });

    const { group } = await notesRepo.createOrGetGroup(userId, `${label} Biology`);
    const note = await notesRepo.createNote({
      userId,
      groupId: group.id,
      title: `${label} Cell Biology`,
      subject: 'Biology',
      editorJson: {
        type: 'doc',
        content: [{ type: 'paragraph', content: [{ type: 'text', text: `${label} cells` }] }],
      },
      studyNoteJson: {
        version: 1,
        title: `${label} Cell Biology`,
        sections: [
          {
            heading: 'Overview',
            level: 1,
            blocks: [{ type: 'paragraph', text: `${label} cells` }],
          },
        ],
      },
      sourceRefs: [{ fileName: `${label}-lecture.txt` }],
      formattingProfileId: profile.id,
      formattingProfileName: profile.name,
      translatedToEnglish: false,
    });
    await notesRepo.saveDocxExport({
      noteId: note.id,
      userId,
      revision: 1,
      buffer: Buffer.from(`PK-fake-docx-${label}`),
    });

    const quiz = await quizzesRepo.createQuiz({
      userId,
      title: `${label} Quiz`,
      questionCount: 5,
      questionTypes: ['multiple_choice'],
      questions: [],
      sourceNoteIds: [note.id],
      sourceNoteTitles: [note.title],
    });
    await quizzesRepo.createQuizAttempt({
      quizId: quiz.id,
      userId,
      score: 100,
      payload: { answers: [], earnedPoints: 5, maxPoints: 5, results: [] },
    });

    return { group, note, profile, quiz };
  };

  try {
    // Register User A and User B
    const regARes = await fetch(`${baseUrl}/api/auth/register`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-Requested-With': 'FolioNote' },
      body: JSON.stringify({
        username: 'user_alpha',
        password: 'AlphaPassword1!',
        confirmPassword: 'AlphaPassword1!',
        theme: 'light',
      }),
    });
    assert.equal(regARes.status, 201);
    const cookieA1 = (regARes.headers.get('set-cookie') ?? '').split(';')[0];
    const userA = ((await regARes.json()) as { user: { id: string; username: string } }).user;

    // Create a second session for User A
    const loginA2Res = await fetch(`${baseUrl}/api/auth/login`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-Requested-With': 'FolioNote' },
      body: JSON.stringify({ username: 'user_alpha', password: 'AlphaPassword1!' }),
    });
    assert.equal(loginA2Res.status, 200);
    const cookieA2 = (loginA2Res.headers.get('set-cookie') ?? '').split(';')[0];

    const regBRes = await fetch(`${baseUrl}/api/auth/register`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-Requested-With': 'FolioNote' },
      body: JSON.stringify({
        username: 'user_beta',
        password: 'BetaPassword1!',
        confirmPassword: 'BetaPassword1!',
        theme: 'dark',
      }),
    });
    assert.equal(regBRes.status, 201);
    const cookieB = (regBRes.headers.get('set-cookie') ?? '').split(';')[0];
    const userB = ((await regBRes.json()) as { user: { id: string; username: string } }).user;

    const seededA = await seedUserData(userA.id, 'Alpha');
    const seededB = await seedUserData(userB.id, 'Beta');

    // Validation checks: wrong password -> 401
    const wrongPassRes = await fetch(`${baseUrl}/api/auth/delete-account`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'X-Requested-With': 'FolioNote',
        Cookie: cookieA1,
      },
      body: JSON.stringify({
        password: 'WrongPassword1!',
        usernameConfirmation: 'user_alpha',
        confirmPermanentDeletion: true,
      }),
    });
    assert.equal(wrongPassRes.status, 401);

    // Mismatched username -> 400
    const wrongUserRes = await fetch(`${baseUrl}/api/auth/delete-account`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'X-Requested-With': 'FolioNote',
        Cookie: cookieA1,
      },
      body: JSON.stringify({
        password: 'AlphaPassword1!',
        usernameConfirmation: 'user_beta',
        confirmPermanentDeletion: true,
      }),
    });
    assert.equal(wrongUserRes.status, 400);

    // Missing permanent confirmation checkbox -> 400
    const missingCheckboxRes = await fetch(`${baseUrl}/api/auth/delete-account`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'X-Requested-With': 'FolioNote',
        Cookie: cookieA1,
      },
      body: JSON.stringify({
        password: 'AlphaPassword1!',
        usernameConfirmation: 'user_alpha',
        confirmPermanentDeletion: false,
      }),
    });
    assert.equal(missingCheckboxRes.status, 400);

    // Confirm User A files genuinely exist on disk before deletion
    assert.equal(
      fs.existsSync(path.join(workspaceDir, 'storage', 'source-uploads', userA.id)),
      true
    );
    assert.equal(
      fs.existsSync(path.join(notesDir, 'storage', 'note-exports', userA.id)),
      true
    );

    // Valid deletion (case-insensitive username confirmation)
    const deleteRes = await fetch(`${baseUrl}/api/auth/delete-account`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'X-Requested-With': 'FolioNote',
        Cookie: cookieA1,
      },
      body: JSON.stringify({
        password: 'AlphaPassword1!',
        usernameConfirmation: '  USER_ALPHA ',
        confirmPermanentDeletion: true,
      }),
    });
    assert.equal(deleteRes.status, 200);
    const deleteBody = (await deleteRes.json()) as { deleted: boolean };
    assert.equal(deleteBody.deleted, true);

    // Both of User A's sessions must be revoked
    const checkA1 = await fetch(`${baseUrl}/api/auth/me`, { headers: { Cookie: cookieA1 } });
    const checkA2 = await fetch(`${baseUrl}/api/auth/me`, { headers: { Cookie: cookieA2 } });
    assert.equal(checkA1.status, 401);
    assert.equal(checkA2.status, 401);

    // User A DB records & storage directories completely removed
    assert.equal(await repo.findUserById(userA.id), null);
    assert.equal(await repo.getProfile(userA.id), null);
    assert.equal((await workspaceRepo.listUserFormattingProfiles(userA.id)).length, 0);
    assert.equal((await notesRepo.listGroups(userA.id)).length, 0);
    assert.equal((await notesRepo.listNotesForUser(userA.id)).length, 0);
    assert.equal((await quizzesRepo.listQuizzesForUser(userA.id)).length, 0);
    assert.equal(
      fs.existsSync(path.join(workspaceDir, 'storage', 'source-uploads', userA.id)),
      false
    );
    assert.equal(
      fs.existsSync(path.join(workspaceDir, 'storage', 'formatting-references', userA.id)),
      false
    );
    assert.equal(
      fs.existsSync(path.join(notesDir, 'storage', 'note-exports', userA.id)),
      false
    );

    // User B remains completely untouched (two-user isolation)
    const checkB = await fetch(`${baseUrl}/api/auth/me`, { headers: { Cookie: cookieB } });
    assert.equal(checkB.status, 200);
    assert.ok(await notesRepo.getNoteByIdForUser(seededB.note.id, userB.id));
    assert.ok(await workspaceRepo.getFormattingProfileByIdForUser(seededB.profile.id, userB.id));
    assert.ok(await quizzesRepo.getQuizByIdForUser(seededB.quiz.id, userB.id));
    assert.equal(
      fs.existsSync(path.join(workspaceDir, 'storage', 'source-uploads', userB.id)),
      true
    );
    assert.equal(
      fs.existsSync(path.join(notesDir, 'storage', 'note-exports', userB.id)),
      true
    );

    // Deleted username is now released and available for fresh registration
    const reRegRes = await fetch(`${baseUrl}/api/auth/register`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-Requested-With': 'FolioNote' },
      body: JSON.stringify({
        username: 'user_alpha',
        password: 'FreshPassword1!',
        confirmPassword: 'FreshPassword1!',
        theme: 'dark',
      }),
    });
    assert.equal(reRegRes.status, 201);
    const freshUserA = ((await reRegRes.json()) as { user: { id: string } }).user;
    assert.notEqual(freshUserA.id, userA.id);
    assert.equal(await notesRepo.getNoteByIdForUser(seededA.note.id, freshUserA.id), null);
  } finally {
    await new Promise<void>((resolve) => server.close(() => resolve()));
    fs.rmSync(tempDir, { recursive: true, force: true });
  }
});

test('account deletion retries transient failures and withholds username release until full cleanup succeeds', async () => {
  const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'folionote-delete-retry-test-'));
  const repo = new LocalDevAuthRepository(path.join(tempDir, 'auth.json'));
  const workspaceRepo = new LocalDevWorkspaceRepository(path.join(tempDir, 'workspace'));
  const notesRepo = new LocalDevNotesRepository(path.join(tempDir, 'notes'));
  const quizzesRepo = new LocalDevQuizzesRepository(path.join(tempDir, 'quizzes'));
  const config = loadServerConfig({
    NODE_ENV: 'test',
    ALLOW_LOCAL_DEV_STORE: 'true',
  });

  // Simulate persistent failure for the first 3 attempts (1 full HTTP deletion call), then recover
  let remainingFailures = 3;
  const originalPurgeNotes = notesRepo.purgeUserNotesData.bind(notesRepo);
  notesRepo.purgeUserNotesData = async (userId: string) => {
    if (remainingFailures > 0) {
      remainingFailures -= 1;
      throw new Error('Simulated transient storage outage');
    }
    return originalPurgeNotes(userId);
  };

  const app = createApp({
    repo,
    workspaceRepo,
    notesRepo,
    quizzesRepo,
    config,
    authDeps: { deletionMaxAttempts: 3, deletionRetryDelayMs: 0 },
  });
  const server = http.createServer(app);
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const { port } = server.address() as AddressInfo;
  const baseUrl = `http://127.0.0.1:${port}`;

  try {
    const regRes = await fetch(`${baseUrl}/api/auth/register`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-Requested-With': 'FolioNote' },
      body: JSON.stringify({
        username: 'retry_student',
        password: 'RetryPassword1!',
        confirmPassword: 'RetryPassword1!',
        theme: 'light',
      }),
    });
    assert.equal(regRes.status, 201);
    const cookiePair = (regRes.headers.get('set-cookie') ?? '').split(';')[0];
    const userId = ((await regRes.json()) as { user: { id: string } }).user.id;

    // Fails all 3 attempts -> returns 503 cleanupIncomplete
    const failedDeleteRes = await fetch(`${baseUrl}/api/auth/delete-account`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'X-Requested-With': 'FolioNote',
        Cookie: cookiePair,
      },
      body: JSON.stringify({
        password: 'RetryPassword1!',
        usernameConfirmation: 'retry_student',
        confirmPermanentDeletion: true,
      }),
    });
    assert.equal(failedDeleteRes.status, 503);
    const failBody = (await failedDeleteRes.json()) as {
      cleanupIncomplete: boolean;
      sessionsRevoked: boolean;
    };
    assert.equal(failBody.cleanupIncomplete, true);
    assert.equal(failBody.sessionsRevoked, true);

    // Session is revoked immediately and login is blocked while pending_deletion
    const meRes = await fetch(`${baseUrl}/api/auth/me`, { headers: { Cookie: cookiePair } });
    assert.equal(meRes.status, 401);

    const loginRes = await fetch(`${baseUrl}/api/auth/login`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-Requested-With': 'FolioNote' },
      body: JSON.stringify({ username: 'retry_student', password: 'RetryPassword1!' }),
    });
    assert.equal(loginRes.status, 401);

    // Username MUST NOT be released prematurely while cleanup is incomplete
    const stored = await repo.findUserById(userId);
    assert.equal(stored?.deletionStatus, 'pending_deletion');
    const prematureReReg = await fetch(`${baseUrl}/api/auth/register`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-Requested-With': 'FolioNote' },
      body: JSON.stringify({
        username: 'retry_student',
        password: 'NewPassword1!',
        confirmPassword: 'NewPassword1!',
        theme: 'light',
      }),
    });
    assert.equal(prematureReReg.status, 409);

    // Retrying cleanup once storage recovers completes deletion and releases username
    await executeAccountDeletion({
      userId,
      authRepo: repo,
      workspaceRepo,
      notesRepo,
      quizzesRepo,
      maxAttempts: 2,
      retryDelayMs: 0,
    });
    assert.equal(await repo.findUserById(userId), null);

    const postCleanupReReg = await fetch(`${baseUrl}/api/auth/register`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-Requested-With': 'FolioNote' },
      body: JSON.stringify({
        username: 'retry_student',
        password: 'NewPassword1!',
        confirmPassword: 'NewPassword1!',
        theme: 'light',
      }),
    });
    assert.equal(postCleanupReReg.status, 201);
  } finally {
    await new Promise<void>((resolve) => server.close(() => resolve()));
    fs.rmSync(tempDir, { recursive: true, force: true });
  }
});

test('verifyPassword safely returns false on malformed or invalid scrypt hashes without throwing', async () => {
  assert.equal(await verifyPassword('Password1!', ''), false);
  assert.equal(await verifyPassword('Password1!', 'scrypt$bad$8$1$aa$bb'), false);
  assert.equal(await verifyPassword('Password1!', 'scrypt$15$8$1$0011$2233'), false);
  assert.equal(await verifyPassword('Password1!', 'scrypt$16384$0$1$0011$2233'), false);
  assert.equal(await verifyPassword('Password1!', 'scrypt$16384$8$1$nothex$2233'), false);
  assert.equal(await verifyPassword('Password1!', null as unknown as string), false);
});

test('login handles malformed JSON body with 400 and corrupted user hash with 401 instead of 500', async () => {
  const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'folionote-login-hardening-'));
  const repo = new LocalDevAuthRepository(path.join(tempDir, 'auth.json'));
  const workspaceRepo = new LocalDevWorkspaceRepository(tempDir);
  const notesRepo = new LocalDevNotesRepository(tempDir);
  const quizzesRepo = new LocalDevQuizzesRepository(tempDir);

  await repo.createUserWithProfile({
    username: 'corrupt_hash_user',
    passwordHash: 'scrypt$15$8$1$zz$yy',
    recoveryKeyHash: 'invalid',
    theme: 'light',
  });

  const app = createApp({
    repo,
    workspaceRepo,
    notesRepo,
    quizzesRepo,
    config: loadServerConfig({
      NODE_ENV: 'test',
      ALLOW_LOCAL_DEV_STORE: 'true',
      GEMINI_API_KEY: '',
      SUPABASE_URL: '',
      SUPABASE_SERVICE_ROLE_KEY: '',
    }),
  });

  const server = http.createServer(app);
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const { port } = server.address() as AddressInfo;
  const baseUrl = `http://127.0.0.1:${port}`;

  try {
    const badJsonRes = await fetch(`${baseUrl}/api/auth/login`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-Requested-With': 'FolioNote' },
      body: '{"username": "broken"',
    });
    assert.equal(badJsonRes.status, 400);

    const corruptHashRes = await fetch(`${baseUrl}/api/auth/login`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-Requested-With': 'FolioNote' },
      body: JSON.stringify({ username: 'corrupt_hash_user', password: 'AnyPassword1!' }),
    });
    assert.equal(corruptHashRes.status, 401);
  } finally {
    await new Promise<void>((resolve) => server.close(() => resolve()));
    fs.rmSync(tempDir, { recursive: true, force: true });
  }
});

test('loadServerConfig treats blank optional env vars as defaults and classifySupabaseError handles column/transient errors as 503', () => {
  const cfg = loadServerConfig({
    NODE_ENV: '',
    PORT: '',
    GEMINI_MODEL: '',
    DAILY_NOTE_QUOTA: '',
    DAILY_QUIZ_QUOTA: '',
    SESSION_TTL_DAYS: '',
    ALLOW_LOCAL_DEV_STORE: 'true',
  });
  assert.equal(cfg.nodeEnv, 'development');
  assert.equal(cfg.port, 3000);
  assert.equal(cfg.geminiModel, 'gemini-3.1-flash-lite');
  assert.equal(cfg.dailyNoteQuota, 6);
  assert.equal(cfg.dailyQuizQuota, 20);
  assert.equal(cfg.sessionTtlDays, 14);

  const missingColErr = classifySupabaseError('Failed to query user', {
    code: '42703',
    message: 'column users.deletion_status does not exist',
  });
  assert.ok(missingColErr instanceof DatabaseConfigurationError);
  assert.equal(missingColErr.statusCode, 503);

  const timeoutErr = classifySupabaseError('Failed to query user', {
    message: 'ETIMEDOUT: connection timed out',
  });
  assert.ok(timeoutErr instanceof DatabaseConfigurationError);
  assert.equal(timeoutErr.statusCode, 503);

  const htmlGatewayErr = classifySupabaseError('Failed to query user', {
    message: "Unexpected token '<', \"<html>502 Bad Gateway\" is not valid JSON",
  });
  assert.ok(htmlGatewayErr instanceof DatabaseConfigurationError);
  assert.equal(htmlGatewayErr.statusCode, 503);
});

test('normalizeSupabaseUrl handles bare project hostnames and classifySupabaseError handles 500/505/TLS/401/403/404', () => {
  assert.equal(
    normalizeSupabaseUrl('abc123xyz.supabase.co/rest/v1'),
    'https://abc123xyz.supabase.co'
  );
  const cfg = loadServerConfig({
    NODE_ENV: 'test',
    ALLOW_LOCAL_DEV_STORE: 'true',
    SUPABASE_URL: 'abc123xyz.supabase.co',
    SUPABASE_SERVICE_ROLE_KEY: 'Bearer test-service-role-key',
  });
  assert.equal(cfg.supabaseUrl, 'https://abc123xyz.supabase.co');
  assert.equal(cfg.supabaseServiceRoleKey, 'test-service-role-key');
  assert.equal(cfg.backendMode, 'supabase');

  for (const errInput of [
    { status: 505, message: 'HTTP Version Not Supported' },
    { status: 500, message: 'Internal Server Error' },
    { message: 'socket hang up' },
    { message: 'TypeError: Failed to fetch' },
    { status: 401, message: 'Unauthorized' },
    { status: 403, message: 'Forbidden' },
    { status: 404, message: 'Not Found' },
  ]) {
    const classified = classifySupabaseError('Failed auth operation', errInput);
    assert.ok(
      classified instanceof DatabaseConfigurationError,
      `Expected DatabaseConfigurationError for ${JSON.stringify(errInput)}`
    );
    assert.equal(classified.statusCode, 503);
  }
});

test('register and logout return 503 DatabaseConfigurationError instead of 500 on upstream 505/network failure', async () => {
  const { SupabaseAuthRepository } = await import('../db/supabaseRepo');
  const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'folionote-supabase-505-'));
  const repo = new SupabaseAuthRepository('https://example.supabase.co', 'test-key');
  // Simulate an upstream HTTP 505 or socket failure thrown by fetch inside Supabase client
  (repo as unknown as { client: unknown }).client = {
    from() {
      return {
        insert() {
          return {
            select() {
              return {
                single: async () => {
                  throw new Error('505 HTTP Version Not Supported');
                },
              };
            },
          };
        },
        delete() {
          return {
            eq: async () => {
              throw new Error('socket hang up');
            },
          };
        },
      };
    },
  };

  const app = createApp({
    repo,
    workspaceRepo: new LocalDevWorkspaceRepository(tempDir),
    notesRepo: new LocalDevNotesRepository(tempDir),
    quizzesRepo: new LocalDevQuizzesRepository(tempDir),
    config: loadServerConfig({
      NODE_ENV: 'test',
      ALLOW_LOCAL_DEV_STORE: 'true',
      GEMINI_API_KEY: '',
      SUPABASE_URL: '',
      SUPABASE_SERVICE_ROLE_KEY: '',
    }),
  });

  const server = http.createServer(app);
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const { port } = server.address() as AddressInfo;
  const baseUrl = `http://127.0.0.1:${port}`;

  try {
    const regRes = await fetch(`${baseUrl}/api/auth/register`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-Requested-With': 'FolioNote' },
      body: JSON.stringify({
        username: 'resilience_user',
        password: 'Password1!',
        confirmPassword: 'Password1!',
        theme: 'light',
      }),
    });
    assert.equal(regRes.status, 503);
    const regBody = (await regRes.json()) as { error: string };
    assert.match(regBody.error, /Unable to reach Supabase/i);

    const logoutRes = await fetch(`${baseUrl}/api/auth/logout`, {
      method: 'POST',
      headers: {
        'X-Requested-With': 'FolioNote',
        Cookie: 'fn_session=some-token-value',
      },
    });
    assert.equal(logoutRes.status, 503);
  } finally {
    await new Promise<void>((resolve) => server.close(() => resolve()));
    fs.rmSync(tempDir, { recursive: true, force: true });
  }
});
