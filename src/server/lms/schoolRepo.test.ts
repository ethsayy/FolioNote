import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { createApp } from '../app';
import { executeAccountDeletion } from '../auth/accountDeletion';
import { LocalDevAuthRepository } from '../db/localDevRepo';
import { LocalDevNotesRepository } from '../db/notesRepo';
import { LocalDevQuizzesRepository } from '../db/quizzesRepo';
import { LocalDevSchoolRepository } from '../db/schoolLocalDevRepo';
import { SchoolNotFoundError } from '../db/schoolRepo';
import { LocalDevWorkspaceRepository } from '../db/workspaceRepo';
import { loadServerConfig } from '../env';

test('env validation defaults CANVAS_MANUAL_TOKEN_ENABLED to false and parses Canvas config', () => {
  const defaultCfg = loadServerConfig({
    NODE_ENV: 'production',
    SUPABASE_URL: 'https://example.supabase.co',
    SUPABASE_SERVICE_ROLE_KEY: 'service-role-placeholder',
  });
  assert.equal(defaultCfg.canvasManualTokenEnabled, false);
  assert.deepEqual(defaultCfg.canvasAllowedHosts, []);
  assert.equal(defaultCfg.canvasOauthConfigured, false);

  const devCfg = loadServerConfig({
    NODE_ENV: 'development',
    CANVAS_MANUAL_TOKEN_ENABLED: 'true',
    CANVAS_ALLOWED_HOSTS: 'ucshs-lms.instructure.com, Canvas.Example.Edu ',
  });
  assert.equal(devCfg.canvasManualTokenEnabled, true);
  assert.deepEqual(devCfg.canvasAllowedHosts, [
    'ucshs-lms.instructure.com',
    'canvas.example.edu',
  ]);
});

