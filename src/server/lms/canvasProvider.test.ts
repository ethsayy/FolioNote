import assert from 'node:assert/strict';
import test from 'node:test';
import { type LmsConnectionCredentials, LmsProviderError } from './contracts/LmsProvider.ts';
import { CanvasProvider } from './providers/canvas/CanvasProvider.ts';
import type { FetchLike } from './providers/canvas/canvasHttpClient.ts';

const FAKE_CREDENTIALS: LmsConnectionCredentials = {
  connectionId: 'conn-test-1',
  institutionOrigin: 'https://ucshs-lms.instructure.com',
  accessToken: 'fake-test-token-for-mock-suite-only',
};

const PUBLIC_DNS = async () => [{ address: '54.212.100.12', family: 4 as const }];
const NO_SLEEP = async () => {};

function jsonResponse(
  body: unknown,
  init: { status?: number; headers?: Record<string, string> } = {}
): Response {
  return new Response(JSON.stringify(body), {
    status: init.status ?? 200,
    headers: {
      'content-type': 'application/json',
      ...(init.headers ?? {}),
    },
  });
}

test('CanvasProvider retrieves all 8 resource categories using fake credentials and mocked responses', async () => {
  const seenAuthHeaders: Array<string | null> = [];
  const seenMethods: string[] = [];

  const mockFetch: FetchLike = async (input, init) => {
    seenMethods.push((init?.method ?? 'GET').toUpperCase());
    const headers = new Headers(init?.headers);
    seenAuthHeaders.push(headers.get('authorization'));
    assert.equal(init?.redirect, 'manual');

    const url = new URL(input);
    const key = `${url.pathname}${url.search}`;

    if (url.pathname === '/api/v1/users/self') {
      return jsonResponse({ id: 42, name: 'Alex Student' });
    }

    if (url.pathname === '/api/v1/courses' && !url.search.includes('page=2')) {
      return jsonResponse(
        [
          {
            id: 101,
            name: 'AP Biology',
            course_code: 'BIO-301',
            workflow_state: 'available',
            time_zone: 'America/Los_Angeles',
            term: { id: 1, name: 'Fall 2026' },
            sections: [{ id: 11, name: 'Period 2' }],
            syllabus_body:
              '<p>Welcome!</p><script>alert(1)</script><p><a href="https://bio.example.org/lab">Lab Guide</a></p>',
          },
          // Restricted past course without name should be filtered cleanly
          { id: 999, access_restricted_by_date: true },
        ],
        {
          headers: {
            link: '<https://ucshs-lms.instructure.com/api/v1/courses?page=2>; rel="next"',
          },
        }
      );
    }

    if (key.startsWith('/api/v1/courses?page=2')) {
      return jsonResponse([
        {
          id: 102,
          name: 'World History',
          course_code: 'HIST-201',
          workflow_state: 'available',
        },
      ]);
    }

    if (url.pathname === '/api/v1/courses/101') {
      return jsonResponse({
        id: 101,
        name: 'AP Biology',
        syllabus_body:
          '<h2>Course Syllabus</h2><iframe src="https://bad.test"></iframe><a href="https://bio.example.org/syllabus">External Syllabus</a>',
      });
    }

    if (url.pathname === '/api/v1/courses/101/assignments') {
      return jsonResponse([
        {
          id: 5001,
          name: 'Cellular Respiration Quiz',
          description: '<p>Timed online check.</p><script>bad()</script>',
          due_at: '2026-09-15T23:59:00-07:00',
          points_possible: 25,
          submission_types: ['online_quiz'],
          is_quiz_assignment: true,
          html_url: 'https://ucshs-lms.instructure.com/courses/101/assignments/5001',
          submission: { workflow_state: 'unsubmitted', submitted_at: null },
        },
        {
          id: 5002,
          name: 'Unit 1 Reflection',
          description: '<p>Submit your reflection essay.</p>',
          due_at: '2026-09-10T23:59:00Z',
          points_possible: 50,
          submission_types: ['online_upload'],
          submission: { workflow_state: 'submitted', submitted_at: '2026-09-10T20:00:00Z' },
        },
        {
          id: 5003,
          name: 'Mixed Prompt',
          submission_types: ['online_upload', 'online_text_entry', 'external_tool'],
          submission: null,
        },
      ]);
    }

    if (url.pathname === '/api/v1/courses/101/modules') {
      return jsonResponse([
        {
          id: 701,
          name: 'Unit 1: Cells',
          position: 1,
          workflow_state: 'active',
          items_count: 2,
          items: [
            {
              id: 7101,
              position: 1,
              title: 'Cell Notes Page',
              type: 'Page',
              page_url: 'cell-notes',
              html_url: 'https://ucshs-lms.instructure.com/courses/101/modules/items/7101',
            },
            {
              id: 7102,
              position: 2,
              title: 'Interactive Cell Explorer',
              type: 'ExternalUrl',
              external_url: 'https://learn.genetics.utah.edu/content/cells/',
              html_url: 'https://ucshs-lms.instructure.com/courses/101/modules/items/7102',
            },
          ],
        },
        {
          id: 702,
          name: 'Unit 2: Genetics',
          position: 2,
          items_count: 1,
          items: [], // Simulates Canvas omitting inline items when module is large
        },
      ]);
    }

    if (url.pathname === '/api/v1/courses/101/modules/702/items') {
      return jsonResponse([
        {
          id: 7201,
          position: 1,
          title: 'Genetics Worksheet PDF',
          type: 'File',
          content_id: 8001,
        },
      ]);
    }

    if (url.pathname === '/api/v1/courses/101/pages' && url.searchParams.has('per_page')) {
      return jsonResponse([
        {
          page_id: 301,
          url: 'cell-notes',
          title: 'Cell Notes',
          updated_at: '2026-09-01T12:00:00Z',
          published: true,
        },
        {
          page_id: 302,
          url: 'restricted-page',
          title: 'Teacher Key',
          locked_for_user: true,
        },
      ]);
    }

    if (url.pathname === '/api/v1/courses/101/pages/cell-notes') {
      return jsonResponse({
        page_id: 301,
        url: 'cell-notes',
        title: 'Cell Notes',
        body: '<p>Mitochondria overview</p><a href="https://ncbi.nlm.nih.gov/books/">NCBI Reference</a>',
        updated_at: '2026-09-01T12:00:00Z',
        html_url: 'https://ucshs-lms.instructure.com/courses/101/pages/cell-notes',
      });
    }

    if (url.pathname === '/api/v1/courses/101/folders') {
      return jsonResponse([{ id: 91, full_name: 'course files/Handouts' }]);
    }

    if (url.pathname === '/api/v1/courses/101/files') {
      return jsonResponse([
        {
          id: 8001,
          folder_id: 91,
          display_name: 'Genetics Worksheet.pdf',
          'content-type': 'application/pdf',
          size: 102400,
          url: 'https://ucshs-lms.instructure.com/files/8001/download?verifier=SECRET_VERIFIER',
          locked_for_user: false,
          updated_at: '2026-09-02T09:00:00Z',
        },
        {
          id: 8002,
          display_name: 'Exam Answer Key.pdf',
          locked_for_user: true,
          hidden_for_user: false,
        },
      ]);
    }

    if (url.pathname === '/api/v1/announcements') {
      return jsonResponse([
        {
          id: 9001,
          title: 'Lab Safety Reminder',
          message:
            '<p>Bring goggles tomorrow.</p><a href="https://safety.example.org/rules">Safety Rules</a>',
          posted_at: '2026-09-03T15:00:00Z',
          context_code: 'course_101',
          html_url: 'https://ucshs-lms.instructure.com/courses/101/discussion_topics/9001',
        },
      ]);
    }

    return jsonResponse({ message: 'Not mocked' }, { status: 404 });
  };

  const provider = new CanvasProvider({
    fetchFn: mockFetch,
    dnsLookup: PUBLIC_DNS,
    allowedHosts: ['ucshs-lms.instructure.com'],
    sleepFn: NO_SLEEP,
  });

  // 1. Verify connection
  const check = await provider.verifyConnection(FAKE_CREDENTIALS);
  assert.equal(check.ok, true);
  assert.equal(check.providerUserId, '42');
  assert.equal(check.displayName, 'Alex Student');

  // 2. Courses (paginated across 2 pages, filters nameless restricted course)
  const courses = await provider.listCourses(FAKE_CREDENTIALS);
  assert.equal(courses.length, 2);
  assert.equal(courses[0].name, 'AP Biology');
  assert.equal(courses[0].termName, 'Fall 2026');
  assert.equal(courses[0].sectionName, 'Period 2');
  assert.equal(courses[0].syllabusHtmlSanitized?.includes('<script'), false);

  // 3. Syllabus
  const syllabus = await provider.getSyllabus(FAKE_CREDENTIALS, '101');
  assert.ok(syllabus?.syllabusHtmlSanitized);
  assert.equal(syllabus.syllabusHtmlSanitized.includes('<iframe'), false);

  // 4. Assignments (timezone fidelity + type classification + submission completion)
  const assignments = await provider.listAssignments(FAKE_CREDENTIALS, '101');
  assert.equal(assignments.length, 3);
  assert.equal(assignments[0].assignmentType, 'quiz');
  assert.equal(assignments[0].isCompleted, false);
  assert.equal(assignments[0].dueAtRaw, '2026-09-15T23:59:00-07:00');
  assert.equal(assignments[0].dueAt, '2026-09-16T06:59:00.000Z');
  assert.equal(assignments[0].descriptionHtmlSanitized?.includes('<script'), false);
  assert.equal(assignments[1].assignmentType, 'file_upload');
  assert.equal(assignments[1].isCompleted, true);
  assert.equal(assignments[2].assignmentType, 'external_tool');

  // 5. Modules (inline items + fallback fetch for empty inline items)
  const modules = await provider.listModules(FAKE_CREDENTIALS, '101');
  assert.equal(modules.length, 2);
  assert.equal(modules[0].items.length, 2);
  assert.equal(modules[1].items.length, 1);
  assert.equal(modules[1].items[0].contentCanvasId, '8001');

  // 6. Pages (detail fallback for unlocked page, preserves locked page metadata)
  const pages = await provider.listPages(FAKE_CREDENTIALS, '101');
  assert.equal(pages.length, 2);
  assert.match(pages[0].bodyHtmlSanitized ?? '', /Mitochondria overview/);
  assert.equal(pages[1].bodyHtmlSanitized, null);

  // 7. Files (metadata only, NO verifier token leaked into sourceUrl or providerData)
  const files = await provider.listFiles(FAKE_CREDENTIALS, '101');
  assert.equal(files.length, 2);
  assert.equal(files[0].folderPath, 'course files/Handouts');
  assert.equal(files[0].accessState, 'available');
  assert.equal(files[0].sourceUrl?.includes('SECRET_VERIFIER'), false);
  assert.equal(JSON.stringify(files[0]).includes('SECRET_VERIFIER'), false);
  assert.equal(files[1].accessState, 'locked');

  // 8. Announcements & External Links
  const announcements = await provider.listAnnouncements(FAKE_CREDENTIALS, ['101']);
  assert.equal(announcements.length, 1);
  assert.equal(announcements[0].courseCanvasId, '101');

  const links = await provider.listExternalLinks(FAKE_CREDENTIALS, '101', {
    modules,
    syllabus,
    pages,
    announcements,
  });
  assert.deepEqual(
    links.map((l) => l.destinationUrl).sort(),
    [
      'https://bio.example.org/syllabus',
      'https://learn.genetics.utah.edu/content/cells/',
      'https://ncbi.nlm.nih.gov/books/',
      'https://safety.example.org/rules',
    ]
  );

  // All API calls used GET only and Bearer header
  assert.equal(seenMethods.every((m) => m === 'GET'), true);
  assert.equal(
    seenAuthHeaders.every((h) => h === `Bearer ${FAKE_CREDENTIALS.accessToken}`),
    true
  );
});

