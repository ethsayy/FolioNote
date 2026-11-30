import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { createApp } from '../app';
import { LocalDevAuthRepository } from '../db/localDevRepo';
import { LocalDevNotesRepository } from '../db/notesRepo';
import { LocalDevQuizzesRepository } from '../db/quizzesRepo';
import { LocalDevSchoolRepository } from '../db/schoolLocalDevRepo';
import { LocalDevWorkspaceRepository } from '../db/workspaceRepo';
import { loadServerConfig, type ServerConfig } from '../env';
import type { EstimateAssignmentFn } from '../ai/assignmentEstimator';
import { GeminiUpstreamError } from '../ai/geminiClient';
import type { FetchLike } from './providers/canvas/canvasHttpClient';
import { decryptSecret } from './security/tokenEncryption';

const PUBLIC_DNS = async () => [{ address: '54.212.100.12', family: 4 as const }];
const NO_SLEEP = async () => {};

function jsonRes(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'content-type': 'application/json' },
  });
}

async function startTestApp(options: {
  configOverrides?: Partial<ServerConfig>;
  fetchFn?: FetchLike;
  dnsLookup?: typeof PUBLIC_DNS;
  estimateAssignmentFn?: EstimateAssignmentFn;
}) {
  const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'folionote-school-routes-'));
  const authRepo = new LocalDevAuthRepository(path.join(tempDir, 'auth'));
  const workspaceRepo = new LocalDevWorkspaceRepository(path.join(tempDir, 'workspace'));
  const notesRepo = new LocalDevNotesRepository(path.join(tempDir, 'notes'));
  const quizzesRepo = new LocalDevQuizzesRepository(path.join(tempDir, 'quizzes'));
  const schoolRepo = new LocalDevSchoolRepository(path.join(tempDir, 'school'), () => notesRepo);

  const encryptionKey = crypto.randomBytes(32).toString('base64');
  const baseConfig = loadServerConfig({
    NODE_ENV: 'test',
    ALLOW_LOCAL_DEV_STORE: 'true',
    CANVAS_MANUAL_TOKEN_ENABLED: 'true',
    CANVAS_TOKEN_ENCRYPTION_KEY: encryptionKey,
    CANVAS_ALLOWED_HOSTS: 'ucshs-lms.instructure.com',
  });

  const config: ServerConfig = {
    ...baseConfig,
    ...(options.configOverrides ?? {}),
  };

  const app = createApp({
    repo: authRepo,
    workspaceRepo,
    notesRepo,
    quizzesRepo,
    schoolRepo,
    config,
    schoolDeps: {
      fetchFn: options.fetchFn,
      dnsLookup: options.dnsLookup ?? PUBLIC_DNS,
      sleepFn: NO_SLEEP,
      estimateAssignmentFn: options.estimateAssignmentFn,
    },
  });

  const server = http.createServer(app);
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', () => resolve()));
  const address = server.address() as AddressInfo;
  const baseUrl = `http://127.0.0.1:${address.port}`;

  return {
    baseUrl,
    tempDir,
    encryptionKey,
    schoolRepo,
    notesRepo,
    close: async () => {
      await new Promise<void>((resolve, reject) =>
        server.close((err) => (err ? reject(err) : resolve()))
      );
      fs.rmSync(tempDir, { recursive: true, force: true });
    },
  };
}

async function signupUser(
  baseUrl: string,
  username: string
): Promise<{ cookie: string; userId: string }> {
  const res = await fetch(`${baseUrl}/api/auth/register`, {
    method: 'POST',
    headers: {
      'content-type': 'application/json',
      'x-requested-with': 'FolioNote',
    },
    body: JSON.stringify({
      username,
      password: 'StrongPassword123!',
      confirmPassword: 'StrongPassword123!',
      theme: 'light',
    }),
  });
  assert.equal(res.status, 201);
  const body = (await res.json()) as { user: { id: string } };
  const setCookie = res.headers.get('set-cookie') ?? '';
  const cookie = setCookie.split(';')[0];
  assert.ok(cookie);
  return { cookie, userId: body.user.id };
}

test('School routes enforce authentication on every endpoint', async () => {
  const env = await startTestApp({});
  try {
    const getRes = await fetch(`${env.baseUrl}/api/school/connection`);
    assert.equal(getRes.status, 401);

    const connectRes = await fetch(`${env.baseUrl}/api/school/canvas/connect`, {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        'x-requested-with': 'FolioNote',
      },
      body: JSON.stringify({
        institutionUrl: 'https://ucshs-lms.instructure.com',
        accessToken: 'fake-token-unauth-check',
        acknowledgedSelfUseOnly: true,
      }),
    });
    assert.equal(connectRes.status, 401);

    const syncRes = await fetch(`${env.baseUrl}/api/school/sync`, {
      method: 'POST',
      headers: { 'x-requested-with': 'FolioNote' },
    });
    assert.equal(syncRes.status, 401);

    const deleteRes = await fetch(`${env.baseUrl}/api/school/connection`, {
      method: 'DELETE',
      headers: { 'x-requested-with': 'FolioNote' },
    });
    assert.equal(deleteRes.status, 401);
  } finally {
    await env.close();
  }
});

test('Manual Canvas token connection is rejected when CANVAS_MANUAL_TOKEN_ENABLED=false or key missing', async () => {
  const envDisabled = await startTestApp({
    configOverrides: { canvasManualTokenEnabled: false },
  });
  try {
    const { cookie } = await signupUser(envDisabled.baseUrl, 'student_disabled');

    const statusRes = await fetch(`${envDisabled.baseUrl}/api/school/connection`, {
      headers: { cookie },
    });
    assert.equal(statusRes.status, 200);
    const statusJson = (await statusRes.json()) as {
      connection: null;
      capabilities: { manualTokenEnabled: boolean };
    };
    assert.equal(statusJson.connection, null);
    assert.equal(statusJson.capabilities.manualTokenEnabled, false);

    const connectRes = await fetch(`${envDisabled.baseUrl}/api/school/canvas/connect`, {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        'x-requested-with': 'FolioNote',
        cookie,
      },
      body: JSON.stringify({
        institutionUrl: 'https://ucshs-lms.instructure.com',
        accessToken: 'fake-token-blocked-mode',
        acknowledgedSelfUseOnly: true,
      }),
    });
    assert.equal(connectRes.status, 403);
    const body = (await connectRes.json()) as { code?: string };
    assert.equal(body.code, 'manual_token_disabled');
  } finally {
    await envDisabled.close();
  }

  const envMissingKey = await startTestApp({
    configOverrides: { canvasManualTokenEnabled: true, canvasTokenEncryptionKey: '' },
  });
  try {
    const { cookie } = await signupUser(envMissingKey.baseUrl, 'student_nokey');
    const connStatus = await fetch(`${envMissingKey.baseUrl}/api/school/connection`, {
      headers: { cookie },
    });
    assert.equal(connStatus.status, 200);
    const connStatusJson = (await connStatus.json()) as {
      capabilities: { manualTokenEnabled: boolean; encryptionConfigured: boolean };
    };
    assert.equal(connStatusJson.capabilities.manualTokenEnabled, true);
    assert.equal(connStatusJson.capabilities.encryptionConfigured, false);

    const connectRes = await fetch(`${envMissingKey.baseUrl}/api/school/canvas/connect`, {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        'x-requested-with': 'FolioNote',
        cookie,
      },
      body: JSON.stringify({
        institutionUrl: 'https://ucshs-lms.instructure.com',
        accessToken: 'fake-token-no-key-check',
        acknowledgedSelfUseOnly: true,
      }),
    });
    assert.equal(connectRes.status, 503);
  } finally {
    await envMissingKey.close();
  }
});