test('SchoolRepository enforces ownership isolation, non-secret public projections, and partial-sync safety', async () => {
  const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'folionote-school-repo-'));
  const notesRepo = new LocalDevNotesRepository(path.join(tempDir, 'notes'));
  const schoolRepo = new LocalDevSchoolRepository(path.join(tempDir, 'school'), () => notesRepo);

  try {
    const userA = '11111111-1111-4111-8111-111111111111';
    const userB = '22222222-2222-4222-8222-222222222222';

    const connA = await schoolRepo.upsertConnection({
      userId: userA,
      institutionOrigin: 'https://ucshs-lms.instructure.com',
      credentialMode: 'manual_dev',
      tokenCiphertext: 'enc_cipher_A',
      tokenIv: 'iv_A',
      tokenAuthTag: 'tag_A',
      encryptionKeyVersion: 'v1',
      canvasUserDisplayName: 'Student A',
    });

    const connB = await schoolRepo.upsertConnection({
      userId: userB,
      institutionOrigin: 'https://ucshs-lms.instructure.com',
      credentialMode: 'manual_dev',
      tokenCiphertext: 'enc_cipher_B',
      tokenIv: 'iv_B',
      tokenAuthTag: 'tag_B',
      encryptionKeyVersion: 'v1',
      canvasUserDisplayName: 'Student B',
    });

    // Public projection must never leak encrypted credential fields
    const publicConnA = await schoolRepo.getConnectionForUser(userA);
    assert.ok(publicConnA);
    assert.equal('tokenCiphertext' in publicConnA, false);
    assert.equal('tokenIv' in publicConnA, false);
    assert.equal('tokenAuthTag' in publicConnA, false);

    const secretConnA = await schoolRepo.getConnectionWithSecretForUser(userA);
    assert.equal(secretConnA?.tokenCiphertext, 'enc_cipher_A');

    // Sync courses & all 7 per-course resource categories for User A and User B
    const [courseA1, courseA2] = await schoolRepo.upsertCourses({
      connectionId: connA.id,
      userId: userA,
      courses: [
        {
          canvasId: '101',
          name: 'AP Biology',
          courseCode: 'BIO-101',
          timeZone: 'America/Los_Angeles',
          syllabusHtmlSanitized: '<p>Welcome to AP Biology</p>',
          sourceUrl: 'https://ucshs-lms.instructure.com/courses/101',
        },
        {
          canvasId: '102',
          name: 'Calculus AB',
          courseCode: 'MATH-201',
          timeZone: 'America/Los_Angeles',
          sourceUrl: 'https://ucshs-lms.instructure.com/courses/102',
        },
      ],
      markMissingRemoved: true,
    });

    const [courseB1] = await schoolRepo.upsertCourses({
      connectionId: connB.id,
      userId: userB,
      courses: [
        {
          canvasId: '101',
          name: 'User B Private Course',
          courseCode: 'SEC-999',
        },
      ],
    });

    // User B cannot access User A's course or materials
    assert.equal(await schoolRepo.getCourseByIdForUser(courseA1.id, userB), null);
    assert.equal(await schoolRepo.getCourseMaterialsForUser(courseA1.id, userB), null);
    await assert.rejects(
      () => schoolRepo.recordCourseVisit({ userId: userB, courseId: courseA1.id }),
      SchoolNotFoundError
    );

    // Upsert assignments idempotently and verify partial-sync preservation
    const [assignA1] = await schoolRepo.upsertAssignments({
      connectionId: connA.id,
      userId: userA,
      courseId: courseA1.id,
      assignments: [
        {
          canvasId: 'a1',
          courseCanvasId: '101',
          title: 'Cell Lab Report',
          dueAt: '2026-12-05T23:59:00-08:00',
          dueAtRaw: '2026-12-05T23:59:00-08:00',
          assignmentType: 'file_upload',
          submissionState: 'unsubmitted',
          isCompleted: false,
          pointsPossible: 50,
          sourceUrl: 'https://ucshs-lms.instructure.com/courses/101/assignments/a1',
        },
      ],
      markMissingRemoved: true,
    });

    // Re-running upsert with same canvasId updates in place without duplicating
    await schoolRepo.upsertAssignments({
      connectionId: connA.id,
      userId: userA,
      courseId: courseA1.id,
      assignments: [
        {
          canvasId: 'a1',
          courseCanvasId: '101',
          title: 'Cell Lab Report (Updated)',
          dueAt: '2026-12-06T23:59:00-08:00',
          dueAtRaw: '2026-12-06T23:59:00-08:00',
          assignmentType: 'file_upload',
          submissionState: 'unsubmitted',
          isCompleted: false,
          pointsPossible: 60,
        },
      ],
      markMissingRemoved: false,
    });
    const listA = await schoolRepo.listAssignmentsForUser(userA, { courseId: courseA1.id });
    assert.equal(listA.length, 1);
    assert.equal(listA[0].title, 'Cell Lab Report (Updated)');
    assert.equal(listA[0].pointsPossible, 60);

    // Failed partial sync (empty array + markMissingRemoved: false) must NOT wipe existing data
    await schoolRepo.upsertAssignments({
      connectionId: connA.id,
      userId: userA,
      courseId: courseA1.id,
      assignments: [],
      markMissingRemoved: false,
    });
    assert.equal((await schoolRepo.listAssignmentsForUser(userA, { courseId: courseA1.id })).length, 1);

    // Modules, pages, files, announcements, external links
    await schoolRepo.upsertModulesAndItems({
      connectionId: connA.id,
      userId: userA,
      courseId: courseA1.id,
      modules: [
        { canvasId: 'm1', courseCanvasId: '101', position: 1, name: 'Unit 1: Cells', itemsCount: 1 },
      ],
      items: [
        {
          canvasId: 'mi1',
          courseCanvasId: '101',
          moduleCanvasId: 'm1',
          position: 1,
          title: 'Khan Academy Cell Video',
          itemType: 'ExternalUrl',
          externalUrl: 'https://www.khanacademy.org/science/biology',
        },
      ],
      markMissingRemoved: true,
    });
    await schoolRepo.upsertPages({
      connectionId: connA.id,
      userId: userA,
      courseId: courseA1.id,
      pages: [
        {
          canvasId: 'cell-intro',
          courseCanvasId: '101',
          urlSlug: 'cell-intro',
          title: 'Cell Intro',
          bodyHtmlSanitized: '<p>Cell membrane notes</p>',
        },
      ],
      markMissingRemoved: true,
    });
    const [fileA1] = await schoolRepo.upsertFiles({
      connectionId: connA.id,
      userId: userA,
      courseId: courseA1.id,
      files: [
        {
          canvasId: 'f1',
          courseCanvasId: '101',
          displayName: 'Chapter1.pdf',
          contentType: 'application/pdf',
          sizeBytes: 1024,
          accessState: 'available',
        },
      ],
      markMissingRemoved: true,
    });
    await schoolRepo.upsertAnnouncements({
      connectionId: connA.id,
      userId: userA,
      courseId: courseA1.id,
      announcements: [
        {
          canvasId: 'ann1',
          courseCanvasId: '101',
          title: 'Lab Safety Reminder',
          bodyHtmlSanitized: '<p>Bring goggles.</p>',
          bodyExcerpt: 'Bring goggles.',
          postedAt: '2026-11-29T10:00:00Z',
        },
      ],
      markMissingRemoved: true,
    });
    await schoolRepo.upsertExternalLinks({
      connectionId: connA.id,
      userId: userA,
      courseId: courseA1.id,
      links: [
        {
          canvasId: 'module_item:mi1',
          courseCanvasId: '101',
          title: 'Khan Academy Cell Video',
          destinationUrl: 'https://www.khanacademy.org/science/biology',
          originKind: 'module_item',
        },
      ],
      markMissingRemoved: true,
    });

    const bundleA = await schoolRepo.getCourseMaterialsForUser(courseA1.id, userA);
    assert.ok(bundleA);
    assert.equal(bundleA.modules.length, 1);
    assert.equal(bundleA.modules[0].items.length, 1);
    assert.equal(bundleA.pages.length, 1);
    assert.equal(bundleA.files.length, 1);
    assert.equal(bundleA.announcements.length, 1);
    assert.equal(bundleA.externalLinks.length, 1);
    assert.equal(await schoolRepo.getFileByIdForUser(fileA1.id, userB), null);

    // Estimates: AI and student override stored separately, Canvas fields untouched
    await schoolRepo.upsertAiAssignmentEstimate({
      assignmentId: assignA1.id,
      userId: userA,
      difficulty: 3,
      minMinutes: 45,
      maxMinutes: 75,
      assignmentType: 'file_upload',
      confidence: 'medium',
      reason: 'Includes lab write-up and rubric check.',
      model: 'gemini-3.1-flash-lite',
      estimationVersion: 'v1',
    });
    const withOverride = await schoolRepo.upsertStudentEstimateOverride({
      assignmentId: assignA1.id,
      userId: userA,
      difficulty: 4,
      minMinutes: 90,
      maxMinutes: 120,
    });
    assert.equal(withOverride.aiDifficulty, 3);
    assert.equal(withOverride.studentDifficulty, 4);

    const clearedOverride = await schoolRepo.clearStudentEstimateOverride({
      assignmentId: assignA1.id,
      userId: userA,
    });
    assert.equal(clearedOverride?.studentDifficulty, null);
    assert.equal(clearedOverride?.aiDifficulty, 3);

    await assert.rejects(
      () =>
        schoolRepo.upsertStudentEstimateOverride({
          assignmentId: assignA1.id,
          userId: userB,
          difficulty: 1,
          minMinutes: 5,
          maxMinutes: 10,
        }),
      SchoolNotFoundError
    );

    // Course visits sorted descending and limited to 3
    const [courseA3, courseA4] = await schoolRepo.upsertCourses({
      connectionId: connA.id,
      userId: userA,
      courses: [
        { canvasId: '101', name: 'AP Biology' },
        { canvasId: '102', name: 'Calculus AB' },
        { canvasId: '103', name: 'US History' },
        { canvasId: '104', name: 'Chemistry' },
      ],
      markMissingRemoved: true,
    });
    void courseA3;
    void courseA4;
    const allCoursesA = await schoolRepo.listCoursesForUser(userA);
    assert.equal(allCoursesA.length, 4);
    await schoolRepo.recordCourseVisit({ userId: userA, courseId: allCoursesA[0].id, visitedAt: '2026-11-25T10:00:00Z' });
    await schoolRepo.recordCourseVisit({ userId: userA, courseId: allCoursesA[1].id, visitedAt: '2026-11-26T10:00:00Z' });
    await schoolRepo.recordCourseVisit({ userId: userA, courseId: allCoursesA[2].id, visitedAt: '2026-11-27T10:00:00Z' });
    await schoolRepo.recordCourseVisit({ userId: userA, courseId: allCoursesA[3].id, visitedAt: '2026-11-28T10:00:00Z' });

    const recentA = await schoolRepo.listRecentlyVisitedCourses(userA, 3);
    assert.equal(recentA.length, 3);
    assert.equal(recentA[0].course.id, allCoursesA[3].id);
    assert.equal(recentA[1].course.id, allCoursesA[2].id);
    assert.equal(recentA[2].course.id, allCoursesA[1].id);
    assert.equal((await schoolRepo.listRecentlyVisitedCourses(userB, 3)).length, 0);

    // Disconnect with purgeCache: false scrubs secrets but keeps cached courses
    const softDisc = await schoolRepo.disconnectConnection({ userId: userA, purgeCache: false });
    assert.deepEqual(softDisc, { disconnected: true, purgedCache: false });
    assert.equal(await schoolRepo.getConnectionForUser(userA), null);
    assert.equal(await schoolRepo.getConnectionWithSecretForUser(userA), null);
    assert.equal((await schoolRepo.listCoursesForUser(userA)).length, 4);

    // Reconnect and then disconnect with purgeCache: true (default) wipes cache for A without touching B
    await schoolRepo.upsertConnection({
      userId: userA,
      institutionOrigin: 'https://ucshs-lms.instructure.com',
      credentialMode: 'manual_dev',
      tokenCiphertext: 'enc_cipher_A2',
      tokenIv: 'iv_A2',
      tokenAuthTag: 'tag_A2',
      encryptionKeyVersion: 'v1',
    });
    const hardDisc = await schoolRepo.disconnectConnection({ userId: userA });
    assert.deepEqual(hardDisc, { disconnected: true, purgedCache: true });
    assert.equal((await schoolRepo.listCoursesForUser(userA)).length, 0);
    assert.equal((await schoolRepo.listAssignmentsForUser(userA)).length, 0);

    // User B remains untouched
    assert.ok(await schoolRepo.getConnectionForUser(userB));
    assert.ok(await schoolRepo.getCourseByIdForUser(courseB1.id, userB));
  } finally {
    fs.rmSync(tempDir, { recursive: true, force: true });
  }
});