test('CanvasProvider handles 401, 403, 404, 429 Retry-After, 5xx, timeout, malformed JSON, and cross-origin pagination safely without leaking token', async () => {
  // 401 unauthorized
  const provider401 = new CanvasProvider({
    dnsLookup: PUBLIC_DNS,
    sleepFn: NO_SLEEP,
    fetchFn: async () =>
      jsonResponse(
        { error: `Invalid token ${FAKE_CREDENTIALS.accessToken}` },
        { status: 401 }
      ),
  });
  await assert.rejects(
    () => provider401.verifyConnection(FAKE_CREDENTIALS),
    (err: unknown) =>
      err instanceof LmsProviderError &&
      err.kind === 'unauthorized' &&
      !err.message.includes(FAKE_CREDENTIALS.accessToken)
  );

  // 403 forbidden
  const provider403 = new CanvasProvider({
    dnsLookup: PUBLIC_DNS,
    sleepFn: NO_SLEEP,
    fetchFn: async () => jsonResponse({ message: 'Forbidden' }, { status: 403 }),
  });
  await assert.rejects(
    () => provider403.listFiles(FAKE_CREDENTIALS, '101'),
    (err: unknown) => err instanceof LmsProviderError && err.kind === 'forbidden'
  );

  // 404 getSyllabus returns null gracefully
  const provider404 = new CanvasProvider({
    dnsLookup: PUBLIC_DNS,
    sleepFn: NO_SLEEP,
    fetchFn: async () => jsonResponse({ message: 'Not found' }, { status: 404 }),
  });
  assert.equal(await provider404.getSyllabus(FAKE_CREDENTIALS, '101'), null);

  // 429 retries bounded Retry-After and succeeds
  let attempt429 = 0;
  const provider429 = new CanvasProvider({
    dnsLookup: PUBLIC_DNS,
    sleepFn: NO_SLEEP,
    fetchFn: async () => {
      attempt429 += 1;
      if (attempt429 === 1) {
        return jsonResponse({ errors: 'rate limited' }, { status: 429, headers: { 'retry-after': '1' } });
      }
      return jsonResponse({ id: 7, name: 'Recovered User' });
    },
  });
  const recovered = await provider429.verifyConnection(FAKE_CREDENTIALS);
  assert.equal(attempt429, 2);
  assert.equal(recovered.displayName, 'Recovered User');

  // 429 exceeding maxRetryAfterSeconds fails cleanly as rate_limited
  const provider429Long = new CanvasProvider({
    dnsLookup: PUBLIC_DNS,
    sleepFn: NO_SLEEP,
    maxRetryAfterSeconds: 5,
    fetchFn: async () =>
      jsonResponse({ errors: 'rate limited' }, { status: 429, headers: { 'retry-after': '60' } }),
  });
  await assert.rejects(
    () => provider429Long.verifyConnection(FAKE_CREDENTIALS),
    (err: unknown) =>
      err instanceof LmsProviderError && err.kind === 'rate_limited' && err.retryAfterSeconds === 60
  );

  // 5xx retries and then fails with upstream_error
  let attempts5xx = 0;
  const provider5xx = new CanvasProvider({
    dnsLookup: PUBLIC_DNS,
    sleepFn: NO_SLEEP,
    maxRetries: 1,
    fetchFn: async () => {
      attempts5xx += 1;
      return jsonResponse({ error: 'oops' }, { status: 502 });
    },
  });
  await assert.rejects(
    () => provider5xx.listCourses(FAKE_CREDENTIALS),
    (err: unknown) => err instanceof LmsProviderError && err.kind === 'upstream_error'
  );
  assert.equal(attempts5xx, 2);

  // AbortError -> timeout
  const providerTimeout = new CanvasProvider({
    dnsLookup: PUBLIC_DNS,
    sleepFn: NO_SLEEP,
    maxRetries: 0,
    fetchFn: async () => {
      const abortErr = new Error('The operation was aborted');
      abortErr.name = 'AbortError';
      throw abortErr;
    },
  });
  await assert.rejects(
    () => providerTimeout.verifyConnection(FAKE_CREDENTIALS),
    (err: unknown) => err instanceof LmsProviderError && err.kind === 'timeout'
  );

  // Malformed JSON -> invalid_response
  const providerMalformed = new CanvasProvider({
    dnsLookup: PUBLIC_DNS,
    sleepFn: NO_SLEEP,
    fetchFn: async () => new Response('not-json', { status: 200 }),
  });
  await assert.rejects(
    () => providerMalformed.verifyConnection(FAKE_CREDENTIALS),
    (err: unknown) => err instanceof LmsProviderError && err.kind === 'invalid_response'
  );

  // Cross-origin pagination next link -> ssrf_blocked
  const providerEvilPagination = new CanvasProvider({
    dnsLookup: PUBLIC_DNS,
    sleepFn: NO_SLEEP,
    fetchFn: async () =>
      jsonResponse([], {
        headers: {
          link: '<https://attacker.example.com/api/v1/courses?page=2>; rel="next"',
        },
      }),
  });
  await assert.rejects(
    () => providerEvilPagination.listCourses(FAKE_CREDENTIALS),
    (err: unknown) => err instanceof LmsProviderError && err.kind === 'ssrf_blocked'
  );

  // Unexpected API 302 redirect -> ssrf_blocked (never forwards Bearer across origins)
  const providerRedirect = new CanvasProvider({
    dnsLookup: PUBLIC_DNS,
    sleepFn: NO_SLEEP,
    fetchFn: async () =>
      new Response(null, {
        status: 302,
        headers: { location: 'https://attacker.example.com/steal-token' },
      }),
  });
  await assert.rejects(
    () => providerRedirect.verifyConnection(FAKE_CREDENTIALS),
    (err: unknown) => err instanceof LmsProviderError && err.kind === 'ssrf_blocked'
  );
});