test('Connect validates origins, encrypts tokens at rest, hides secrets, and enforces cross-user isolation', async () => {
  const fakeToken = 'fake-canvas-token-alpha-987654';
  const env = await startTestApp({
    fetchFn: async (input) => {
      const url = new URL(input);
      if (url.pathname === '/api/v1/users/self') {
        return jsonRes({ id: 505, name: 'Jordan Lee' });
      }
      return jsonRes({ message: 'Not found' }, 404);
    },
  });

  try {
    const userA = await signupUser(env.baseUrl, 'school_user_a');
    const userB = await signupUser(env.baseUrl, 'school_user_b');

    // Invalid / SSRF origins rejected before any outbound call
    for (const badUrl of [
      'http://ucshs-lms.instructure.com',
      'https://127.0.0.1',
      'https://169.254.169.254',
      'https://evil.instructure.com',
      'https://ucshs-lms.instructure.com/courses/1',
    ]) {
      const badRes = await fetch(`${env.baseUrl}/api/school/canvas/connect`, {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          'x-requested-with': 'FolioNote',
          cookie: userA.cookie,
        },
        body: JSON.stringify({
          institutionUrl: badUrl,
          accessToken: fakeToken,
          acknowledgedSelfUseOnly: true,
        }),
      });
      assert.equal(badRes.status, 400);
    }

    // Valid connection
    const connectRes = await fetch(`${env.baseUrl}/api/school/canvas/connect`, {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        'x-requested-with': 'FolioNote',
        cookie: userA.cookie,
      },
      body: JSON.stringify({
        institutionUrl: 'https://ucshs-lms.instructure.com/',
        accessToken: fakeToken,
        acknowledgedSelfUseOnly: true,
      }),
    });
    assert.equal(connectRes.status, 201);
    const connectText = await connectRes.text();
    assert.equal(connectText.includes(fakeToken), false);
    assert.equal(connectText.includes('tokenCiphertext'), false);
    assert.equal(connectText.includes('tokenIv'), false);
    assert.equal(connectText.includes('tokenAuthTag'), false);

    const connectJson = JSON.parse(connectText) as {
      connected: boolean;
      connection: { institutionOrigin: string; canvasUserDisplayName: string };
    };
    assert.equal(connectJson.connected, true);
    assert.equal(connectJson.connection.institutionOrigin, 'https://ucshs-lms.instructure.com');
    assert.equal(connectJson.connection.canvasUserDisplayName, 'Jordan Lee');

    // Verify encrypted at rest in repository
    const stored = await env.schoolRepo.getConnectionWithSecretForUser(userA.userId, 'canvas');
    assert.ok(stored);
    assert.notEqual(stored.tokenCiphertext, fakeToken);
    assert.equal(
      decryptSecret(
        {
          ciphertext: stored.tokenCiphertext,
          iv: stored.tokenIv,
          authTag: stored.tokenAuthTag,
          keyVersion: stored.encryptionKeyVersion,
        },
        env.encryptionKey
      ),
      fakeToken
    );

    // GET /school/connection omits secret columns
    const statusResA = await fetch(`${env.baseUrl}/api/school/connection`, {
      headers: { cookie: userA.cookie },
    });
    assert.equal(statusResA.status, 200);
    const statusTextA = await statusResA.text();
    assert.equal(statusTextA.includes(fakeToken), false);
    assert.equal(statusTextA.includes(stored.tokenCiphertext), false);

    // User B cannot see, sync, or disconnect User A's connection
    const statusResB = await fetch(`${env.baseUrl}/api/school/connection`, {
      headers: { cookie: userB.cookie },
    });
    assert.equal(statusResB.status, 200);
    const statusJsonB = (await statusResB.json()) as { connection: unknown };
    assert.equal(statusJsonB.connection, null);

    const syncResB = await fetch(`${env.baseUrl}/api/school/sync`, {
      method: 'POST',
      headers: { 'x-requested-with': 'FolioNote', cookie: userB.cookie },
    });
    assert.equal(syncResB.status, 404);

    const deleteResB = await fetch(`${env.baseUrl}/api/school/connection`, {
      method: 'DELETE',
      headers: { 'x-requested-with': 'FolioNote', cookie: userB.cookie },
    });
    assert.equal(deleteResB.status, 200);
    assert.deepEqual(await deleteResB.json(), { disconnected: false, purgedCache: false });

    // User A connection remains intact
    const stillThere = await env.schoolRepo.getConnectionForUser(userA.userId, 'canvas');
    assert.ok(stillThere);
  } finally {
    await env.close();
  }
});