test('Many-to-many Notes groups <-> courses linking enforces ownership and preserves notes/groups on unlink', async () => {
  const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'folionote-school-links-'));
  const notesRepo = new LocalDevNotesRepository(path.join(tempDir, 'notes'));
  const schoolRepo = new LocalDevSchoolRepository(path.join(tempDir, 'school'), () => notesRepo);

  try {
    const userA = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
    const userB = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb';

    const connA = await schoolRepo.upsertConnection({
      userId: userA,
      institutionOrigin: 'https://ucshs-lms.instructure.com',
      credentialMode: 'manual_dev',
      tokenCiphertext: 'c1',
      tokenIv: 'iv1',
      tokenAuthTag: 'tag1',
      encryptionKeyVersion: 'v1',
    });
    const connB = await schoolRepo.upsertConnection({
      userId: userB,
      institutionOrigin: 'https://ucshs-lms.instructure.com',
      credentialMode: 'manual_dev',
      tokenCiphertext: 'c2',
      tokenIv: 'iv2',
      tokenAuthTag: 'tag2',
      encryptionKeyVersion: 'v1',
    });

    const [courseA1, courseA2] = await schoolRepo.upsertCourses({
      connectionId: connA.id,
      userId: userA,
      courses: [
        { canvasId: 'c1', name: 'General Biology' },
        { canvasId: 'c2', name: 'Cell Physiology' },
      ],
    });
    const [courseB1] = await schoolRepo.upsertCourses({
      connectionId: connB.id,
      userId: userB,
      courses: [{ canvasId: 'c9', name: 'World History' }],
    });

    const { group: groupBio } = await notesRepo.createOrGetGroup(userA, 'Biology');
    const { group: groupLab } = await notesRepo.createOrGetGroup(userA, 'Lab Notes');
    const { group: groupB } = await notesRepo.createOrGetGroup(userB, 'History');

    const noteA = await notesRepo.createNote({
      userId: userA,
      groupId: groupBio.id,
      title: 'Mitochondria Notes',
      subject: 'Biology',
      editorJson: { type: 'doc', content: [{ type: 'paragraph', content: [{ type: 'text', text: 'ATP' }] }] },
      studyNoteJson: { version: 1, title: 'Mitochondria Notes', sections: [] },
      sourceRefs: [],
      formattingProfileId: null,
      formattingProfileName: 'Default Study Notes',
      translatedToEnglish: false,
    });

    // 1 course -> multiple groups, and 1 group -> multiple courses
    await schoolRepo.linkCourseToGroup({ userId: userA, courseId: courseA1.id, groupId: groupBio.id });
    await schoolRepo.linkCourseToGroup({ userId: userA, courseId: courseA1.id, groupId: groupLab.id });
    await schoolRepo.linkCourseToGroup({ userId: userA, courseId: courseA2.id, groupId: groupBio.id });

    // Idempotent duplicate link does not duplicate
    await schoolRepo.linkCourseToGroup({ userId: userA, courseId: courseA1.id, groupId: groupBio.id });

    const linksForCourse1 = await schoolRepo.listLinkedGroupsForCourse(courseA1.id, userA);
    assert.deepEqual(
      linksForCourse1.map((l) => l.groupName),
      ['Biology', 'Lab Notes']
    );

    const allLinksA = await schoolRepo.listAllCourseGroupLinksForUser(userA);
    assert.equal(allLinksA.length, 3);

    // Cross-user course or group link attempts must fail
    await assert.rejects(
      () => schoolRepo.linkCourseToGroup({ userId: userA, courseId: courseA1.id, groupId: groupB.id }),
      SchoolNotFoundError
    );
    await assert.rejects(
      () => schoolRepo.linkCourseToGroup({ userId: userA, courseId: courseB1.id, groupId: groupBio.id }),
      SchoolNotFoundError
    );
    await assert.rejects(
      () => schoolRepo.linkCourseToGroup({ userId: userB, courseId: courseA1.id, groupId: groupBio.id }),
      SchoolNotFoundError
    );

    // Unlink removes only link metadata and leaves Notes group & notes completely intact
    const unlinked = await schoolRepo.unlinkCourseFromGroup({
      userId: userA,
      courseId: courseA1.id,
      groupId: groupBio.id,
    });
    assert.equal(unlinked, true);
    assert.equal((await schoolRepo.listLinkedGroupsForCourse(courseA1.id, userA)).length, 1);
    assert.ok(await notesRepo.getGroupByIdForUser(groupBio.id, userA));
    assert.ok(await notesRepo.getNoteByIdForUser(noteA.id, userA));
  } finally {
    fs.rmSync(tempDir, { recursive: true, force: true });
  }
});