test('CanvasProvider.fetchFileBytes enforces file lock state, byte limits, and strips Bearer on CDN redirect', async () => {
  const requests: Array<{ url: string; hasAuth: boolean }> = [];

  const mockFetch: FetchLike = async (input, init) => {
    const headers = new Headers(init?.headers);
    requests.push({ url: input, hasAuth: headers.has('authorization') });

    if (input.endsWith('/api/v1/courses/101/files/8001')) {
      return jsonResponse({
        id: 8001,
        display_name: 'Lecture1.pdf',
        'content-type': 'application/pdf',
        size: 11,
        locked_for_user: false,
        url: 'https://ucshs-lms.instructure.com/files/8001/download?verifier=abc',
      });
    }

    if (input.startsWith('https://ucshs-lms.instructure.com/files/8001/download')) {
      return new Response(null, {
        status: 302,
        headers: {
          location: 'https://instructure-uploads.s3.us-east-1.amazonaws.com/blob-8001',
        },
      });
    }

    if (input.startsWith('https://instructure-uploads.s3.us-east-1.amazonaws.com/blob-8001')) {
      return new Response(Buffer.from('hello-bytes'), {
        status: 200,
        headers: { 'content-type': 'application/pdf' },
      });
    }

    if (input.endsWith('/api/v1/courses/101/files/8002')) {
      return jsonResponse({
        id: 8002,
        display_name: 'Locked.pdf',
        locked_for_user: true,
        url: null,
      });
    }

    if (input.endsWith('/api/v1/courses/101/files/8003')) {
      return jsonResponse({
        id: 8003,
        display_name: 'Huge.zip',
        size: 50_000_000,
        locked_for_user: false,
        url: 'https://instructure-uploads.s3.us-east-1.amazonaws.com/huge',
      });
    }

    return jsonResponse({ message: 'Not found' }, { status: 404 });
  };

  const provider = new CanvasProvider({
    fetchFn: mockFetch,
    dnsLookup: PUBLIC_DNS,
    sleepFn: NO_SLEEP,
    maxFileBytes: 1024,
  });

  const downloaded = await provider.fetchFileBytes(FAKE_CREDENTIALS, '101', '8001');
  assert.equal(downloaded.filename, 'Lecture1.pdf');
  assert.equal(downloaded.contentType, 'application/pdf');
  assert.equal(downloaded.data.toString('utf8'), 'hello-bytes');

  // Verify Bearer token was sent to Canvas origin only, NEVER to the external S3 redirect
  assert.equal(requests.length, 3);
  assert.equal(requests[0].hasAuth, true);
  assert.equal(requests[1].hasAuth, true);
  assert.equal(requests[2].url.includes('amazonaws.com'), true);
  assert.equal(requests[2].hasAuth, false);

  await assert.rejects(
    () => provider.fetchFileBytes(FAKE_CREDENTIALS, '101', '8002'),
    (err: unknown) => err instanceof LmsProviderError && err.kind === 'file_unavailable'
  );

  await assert.rejects(
    () => provider.fetchFileBytes(FAKE_CREDENTIALS, '101', '8003'),
    (err: unknown) => err instanceof LmsProviderError && err.kind === 'file_too_large'
  );
});