test('Manual sync persists all 8 resources, tolerates partial 403, preserves cache on 401/5xx, coalesces concurrent refreshes, and disconnects cleanly', async () => {
  const fakeToken = 'fake-canvas-token-sync-654321';
  let scenario: 'full' | 'partial_files_403' | 'revoked_401' = 'full';
  let coursesFetchCount = 0;

  const env = await startTestApp({
    fetchFn: async (input) => {
      const url = new URL(input);
      if (url.pathname === '/api/v1/users/self') {
        return jsonRes({ id: 77, name: 'Taylor Chen' });
      }
      if (scenario === 'revoked_401') {
        return jsonRes({ error: `invalid token ${fakeToken}` }, 401);
      }
      if (url.pathname === '/api/v1/courses') {
        coursesFetchCount += 1;
        // Slight delay so concurrent sync requests overlap deterministically
        await new Promise((r) => setTimeout(r, 25));
        return jsonRes([
          {
            id: 201,
            name: 'Calculus BC',
            course_code: 'MATH-401',
            workflow_state: 'available',
            syllabus_body: '<p>Syllabus text</p><a href="https://math.example.org">Formula Sheet</a>',
          },
        ]);
      }
      if (url.pathname === '/api/v1/announcements') {
        return jsonRes([
          {
            id: 901,
            title: 'Quiz Friday',
            message: '<p>Review Ch 4</p>',
            posted_at: '2026-10-01T14:00:00Z',
            context_code: 'course_201',
          },
        ]);
      }
      if (url.pathname === '/api/v1/courses/201/assignments') {
        return jsonRes([
          {
            id: 301,
            name: 'Derivatives Problem Set',
            due_at: '2026-10-05T23:59:00-07:00',
            points_possible: 30,
            submission_types: ['online_upload'],
            submission: { workflow_state: 'unsubmitted' },
          },
        ]);
      }
      if (url.pathname === '/api/v1/courses/201/modules') {
        return jsonRes([
          {
            id: 401,
            name: 'Unit 1: Limits',
            position: 1,
            items_count: 1,
            items: [
              {
                id: 4001,
                position: 1,
                title: 'Khan Derivatives',
                type: 'ExternalUrl',
                external_url: 'https://khanacademy.org/math/calculus-1',
              },
            ],
          },
        ]);
      }
      if (url.pathname === '/api/v1/courses/201/pages') {
        return jsonRes([
          {
            page_id: 501,
            url: 'week-1-notes',
            title: 'Week 1 Notes',
            body: '<p>Limit laws</p>',
            published: true,
          },
        ]);
      }
      if (url.pathname === '/api/v1/courses/201/folders') {
        return jsonRes([{ id: 601, full_name: 'course files' }]);
      }
      if (url.pathname === '/api/v1/courses/201/files') {
        if (scenario === 'partial_files_403') {
          return jsonRes({ message: 'Forbidden' }, 403);
        }
        return jsonRes([
          {
            id: 701,
            folder_id: 601,
            display_name: 'Syllabus.pdf',
            'content-type': 'application/pdf',
            size: 4096,
            locked_for_user: false,
          },
        ]);
      }
      return jsonRes({ message: 'Not found' }, 404);
    },
  });

  try {
    const { cookie, userId } = await signupUser(env.baseUrl, 'sync_student');

    // Connect first
    const connectRes = await fetch(`${env.baseUrl}/api/school/canvas/connect`, {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        'x-requested-with': 'FolioNote',
        cookie,
      },
      body: JSON.stringify({
        institutionUrl: 'https://ucshs-lms.instructure.com',
        accessToken: fakeToken,
        acknowledgedSelfUseOnly: true,
      }),
    });
    assert.equal(connectRes.status, 201);

    // Concurrent manual sync requests coalesce cleanly into 1 upstream fetch
    const [syncA, syncB] = await Promise.all([
      fetch(`${env.baseUrl}/api/school/sync`, {
        method: 'POST',
        headers: { 'x-requested-with': 'FolioNote', cookie },
      }),
      fetch(`${env.baseUrl}/api/school/sync`, {
        method: 'POST',
        headers: { 'x-requested-with': 'FolioNote', cookie },
      }),
    ]);
    assert.equal(syncA.status, 200);
    assert.equal(syncB.status, 200);
    assert.equal(coursesFetchCount, 1);

    const syncJsonA = (await syncA.json()) as {
      connection: { lastSyncStatus: string };
      syncRun: { status: string; resourceResults: Record<string, { status: string; count: number }> };
      coalesced: boolean;
    };
    const syncJsonB = (await syncB.json()) as { coalesced: boolean };
    assert.equal(syncJsonA.syncRun.status, 'succeeded');
    assert.equal(syncJsonA.syncRun.resourceResults.courses.count, 1);
    assert.equal(syncJsonA.syncRun.resourceResults.assignments.count, 1);
    assert.equal(syncJsonA.syncRun.resourceResults.files.count, 1);
    assert.equal(syncJsonA.syncRun.resourceResults.externalLinks.count, 2);
    assert.equal(syncJsonA.coalesced || syncJsonB.coalesced, true);

    // Partial failure (403 on files) preserves existing files and completes as 'partial'
    scenario = 'partial_files_403';
    const partialRes = await fetch(`${env.baseUrl}/api/school/sync`, {
      method: 'POST',
      headers: { 'x-requested-with': 'FolioNote', cookie },
    });
    assert.equal(partialRes.status, 200);
    const partialJson = (await partialRes.json()) as {
      syncRun: { status: string; resourceResults: Record<string, { status: string }> };
    };
    assert.equal(partialJson.syncRun.status, 'partial');
    assert.equal(partialJson.syncRun.resourceResults.files.status, 'permission_denied');

    const coursesAfterPartial = await env.schoolRepo.listCoursesForUser(userId);
    assert.equal(coursesAfterPartial.length, 1);
    const materialsAfterPartial = await env.schoolRepo.getCourseMaterialsForUser(
      coursesAfterPartial[0].id,
      userId
    );
    assert.equal(materialsAfterPartial?.files.length, 1);

    // Revoked credential (401) returns 401 without token leak, sets needs_attention, preserves cached courses
    scenario = 'revoked_401';
    const revokedRes = await fetch(`${env.baseUrl}/api/school/sync`, {
      method: 'POST',
      headers: { 'x-requested-with': 'FolioNote', cookie },
    });
    assert.equal(revokedRes.status, 401);
    const revokedText = await revokedRes.text();
    assert.equal(revokedText.includes(fakeToken), false);
    const revokedJson = JSON.parse(revokedText) as {
      connection: { connectionStatus: string; lastSyncCompletedAt: string | null };
    };
    assert.equal(revokedJson.connection.connectionStatus, 'needs_attention');
    assert.ok(revokedJson.connection.lastSyncCompletedAt);
    assert.equal((await env.schoolRepo.listCoursesForUser(userId)).length, 1);

    // Disconnect purges credential and cached School data by default
    const disconnectRes = await fetch(`${env.baseUrl}/api/school/connection`, {
      method: 'DELETE',
      headers: {
        'content-type': 'application/json',
        'x-requested-with': 'FolioNote',
        cookie,
      },
      body: JSON.stringify({ purgeCache: true }),
    });
    assert.equal(disconnectRes.status, 200);
    assert.deepEqual(await disconnectRes.json(), { disconnected: true, purgedCache: true });

    assert.equal(await env.schoolRepo.getConnectionForUser(userId, 'canvas'), null);
    assert.equal(await env.schoolRepo.getConnectionWithSecretForUser(userId, 'canvas'), null);
    assert.equal((await env.schoolRepo.listCoursesForUser(userId)).length, 0);
  } finally {
    await env.close();
  }
});