test('Account deletion purges all School records and credentials for deleted user while keeping other users intact', async () => {
  const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'folionote-school-delete-'));
  const repo = new LocalDevAuthRepository(path.join(tempDir, 'auth.json'));
  const workspaceRepo = new LocalDevWorkspaceRepository(path.join(tempDir, 'workspace'));
  const notesRepo = new LocalDevNotesRepository(path.join(tempDir, 'notes'));
  const quizzesRepo = new LocalDevQuizzesRepository(path.join(tempDir, 'quizzes'));
  const schoolRepo = new LocalDevSchoolRepository(path.join(tempDir, 'school'), () => notesRepo);
  const config = loadServerConfig({
    NODE_ENV: 'test',
    ALLOW_LOCAL_DEV_STORE: 'true',
  });

  const app = createApp({
    repo,
    workspaceRepo,
    notesRepo,
    quizzesRepo,
    schoolRepo,
    config,
  });

  const server = http.createServer(app);
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const { port } = server.address() as AddressInfo;
  const baseUrl = `http://127.0.0.1:${port}`;

  try {
    const regARes = await fetch(`${baseUrl}/api/auth/register`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-Requested-With': 'FolioNote' },
      body: JSON.stringify({
        username: 'school_alpha',
        password: 'AlphaPassword1!',
        confirmPassword: 'AlphaPassword1!',
        theme: 'light',
      }),
    });
    assert.equal(regARes.status, 201);
    const cookieA = (regARes.headers.get('set-cookie') ?? '').split(';')[0];
    const userA = ((await regARes.json()) as { user: { id: string } }).user.id;

    const regBRes = await fetch(`${baseUrl}/api/auth/register`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-Requested-With': 'FolioNote' },
      body: JSON.stringify({
        username: 'school_beta',
        password: 'BetaPassword1!',
        confirmPassword: 'BetaPassword1!',
        theme: 'dark',
      }),
    });
    assert.equal(regBRes.status, 201);
    const userB = ((await regBRes.json()) as { user: { id: string } }).user.id;

    // Seed School data for both A and B
    const connA = await schoolRepo.upsertConnection({
      userId: userA,
      institutionOrigin: 'https://ucshs-lms.instructure.com',
      credentialMode: 'manual_dev',
      tokenCiphertext: 'secret_a',
      tokenIv: 'iv_a',
      tokenAuthTag: 'tag_a',
      encryptionKeyVersion: 'v1',
    });
    const [courseA] = await schoolRepo.upsertCourses({
      connectionId: connA.id,
      userId: userA,
      courses: [{ canvasId: '1', name: 'Physics' }],
    });
    const [assignA] = await schoolRepo.upsertAssignments({
      connectionId: connA.id,
      userId: userA,
      courseId: courseA.id,
      assignments: [{ canvasId: '10', courseCanvasId: '1', title: 'Lab 1' }],
    });
    await schoolRepo.upsertAiAssignmentEstimate({
      assignmentId: assignA.id,
      userId: userA,
      difficulty: 2,
      minMinutes: 20,
      maxMinutes: 30,
      assignmentType: 'quiz',
      confidence: 'high',
      reason: 'Short quiz',
      model: 'gemini-3.1-flash-lite',
      estimationVersion: 'v1',
    });
    const { group: groupA } = await notesRepo.createOrGetGroup(userA, 'Physics Group');
    await schoolRepo.linkCourseToGroup({ userId: userA, courseId: courseA.id, groupId: groupA.id });
    await schoolRepo.recordCourseVisit({ userId: userA, courseId: courseA.id });

    const connB = await schoolRepo.upsertConnection({
      userId: userB,
      institutionOrigin: 'https://ucshs-lms.instructure.com',
      credentialMode: 'manual_dev',
      tokenCiphertext: 'secret_b',
      tokenIv: 'iv_b',
      tokenAuthTag: 'tag_b',
      encryptionKeyVersion: 'v1',
    });
    const [courseB] = await schoolRepo.upsertCourses({
      connectionId: connB.id,
      userId: userB,
      courses: [{ canvasId: '2', name: 'Chemistry' }],
    });

    // Delete User A via HTTP endpoint
    const delRes = await fetch(`${baseUrl}/api/auth/delete-account`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'X-Requested-With': 'FolioNote',
        Cookie: cookieA,
      },
      body: JSON.stringify({
        password: 'AlphaPassword1!',
        usernameConfirmation: 'school_alpha',
        confirmPermanentDeletion: true,
      }),
    });
    assert.equal(delRes.status, 200);

    // User A's School data is completely gone
    assert.equal(await schoolRepo.getConnectionForUser(userA), null);
    assert.equal(await schoolRepo.getConnectionWithSecretForUser(userA), null);
    assert.equal((await schoolRepo.listCoursesForUser(userA)).length, 0);
    assert.equal((await schoolRepo.listAssignmentsForUser(userA)).length, 0);
    assert.equal((await schoolRepo.listRecentlyVisitedCourses(userA)).length, 0);
    assert.equal((await schoolRepo.listAllCourseGroupLinksForUser(userA)).length, 0);

    // Also verify direct executeAccountDeletion invocation cleans up User B
    assert.ok(await schoolRepo.getConnectionForUser(userB));
    assert.ok(await schoolRepo.getCourseByIdForUser(courseB.id, userB));
    await executeAccountDeletion({
      userId: userB,
      authRepo: repo,
      workspaceRepo,
      notesRepo,
      quizzesRepo,
      schoolRepo,
      maxAttempts: 2,
      retryDelayMs: 0,
    });
    assert.equal(await schoolRepo.getConnectionForUser(userB), null);
    assert.equal((await schoolRepo.listCoursesForUser(userB)).length, 0);
  } finally {
    await new Promise<void>((resolve) => server.close(() => resolve()));
    fs.rmSync(tempDir, { recursive: true, force: true });
  }
});