test('CanvasProvider fails fast on AbortError timeouts without retry amplification, prioritizes active courses with fallback, and fetches pages concurrently', async () => {
  // 1. Timeout fails in a single attempt even when maxRetries > 0
  let timeoutAttempts = 0;
  const timeoutProvider = new CanvasProvider({
    dnsLookup: PUBLIC_DNS,
    sleepFn: NO_SLEEP,
    maxRetries: 2,
    fetchFn: async () => {
      timeoutAttempts += 1;
      const err = new Error('The operation was aborted due to timeout');
      err.name = 'AbortError';
      throw err;
    },
  });
  await assert.rejects(
    () => timeoutProvider.verifyConnection(FAKE_CREDENTIALS),
    (err: unknown) => err instanceof LmsProviderError && err.kind === 'timeout'
  );
  assert.equal(timeoutAttempts, 1);

  // 2. Active enrollment filter queries enrollment_state=active first and falls back cleanly if empty
  const seenCourseQueries: string[] = [];
  const fallbackProvider = new CanvasProvider({
    dnsLookup: PUBLIC_DNS,
    sleepFn: NO_SLEEP,
    fetchFn: async (input) => {
      const url = new URL(input);
      if (url.pathname === '/api/v1/courses') {
        seenCourseQueries.push(url.search);
        if (url.searchParams.get('enrollment_state') === 'active') {
          return jsonResponse([]);
        }
        return jsonResponse([
          { id: 810, name: 'Concluded Course', workflow_state: 'completed' },
        ]);
      }
      return jsonResponse({ message: 'Not found' }, { status: 404 });
    },
  });
  const fallbackCourses = await fallbackProvider.listCourses(FAKE_CREDENTIALS);
  assert.equal(fallbackCourses.length, 1);
  assert.equal(fallbackCourses[0].canvasId, '810');
  assert.equal(seenCourseQueries.length, 2);
  assert.match(seenCourseQueries[0], /enrollment_state=active/);
  assert.equal(seenCourseQueries[1].includes('enrollment_state=active'), false);

  // 3. listPages fetches multiple unlocked page bodies safely
  const pageSlugs = ['p1', 'p2', 'p3', 'p4', 'p5', 'p6'];
  const pagesProvider = new CanvasProvider({
    dnsLookup: PUBLIC_DNS,
    sleepFn: NO_SLEEP,
    fetchFn: async (input) => {
      const url = new URL(input);
      if (url.pathname === '/api/v1/courses/50/pages' && url.searchParams.has('per_page')) {
        return jsonResponse(
          pageSlugs.map((slug, idx) => ({
            page_id: 900 + idx,
            url: slug,
            title: `Page ${slug}`,
            published: true,
          }))
        );
      }
      const detailMatch = url.pathname.match(/^\/api\/v1\/courses\/50\/pages\/([^/]+)$/);
      if (detailMatch) {
        const slug = detailMatch[1];
        return jsonResponse({
          page_id: 900,
          url: slug,
          title: `Page ${slug}`,
          body: `<p>Body for ${slug}</p>`,
        });
      }
      return jsonResponse({ message: 'Not found' }, { status: 404 });
    },
  });
  const pages = await pagesProvider.listPages(FAKE_CREDENTIALS, '50');
  assert.equal(pages.length, 6);
  for (const slug of pageSlugs) {
    const match = pages.find((p) => p.urlSlug === slug);
    assert.ok(match);
    assert.match(match.bodyHtmlSanitized ?? '', new RegExp(`Body for ${slug}`));
  }
});