test('Phase 4-5 routes serve dashboard, courses, course materials, visit recency, secure file download, and cross-user isolation', async () => {
  const fakeToken = 'fake-canvas-token-phase45-321';
  const now = Date.now();
  const isoOffset = (hoursFromNow: number) =>
    new Date(now + hoursFromNow * 3_600_000).toISOString();

  const env = await startTestApp({
    fetchFn: async (input) => {
      const url = new URL(input);
      if (url.pathname === '/api/v1/users/self') {
        return jsonRes({ id: 88, name: 'Morgan Rivera' });
      }
      if (url.pathname === '/api/v1/courses') {
        return jsonRes([
          {
            id: 101,
            name: 'Biology 101',
            course_code: 'BIO-101',
            time_zone: 'America/Los_Angeles',
            workflow_state: 'available',
            syllabus_body: '<p>Welcome to Biology</p><script>alert(1)</script>',
          },
          {
            id: 102,
            name: 'World History',
            course_code: 'HIST-201',
            workflow_state: 'available',
          },
          {
            id: 103,
            name: 'Linear Algebra',
            course_code: 'MATH-310',
            workflow_state: 'available',
          },
          {
            id: 104,
            name: 'Creative Writing',
            course_code: 'ENG-115',
            workflow_state: 'available',
          },
        ]);
      }
      if (url.pathname === '/api/v1/announcements') {
        return jsonRes([
          {
            id: 801,
            title: 'Lab Safety Reminder',
            message: '<p>Bring goggles on Thursday.</p>',
            posted_at: '2026-10-02T16:00:00Z',
            context_code: 'course_101',
          },
        ]);
      }
      if (url.pathname === '/api/v1/courses/101/assignments') {
        return jsonRes([
          {
            id: 1101,
            name: 'Cell Lab Report',
            due_at: isoOffset(-24),
            points_possible: 50,
            submission_types: ['online_upload'],
            submission: { workflow_state: 'unsubmitted' },
          },
          {
            id: 1102,
            name: 'Mitosis Quiz',
            due_at: isoOffset(12),
            points_possible: 20,
            submission_types: ['online_quiz'],
            submission: { workflow_state: 'unsubmitted' },
          },
          {
            id: 1103,
            name: 'Genetics Worksheet',
            due_at: isoOffset(36),
            points_possible: 25,
            submission_types: ['online_text_entry'],
            submission: { workflow_state: 'unsubmitted' },
          },
          {
            id: 1104,
            name: 'Ecosystem Essay',
            due_at: isoOffset(72),
            points_possible: 100,
            submission_types: ['online_upload'],
            submission: { workflow_state: 'unsubmitted' },
          },
        ]);
      }
      if (url.pathname === '/api/v1/courses/102/assignments') {
        return jsonRes([
          {
            id: 1201,
            name: 'Primary Source Analysis',
            due_at: isoOffset(6),
            points_possible: 40,
            submission_types: ['online_upload'],
            submission: { workflow_state: 'unsubmitted' },
          },
          {
            id: 1202,
            name: 'Completed Reading Check',
            due_at: isoOffset(4),
            points_possible: 10,
            submission_types: ['online_quiz'],
            submission: { workflow_state: 'submitted' },
          },
        ]);
      }
      if (url.pathname.endsWith('/assignments')) {
        return jsonRes([]);
      }
      if (url.pathname === '/api/v1/courses/101/modules') {
        return jsonRes([
          {
            id: 2101,
            name: 'Week 1: Cells',
            position: 1,
            items_count: 1,
            items: [
              {
                id: 21001,
                position: 1,
                title: 'Cell Notes Page',
                type: 'Page',
                page_url: 'cell-notes',
              },
            ],
          },
        ]);
      }
      if (url.pathname === '/api/v1/courses/101/pages') {
        return jsonRes([
          {
            page_id: 3101,
            url: 'cell-notes',
            title: 'Cell Notes',
            body: '<h2>Organelles</h2><p>Mitochondria generate ATP.</p>',
            published: true,
          },
        ]);
      }
      if (url.pathname === '/api/v1/courses/101/folders') {
        return jsonRes([{ id: 4101, full_name: 'course files/labs' }]);
      }
      if (url.pathname === '/api/v1/courses/101/files') {
        return jsonRes([
          {
            id: 5101,
            folder_id: 4101,
            display_name: 'Lab_Guide.pdf',
            'content-type': 'application/pdf',
            size: 1024,
            locked_for_user: false,
          },
          {
            id: 5102,
            folder_id: 4101,
            display_name: 'Exam_Key.pdf',
            'content-type': 'application/pdf',
            size: 2048,
            locked_for_user: true,
          },
        ]);
      }
      if (url.pathname === '/api/v1/courses/101/files/5101') {
        return jsonRes({
          id: 5101,
          display_name: 'Lab_Guide.pdf',
          'content-type': 'application/pdf',
          size: 16,
          url: 'https://ucshs-lms.instructure.com/files/5101/download?verifier=secret-verifier',
          locked_for_user: false,
        });
      }
      if (url.pathname === '/files/5101/download') {
        return new Response('PDF-SAMPLE-BYTES', {
          status: 200,
          headers: { 'content-type': 'application/pdf' },
        });
      }
      if (
        url.pathname.endsWith('/modules') ||
        url.pathname.endsWith('/pages') ||
        url.pathname.endsWith('/folders') ||
        url.pathname.endsWith('/files')
      ) {
        return jsonRes([]);
      }
      return jsonRes({ message: 'Not found' }, 404);
    },
  });

  try {
    // Unauthenticated access rejected
    assert.equal((await fetch(`${env.baseUrl}/api/school/dashboard`)).status, 401);
    assert.equal((await fetch(`${env.baseUrl}/api/school/courses`)).status, 401);

    const userA = await signupUser(env.baseUrl, 'phase45_user_a');
    const userB = await signupUser(env.baseUrl, 'phase45_user_b');

    // Connect + run initial sync for User A
    const connectRes = await fetch(`${env.baseUrl}/api/school/canvas/connect`, {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        'x-requested-with': 'FolioNote',
        cookie: userA.cookie,
      },
      body: JSON.stringify({
        institutionUrl: 'https://ucshs-lms.instructure.com',
        accessToken: fakeToken,
        acknowledgedSelfUseOnly: true,
        runInitialSync: true,
      }),
    });
    assert.equal(connectRes.status, 201);

    // Invalid course UUID rejected cleanly
    assert.equal(
      (
        await fetch(`${env.baseUrl}/api/school/courses/not-a-uuid/materials`, {
          headers: { cookie: userA.cookie },
        })
      ).status,
      400
    );

    // Courses list returns up to 2 upcoming incomplete assignments per course
    const coursesRes = await fetch(`${env.baseUrl}/api/school/courses`, {
      headers: { cookie: userA.cookie },
    });
    assert.equal(coursesRes.status, 200);
    const coursesJson = (await coursesRes.json()) as {
      courses: Array<{
        course: { id: string; name: string; canvasId: string };
        upcomingAssignments: Array<{ title: string }>;
        incompleteAssignmentsCount: number;
      }>;
    };
    assert.equal(coursesJson.courses.length, 4);

    const bioEntry = coursesJson.courses.find((c) => c.course.canvasId === '101')!;
    const histEntry = coursesJson.courses.find((c) => c.course.canvasId === '102')!;
    const mathEntry = coursesJson.courses.find((c) => c.course.canvasId === '103')!;
    const engEntry = coursesJson.courses.find((c) => c.course.canvasId === '104')!;

    assert.equal(bioEntry.upcomingAssignments.length, 2);
    assert.deepEqual(
      bioEntry.upcomingAssignments.map((a) => a.title),
      ['Mitosis Quiz', 'Genetics Worksheet']
    );
    assert.equal(histEntry.upcomingAssignments.length, 1);
    assert.equal(histEntry.upcomingAssignments[0].title, 'Primary Source Analysis');

    // Record 4 course visits sequentially; dashboard should return top 3 most recent
    for (const c of [bioEntry, histEntry, mathEntry, engEntry]) {
      const visitRes = await fetch(`${env.baseUrl}/api/school/courses/${c.course.id}/visit`, {
        method: 'POST',
        headers: { 'x-requested-with': 'FolioNote', cookie: userA.cookie },
      });
      assert.equal(visitRes.status, 200);
      await new Promise((r) => setTimeout(r, 8));
    }

    const dashRes = await fetch(`${env.baseUrl}/api/school/dashboard`, {
      headers: { cookie: userA.cookie },
    });
    assert.equal(dashRes.status, 200);
    const dashJson = (await dashRes.json()) as {
      totalCourses: number;
      homeAssignments: {
        overdue: Array<{ title: string }>;
        upcoming: Array<{ title: string }>;
        totalIncomplete: number;
      };
      recentCourses: Array<{ course: { id: string; canvasId: string } }>;
    };
    assert.equal(dashJson.totalCourses, 4);
    assert.equal(dashJson.recentCourses.length, 3);
    assert.deepEqual(
      dashJson.recentCourses.map((r) => r.course.canvasId),
      ['104', '103', '102']
    );

    const homeTotalShown =
      dashJson.homeAssignments.overdue.length + dashJson.homeAssignments.upcoming.length;
    assert.equal(homeTotalShown, 4);
    assert.deepEqual(dashJson.homeAssignments.overdue.map((a) => a.title), ['Cell Lab Report']);
    assert.deepEqual(
      dashJson.homeAssignments.upcoming.map((a) => a.title),
      ['Primary Source Analysis', 'Mitosis Quiz', 'Genetics Worksheet']
    );

    // Course materials include sanitized syllabus, modules, pages, files, announcements
    const materialsRes = await fetch(
      `${env.baseUrl}/api/school/courses/${bioEntry.course.id}/materials`,
      { headers: { cookie: userA.cookie } }
    );
    assert.equal(materialsRes.status, 200);
    const materialsJson = (await materialsRes.json()) as {
      course: { syllabusHtmlSanitized: string };
      modules: Array<{ name: string; items: Array<{ title: string }> }>;
      pages: Array<{ title: string }>;
      files: Array<{ id: string; displayName: string; accessState: string }>;
      announcements: Array<{ title: string }>;
    };
    assert.equal(materialsJson.course.syllabusHtmlSanitized.includes('<script>'), false);
    assert.equal(materialsJson.modules.length, 1);
    assert.equal(materialsJson.pages.length, 1);
    assert.equal(materialsJson.files.length, 2);
    assert.equal(materialsJson.announcements.length, 1);

    const availableFile = materialsJson.files.find((f) => f.displayName === 'Lab_Guide.pdf')!;
    const lockedFile = materialsJson.files.find((f) => f.displayName === 'Exam_Key.pdf')!;

    // Download available file streams bytes with security headers and no token leak
    const dlRes = await fetch(
      `${env.baseUrl}/api/school/courses/${bioEntry.course.id}/files/${availableFile.id}/download`,
      { headers: { cookie: userA.cookie } }
    );
    assert.equal(dlRes.status, 200);
    assert.equal(dlRes.headers.get('content-security-policy'), 'sandbox');
    assert.equal(dlRes.headers.get('x-content-type-options'), 'nosniff');
    assert.match(dlRes.headers.get('content-disposition') ?? '', /attachment; filename="Lab_Guide\.pdf"/);
    const dlBytes = await dlRes.text();
    assert.equal(dlBytes, 'PDF-SAMPLE-BYTES');
    assert.equal(dlBytes.includes(fakeToken), false);

    // Locked file blocked with 403
    const lockedDlRes = await fetch(
      `${env.baseUrl}/api/school/courses/${bioEntry.course.id}/files/${lockedFile.id}/download`,
      { headers: { cookie: userA.cookie } }
    );
    assert.equal(lockedDlRes.status, 403);

    // Cross-user isolation: User B cannot view User A's course, record visits, or download files
    assert.equal(
      (
        await fetch(`${env.baseUrl}/api/school/courses/${bioEntry.course.id}/materials`, {
          headers: { cookie: userB.cookie },
        })
      ).status,
      404
    );
    assert.equal(
      (
        await fetch(`${env.baseUrl}/api/school/courses/${bioEntry.course.id}/visit`, {
          method: 'POST',
          headers: { 'x-requested-with': 'FolioNote', cookie: userB.cookie },
        })
      ).status,
      404
    );
    assert.equal(
      (
        await fetch(
          `${env.baseUrl}/api/school/courses/${bioEntry.course.id}/files/${availableFile.id}/download`,
          { headers: { cookie: userB.cookie } }
        )
      ).status,
      404
    );
  } finally {
    await env.close();
  }
});

test('Phase 6: assignments list, AI disclosure/opt-out, Gemini estimation, failure safety, and student estimate overrides', async () => {
  const fakeToken = '30046~fakeCanvasTokenPhase6SecretValue';
  let shouldFailGemini = false;
  const seenAssignmentsInAi: Array<{ title: string; rawDump: string }> = [];

  const env = await startTestApp({
    fetchFn: async (input) => {
      const url = new URL(input);
      if (url.pathname === '/api/v1/users/self') {
        return jsonRes({ id: 99, name: 'Test Student' });
      }
      if (url.pathname === '/api/v1/courses') {
        return jsonRes([
          {
            id: 201,
            name: 'AP Biology',
            course_code: 'BIO-401',
            workflow_state: 'available',
            time_zone: 'America/Los_Angeles',
          },
        ]);
      }
      if (url.pathname === '/api/v1/courses/201/assignments') {
        return jsonRes([
          {
            id: 7001,
            name: 'Mitosis Essay',
            description: '<p>Write a 750-word essay comparing mitosis and meiosis.</p>',
            due_at: new Date(Date.now() + 3 * 86400_000).toISOString(),
            points_possible: 50,
            submission_types: ['online_upload'],
            submission: { workflow_state: 'unsubmitted' },
          },
        ]);
      }
      if (
        url.pathname === '/api/v1/announcements' ||
        url.pathname.endsWith('/modules') ||
        url.pathname.endsWith('/pages') ||
        url.pathname.endsWith('/folders') ||
        url.pathname.endsWith('/files') ||
        url.pathname.endsWith('/discussion_topics')
      ) {
        return jsonRes([]);
      }
      return jsonRes({ message: 'Not found' }, 404);
    },
    estimateAssignmentFn: async ({ assignment }) => {
      seenAssignmentsInAi.push({
        title: assignment.title,
        rawDump: JSON.stringify(assignment),
      });
      if (shouldFailGemini) {
        throw new GeminiUpstreamError('Gemini temporarily unavailable.', 502);
      }
      return {
        difficulty: 4,
        minMinutes: 60,
        maxMinutes: 90,
        assignmentType: 'essay',
        confidence: 'high',
        reason: 'Requires drafting a 750-word comparative biology essay.',
        model: 'gemini-3.1-flash-lite',
        estimationVersion: 'v1',
      };
    },
  });

  try {
    assert.equal((await fetch(`${env.baseUrl}/api/school/assignments`)).status, 401);

    const userA = await signupUser(env.baseUrl, 'phase6_user_a');
    const userB = await signupUser(env.baseUrl, 'phase6_user_b');

    const connectRes = await fetch(`${env.baseUrl}/api/school/canvas/connect`, {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        'x-requested-with': 'FolioNote',
        cookie: userA.cookie,
      },
      body: JSON.stringify({
        institutionUrl: 'https://ucshs-lms.instructure.com',
        accessToken: fakeToken,
        acknowledgedSelfUseOnly: true,
        runInitialSync: true,
      }),
    });
    assert.equal(connectRes.status, 201);

    const listRes = await fetch(`${env.baseUrl}/api/school/assignments`, {
      headers: { cookie: userA.cookie },
    });
    assert.equal(listRes.status, 200);
    const listJson = (await listRes.json()) as {
      assignments: Array<{
        id: string;
        title: string;
        dueAt: string | null;
        estimate: unknown | null;
      }>;
    };
    assert.equal(listJson.assignments.length, 1);
    const assignmentId = listJson.assignments[0].id;
    assert.equal(listJson.assignments[0].estimate, null);

    // Must acknowledge disclosure before running AI estimation
    const unconsentedRes = await fetch(
      `${env.baseUrl}/api/school/assignments/${assignmentId}/estimate`,
      {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          'x-requested-with': 'FolioNote',
          cookie: userA.cookie,
        },
        body: JSON.stringify({}),
      }
    );
    assert.equal(unconsentedRes.status, 403);

    // Enabling without disclosure ack is rejected
    const badPrefRes = await fetch(`${env.baseUrl}/api/school/ai-preferences`, {
      method: 'PATCH',
      headers: {
        'content-type': 'application/json',
        'x-requested-with': 'FolioNote',
        cookie: userA.cookie,
      },
      body: JSON.stringify({ aiEstimatesEnabled: true }),
    });
    assert.equal(badPrefRes.status, 400);

    // Acknowledge disclosure and enable AI estimates
    const ackRes = await fetch(`${env.baseUrl}/api/school/ai-preferences`, {
      method: 'PATCH',
      headers: {
        'content-type': 'application/json',
        'x-requested-with': 'FolioNote',
        cookie: userA.cookie,
      },
      body: JSON.stringify({ aiEstimatesEnabled: true, acknowledgeDisclosure: true }),
    });
    assert.equal(ackRes.status, 200);

    // Failure in Gemini surfaces 502 and leaves estimate null (no fabricated estimate)
    shouldFailGemini = true;
    const failedAiRes = await fetch(
      `${env.baseUrl}/api/school/assignments/${assignmentId}/estimate`,
      {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          'x-requested-with': 'FolioNote',
          cookie: userA.cookie,
        },
        body: JSON.stringify({}),
      }
    );
    assert.equal(failedAiRes.status, 502);

    // Succeeding Gemini call saves AI estimate cleanly
    shouldFailGemini = false;
    const aiRes = await fetch(
      `${env.baseUrl}/api/school/assignments/${assignmentId}/estimate`,
      {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          'x-requested-with': 'FolioNote',
          cookie: userA.cookie,
        },
        body: JSON.stringify({}),
      }
    );
    assert.equal(aiRes.status, 200);
    const aiJson = (await aiRes.json()) as {
      assignment: {
        title: string;
        estimate: {
          aiDifficulty: number;
          aiMinMinutes: number;
          aiMaxMinutes: number;
          aiConfidence: string;
          studentDifficulty: number | null;
        };
      };
    };
    assert.equal(aiJson.assignment.estimate.aiDifficulty, 4);
    assert.equal(aiJson.assignment.estimate.aiMinMinutes, 60);
    assert.equal(aiJson.assignment.estimate.aiMaxMinutes, 90);
    assert.equal(aiJson.assignment.estimate.studentDifficulty, null);
    assert.equal(seenAssignmentsInAi.some((s) => s.rawDump.includes(fakeToken)), false);

    // Turning off AI estimates blocks subsequent AI estimate calls
    const optOutRes = await fetch(`${env.baseUrl}/api/school/ai-preferences`, {
      method: 'PATCH',
      headers: {
        'content-type': 'application/json',
        'x-requested-with': 'FolioNote',
        cookie: userA.cookie,
      },
      body: JSON.stringify({ aiEstimatesEnabled: false }),
    });
    assert.equal(optOutRes.status, 200);
    const disabledRes = await fetch(
      `${env.baseUrl}/api/school/assignments/${assignmentId}/estimate`,
      {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          'x-requested-with': 'FolioNote',
          cookie: userA.cookie,
        },
        body: JSON.stringify({}),
      }
    );
    assert.equal(disabledRes.status, 403);

    // Student override validation rejects invalid range (max < min)
    const invalidOverrideRes = await fetch(
      `${env.baseUrl}/api/school/assignments/${assignmentId}/estimate`,
      {
        method: 'PATCH',
        headers: {
          'content-type': 'application/json',
          'x-requested-with': 'FolioNote',
          cookie: userA.cookie,
        },
        body: JSON.stringify({ difficulty: 5, minMinutes: 120, maxMinutes: 60 }),
      }
    );
    assert.equal(invalidOverrideRes.status, 400);

    // Student override preserves underlying AI estimate and Canvas assignment title
    const overrideRes = await fetch(
      `${env.baseUrl}/api/school/assignments/${assignmentId}/estimate`,
      {
        method: 'PATCH',
        headers: {
          'content-type': 'application/json',
          'x-requested-with': 'FolioNote',
          cookie: userA.cookie,
        },
        body: JSON.stringify({ difficulty: 5, minMinutes: 100, maxMinutes: 140 }),
      }
    );
    assert.equal(overrideRes.status, 200);
    const overrideJson = (await overrideRes.json()) as {
      assignment: {
        title: string;
        estimate: {
          aiDifficulty: number;
          aiMinMinutes: number;
          studentDifficulty: number;
          studentMinMinutes: number;
          studentMaxMinutes: number;
        };
      };
    };
    assert.equal(overrideJson.assignment.title, 'Mitosis Essay');
    assert.equal(overrideJson.assignment.estimate.aiDifficulty, 4);
    assert.equal(overrideJson.assignment.estimate.aiMinMinutes, 60);
    assert.equal(overrideJson.assignment.estimate.studentDifficulty, 5);
    assert.equal(overrideJson.assignment.estimate.studentMinMinutes, 100);
    assert.equal(overrideJson.assignment.estimate.studentMaxMinutes, 140);

    // Clearing student override restores AI estimate without erasing it
    const clearRes = await fetch(
      `${env.baseUrl}/api/school/assignments/${assignmentId}/estimate`,
      {
        method: 'PATCH',
        headers: {
          'content-type': 'application/json',
          'x-requested-with': 'FolioNote',
          cookie: userA.cookie,
        },
        body: JSON.stringify({ clearOverride: true }),
      }
    );
    assert.equal(clearRes.status, 200);
    const clearJson = (await clearRes.json()) as {
      assignment: {
        estimate: {
          aiDifficulty: number;
          studentDifficulty: number | null;
        };
      };
    };
    assert.equal(clearJson.assignment.estimate.aiDifficulty, 4);
    assert.equal(clearJson.assignment.estimate.studentDifficulty, null);

    // Cross-user isolation: User B gets 404 for User A's assignment
    assert.equal(
      (
        await fetch(`${env.baseUrl}/api/school/assignments/${assignmentId}/estimate`, {
          method: 'PATCH',
          headers: {
            'content-type': 'application/json',
            'x-requested-with': 'FolioNote',
            cookie: userB.cookie,
          },
          body: JSON.stringify({ difficulty: 1, minMinutes: 10, maxMinutes: 20 }),
        })
      ).status,
      404
    );
  } finally {
    await env.close();
  }
});

test('Phase 7: many-to-many Notes group <-> Canvas course linking, isolation, and non-destructive unlink', async () => {
  const fakeToken = '30046~fakeCanvasTokenPhase7Secret';
  const env = await startTestApp({
    fetchFn: async (input) => {
      const url = new URL(input);
      if (url.pathname === '/api/v1/users/self') {
        return jsonRes({ id: 55, name: 'Linked Student' });
      }
      if (url.pathname === '/api/v1/courses') {
        return jsonRes([
          { id: 301, name: 'Organic Chemistry', course_code: 'CHEM-201', workflow_state: 'available' },
          { id: 302, name: 'Biochemistry', course_code: 'CHEM-305', workflow_state: 'available' },
        ]);
      }
      if (
        url.pathname === '/api/v1/announcements' ||
        url.pathname.endsWith('/assignments') ||
        url.pathname.endsWith('/modules') ||
        url.pathname.endsWith('/pages') ||
        url.pathname.endsWith('/folders') ||
        url.pathname.endsWith('/files') ||
        url.pathname.endsWith('/discussion_topics')
      ) {
        return jsonRes([]);
      }
      return jsonRes({ message: 'Not found' }, 404);
    },
  });

  try {
    const userA = await signupUser(env.baseUrl, 'phase7_user_a');
    const userB = await signupUser(env.baseUrl, 'phase7_user_b');

    const connectRes = await fetch(`${env.baseUrl}/api/school/canvas/connect`, {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        'x-requested-with': 'FolioNote',
        cookie: userA.cookie,
      },
      body: JSON.stringify({
        institutionUrl: 'https://ucshs-lms.instructure.com',
        accessToken: fakeToken,
        acknowledgedSelfUseOnly: true,
        runInitialSync: true,
      }),
    });
    assert.equal(connectRes.status, 201);

    const coursesRes = await fetch(`${env.baseUrl}/api/school/courses`, {
      headers: { cookie: userA.cookie },
    });
    const coursesJson = (await coursesRes.json()) as {
      courses: Array<{ course: { id: string; canvasId: string } }>;
    };
    const course1 = coursesJson.courses.find((c) => c.course.canvasId === '301')!.course;
    const course2 = coursesJson.courses.find((c) => c.course.canvasId === '302')!.course;

    // Create two study groups for User A and one for User B
    const grpA1 = await env.notesRepo.createOrGetGroup(userA.userId, 'Reaction Mechanisms');
    const grpA2 = await env.notesRepo.createOrGetGroup(userA.userId, 'Lab Summaries');
    const grpB1 = await env.notesRepo.createOrGetGroup(userB.userId, 'Private User B Group');

    // Create a note inside grpA1 to verify unlinking never touches notes or groups
    await env.notesRepo.createNote({
      userId: userA.userId,
      groupId: grpA1.group.id,
      title: 'SN1 vs SN2 Summary',
      subject: 'Chemistry',
      editorJson: { type: 'doc', content: [{ type: 'paragraph', content: [{ type: 'text', text: 'Carbocation stability.' }] }] },
      studyNoteJson: {
        version: 1,
        title: 'SN1 vs SN2 Summary',
        subject: 'Chemistry',
        sections: [{ heading: 'Overview', level: 1, blocks: [{ type: 'paragraph', text: 'Carbocation stability.' }], sourceRefs: [] }],
      },
      sourceRefs: [],
      formattingProfileId: null,
      formattingProfileName: 'Standard',
      translatedToEnglish: false,
    });

    // Link Course 1 -> Group A1 & Group A2; Link Course 2 -> Group A1 (true many-to-many)
    const link1Res = await fetch(`${env.baseUrl}/api/school/courses/${course1.id}/note-groups`, {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        'x-requested-with': 'FolioNote',
        cookie: userA.cookie,
      },
      body: JSON.stringify({ groupId: grpA1.group.id }),
    });
    assert.equal(link1Res.status, 201);

    const link2Res = await fetch(`${env.baseUrl}/api/school/courses/${course1.id}/note-groups`, {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        'x-requested-with': 'FolioNote',
        cookie: userA.cookie,
      },
      body: JSON.stringify({ groupId: grpA2.group.id }),
    });
    assert.equal(link2Res.status, 201);

    const link3Res = await fetch(`${env.baseUrl}/api/school/courses/${course2.id}/note-groups`, {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        'x-requested-with': 'FolioNote',
        cookie: userA.cookie,
      },
      body: JSON.stringify({ groupId: grpA1.group.id }),
    });
    assert.equal(link3Res.status, 201);

    // Cross-user ownership enforced on both groupId and courseId
    const stealGroupRes = await fetch(
      `${env.baseUrl}/api/school/courses/${course1.id}/note-groups`,
      {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          'x-requested-with': 'FolioNote',
          cookie: userA.cookie,
        },
        body: JSON.stringify({ groupId: grpB1.group.id }),
      }
    );
    assert.equal(stealGroupRes.status, 404);

    const stealCourseRes = await fetch(
      `${env.baseUrl}/api/school/courses/${course1.id}/note-groups`,
      {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          'x-requested-with': 'FolioNote',
          cookie: userB.cookie,
        },
        body: JSON.stringify({ groupId: grpB1.group.id }),
      }
    );
    assert.equal(stealCourseRes.status, 404);

    // Verify all links & groups returned for User A
    const allLinksRes = await fetch(`${env.baseUrl}/api/school/note-groups`, {
      headers: { cookie: userA.cookie },
    });
    assert.equal(allLinksRes.status, 200);
    const allLinksJson = (await allLinksRes.json()) as {
      links: Array<{ courseId: string; groupId: string }>;
      groups: Array<{ id: string }>;
    };
    assert.equal(allLinksJson.links.length, 3);
    assert.equal(allLinksJson.groups.length, 2);

    // Unlink Group A1 from Course 1: removes only that link, preserves Course 2 link, group, and notes
    const unlinkRes = await fetch(
      `${env.baseUrl}/api/school/courses/${course1.id}/note-groups/${grpA1.group.id}`,
      {
        method: 'DELETE',
        headers: { 'x-requested-with': 'FolioNote', cookie: userA.cookie },
      }
    );
    assert.equal(unlinkRes.status, 200);
    const unlinkJson = (await unlinkRes.json()) as {
      unlinked: boolean;
      linkedGroups: Array<{ groupId: string }>;
    };
    assert.equal(unlinkJson.unlinked, true);
    assert.deepEqual(
      unlinkJson.linkedGroups.map((l) => l.groupId),
      [grpA2.group.id]
    );

    // Group & note still exist intact in Notes repository
    const remainingGroups = await env.notesRepo.listGroups(userA.userId);
    assert.equal(remainingGroups.length, 2);
    const remainingNotes = await env.notesRepo.listNotesForUser(userA.userId, {
      groupId: grpA1.group.id,
    });
    assert.equal(remainingNotes.length, 1);
    assert.equal(remainingNotes[0].title, 'SN1 vs SN2 Summary');
  } finally {
    await env.close();
  }
});

test('Connect returns 504 on Canvas upstream timeout and core-scope sync recovers cleanly after an interrupted run', async () => {
  const fakeToken = '30046~fakeCanvasTokenTimeoutRecovery';
  let simulateVerifyTimeout = true;

  const env = await startTestApp({
    fetchFn: async (input) => {
      const url = new URL(input);
      if (url.pathname === '/api/v1/users/self') {
        if (simulateVerifyTimeout) {
          const abortErr = new Error('The operation was aborted');
          abortErr.name = 'AbortError';
          throw abortErr;
        }
        return jsonRes({ id: 404, name: 'Resilient Student' });
      }
      if (url.pathname === '/api/v1/courses') {
        return jsonRes([
          {
            id: 901,
            name: 'AP Chemistry',
            course_code: 'CHEM-401',
            workflow_state: 'available',
            syllabus_body: '<p>Syllabus ready</p>',
          },
        ]);
      }
      if (url.pathname === '/api/v1/announcements') {
        return jsonRes([]);
      }
      if (url.pathname === '/api/v1/courses/901/assignments') {
        return jsonRes([
          {
            id: 9101,
            name: 'Stoichiometry Lab',
            due_at: '2026-10-15T23:59:00Z',
            points_possible: 50,
            submission_types: ['online_upload'],
            submission: { workflow_state: 'unsubmitted' },
          },
        ]);
      }
      return jsonRes([]);
    },
  });

  try {
    const { cookie, userId } = await signupUser(env.baseUrl, 'timeout_recovery_user');

    // 1. Upstream AbortError on verifyConnection surfaces cleanly as 504 without leaking the token
    const timeoutRes = await fetch(`${env.baseUrl}/api/school/canvas/connect`, {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        'x-requested-with': 'FolioNote',
        cookie,
      },
      body: JSON.stringify({
        institutionUrl: 'https://ucshs-lms.instructure.com',
        accessToken: fakeToken,
        acknowledgedSelfUseOnly: true,
        runInitialSync: false,
      }),
    });
    assert.equal(timeoutRes.status, 504);
    const timeoutBody = await timeoutRes.text();
    assert.equal(timeoutBody.includes(fakeToken), false);
    const timeoutJson = JSON.parse(timeoutBody) as { error: string };
    assert.match(timeoutJson.error, /took too long/i);

    // 2. Valid connect with runInitialSync: false completes immediately and stores encrypted token
    simulateVerifyTimeout = false;
    const connectRes = await fetch(`${env.baseUrl}/api/school/canvas/connect`, {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        'x-requested-with': 'FolioNote',
        cookie,
      },
      body: JSON.stringify({
        institutionUrl: 'https://ucshs-lms.instructure.com',
        accessToken: fakeToken,
        acknowledgedSelfUseOnly: true,
        runInitialSync: false,
      }),
    });
    assert.equal(connectRes.status, 201);
    const connectJson = (await connectRes.json()) as {
      connected: boolean;
      connection: { id: string };
      syncRun: unknown;
    };
    assert.equal(connectJson.connected, true);
    assert.equal(connectJson.syncRun, null);

    // 3. Simulate an interrupted previous serverless sync left in 'running' state
    await env.schoolRepo.createSyncRun({
      connectionId: connectJson.connection.id,
      userId,
    });

    // Core-scope sync recovers cleanly from interrupted run, syncing courses and assignments without 409
    const coreSyncRes = await fetch(`${env.baseUrl}/api/school/sync`, {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        'x-requested-with': 'FolioNote',
        cookie,
      },
      body: JSON.stringify({ scope: 'core' }),
    });
    assert.equal(coreSyncRes.status, 200);
    const coreJson = (await coreSyncRes.json()) as {
      syncRun: {
        status: string;
        resourceResults: {
          courses: { status: string; count: number };
          assignments: { status: string; count: number };
          pages: { status: string };
        };
      };
    };
    assert.equal(coreJson.syncRun.status, 'partial');
    assert.equal(coreJson.syncRun.resourceResults.courses.status, 'succeeded');
    assert.equal(coreJson.syncRun.resourceResults.courses.count, 1);
    assert.equal(coreJson.syncRun.resourceResults.assignments.status, 'succeeded');
    assert.equal(coreJson.syncRun.resourceResults.assignments.count, 1);
    assert.equal(coreJson.syncRun.resourceResults.pages.status, 'unavailable');

    const syncedAssignments = await env.schoolRepo.listAssignmentsForUser(userId);
    assert.equal(syncedAssignments.length, 1);
    assert.equal(syncedAssignments[0].title, 'Stoichiometry Lab');
  } finally {
    await env.close();
  }
});


