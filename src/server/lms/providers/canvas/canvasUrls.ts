import { CanvasUrlValidationError } from '../../security/canvasUrlValidator.ts';

const SAFE_CANVAS_ID_REGEX = /^[a-zA-Z0-9_-]{1,64}$/;
const SAFE_PAGE_SLUG_REGEX = /^[a-zA-Z0-9._~%-]{1,200}$/;

function assertCanvasId(rawId: string, label: string): string {
  const trimmed = String(rawId ?? '').trim();
  if (!SAFE_CANVAS_ID_REGEX.test(trimmed)) {
    throw new CanvasUrlValidationError('invalid_path', `Invalid Canvas ${label} identifier.`);
  }
  return encodeURIComponent(trimmed);
}

function assertPageSlug(rawSlug: string): string {
  const trimmed = String(rawSlug ?? '').trim();
  if (
    !SAFE_PAGE_SLUG_REGEX.test(trimmed) ||
    trimmed === '.' ||
    trimmed === '..' ||
    trimmed.includes('..')
  ) {
    throw new CanvasUrlValidationError('invalid_path', 'Invalid Canvas page slug.');
  }
  return encodeURIComponent(trimmed);
}

function normalizePerPage(perPage: number): number {
  if (!Number.isInteger(perPage) || perPage < 1) return 50;
  return Math.min(perPage, 100);
}

export function buildSelfUserUrl(institutionOrigin: string): string {
  return `${institutionOrigin}/api/v1/users/self`;
}

export function buildCoursesUrl(
  institutionOrigin: string,
  perPage = 50,
  options?: { enrollmentState?: 'active' }
): string {
  const url = new URL(`${institutionOrigin}/api/v1/courses`);
  url.searchParams.set('per_page', String(normalizePerPage(perPage)));
  if (options?.enrollmentState) {
    url.searchParams.set('enrollment_state', options.enrollmentState);
  }
  url.searchParams.append('include[]', 'term');
  url.searchParams.append('include[]', 'sections');
  url.searchParams.append('include[]', 'course_image');
  url.searchParams.append('include[]', 'syllabus_body');
  return url.toString();
}

export function buildCourseSyllabusUrl(institutionOrigin: string, courseId: string): string {
  const safeCourseId = assertCanvasId(courseId, 'course');
  const url = new URL(`${institutionOrigin}/api/v1/courses/${safeCourseId}`);
  url.searchParams.append('include[]', 'syllabus_body');
  return url.toString();
}

export function buildAssignmentsUrl(
  institutionOrigin: string,
  courseId: string,
  perPage = 50
): string {
  const safeCourseId = assertCanvasId(courseId, 'course');
  const url = new URL(`${institutionOrigin}/api/v1/courses/${safeCourseId}/assignments`);
  url.searchParams.set('per_page', String(normalizePerPage(perPage)));
  url.searchParams.append('include[]', 'submission');
  return url.toString();
}

export function buildModulesUrl(
  institutionOrigin: string,
  courseId: string,
  perPage = 50
): string {
  const safeCourseId = assertCanvasId(courseId, 'course');
  const url = new URL(`${institutionOrigin}/api/v1/courses/${safeCourseId}/modules`);
  url.searchParams.set('per_page', String(normalizePerPage(perPage)));
  url.searchParams.append('include[]', 'items');
  return url.toString();
}

export function buildModuleItemsUrl(
  institutionOrigin: string,
  courseId: string,
  moduleId: string,
  perPage = 50
): string {
  const safeCourseId = assertCanvasId(courseId, 'course');
  const safeModuleId = assertCanvasId(moduleId, 'module');
  const url = new URL(
    `${institutionOrigin}/api/v1/courses/${safeCourseId}/modules/${safeModuleId}/items`
  );
  url.searchParams.set('per_page', String(normalizePerPage(perPage)));
  return url.toString();
}

export function buildPagesUrl(
  institutionOrigin: string,
  courseId: string,
  perPage = 50
): string {
  const safeCourseId = assertCanvasId(courseId, 'course');
  const url = new URL(`${institutionOrigin}/api/v1/courses/${safeCourseId}/pages`);
  url.searchParams.set('per_page', String(normalizePerPage(perPage)));
  return url.toString();
}

export function buildPageDetailUrl(
  institutionOrigin: string,
  courseId: string,
  pageSlug: string
): string {
  const safeCourseId = assertCanvasId(courseId, 'course');
  const safeSlug = assertPageSlug(pageSlug);
  return `${institutionOrigin}/api/v1/courses/${safeCourseId}/pages/${safeSlug}`;
}

export function buildFilesUrl(
  institutionOrigin: string,
  courseId: string,
  perPage = 50
): string {
  const safeCourseId = assertCanvasId(courseId, 'course');
  const url = new URL(`${institutionOrigin}/api/v1/courses/${safeCourseId}/files`);
  url.searchParams.set('per_page', String(normalizePerPage(perPage)));
  return url.toString();
}

export function buildFoldersUrl(
  institutionOrigin: string,
  courseId: string,
  perPage = 100
): string {
  const safeCourseId = assertCanvasId(courseId, 'course');
  const url = new URL(`${institutionOrigin}/api/v1/courses/${safeCourseId}/folders`);
  url.searchParams.set('per_page', String(normalizePerPage(perPage)));
  return url.toString();
}

export function buildFileDetailUrl(
  institutionOrigin: string,
  courseId: string,
  fileId: string
): string {
  const safeCourseId = assertCanvasId(courseId, 'course');
  const safeFileId = assertCanvasId(fileId, 'file');
  return `${institutionOrigin}/api/v1/courses/${safeCourseId}/files/${safeFileId}`;
}

export function buildAnnouncementsUrl(
  institutionOrigin: string,
  courseIds: ReadonlyArray<string>,
  perPage = 50
): string {
  const url = new URL(`${institutionOrigin}/api/v1/announcements`);
  url.searchParams.set('per_page', String(normalizePerPage(perPage)));
  for (const rawId of courseIds) {
    const safeCourseId = assertCanvasId(rawId, 'course');
    url.searchParams.append('context_codes[]', `course_${safeCourseId}`);
  }
  return url.toString();
}

/**
 * Parses an RFC 8288 / Canvas HTTP Link header and returns the URL for rel="next" if present.
 */
export function parseCanvasNextLink(linkHeader: string | null | undefined): string | null {
  if (!linkHeader || typeof linkHeader !== 'string') return null;

  // Split header on commas that separate link entries (outside angle brackets)
  const entries: string[] = [];
  let current = '';
  let inBrackets = false;
  let inQuotes = false;

  for (let i = 0; i < linkHeader.length; i += 1) {
    const ch = linkHeader[i];
    if (ch === '<' && !inQuotes) inBrackets = true;
    else if (ch === '>' && !inQuotes) inBrackets = false;
    else if (ch === '"') inQuotes = !inQuotes;

    if (ch === ',' && !inBrackets && !inQuotes) {
      entries.push(current.trim());
      current = '';
    } else {
      current += ch;
    }
  }
  if (current.trim()) {
    entries.push(current.trim());
  }

  for (const entry of entries) {
    const urlMatch = entry.match(/^<([^>]+)>(.*)$/);
    if (!urlMatch) continue;
    const candidateUrl = urlMatch[1].trim();
    const paramsPart = urlMatch[2] ?? '';
    const relMatch = paramsPart.match(/;\s*rel\s*=\s*"?([^";]+)"?/i);
    if (!relMatch) continue;
    const relValues = relMatch[1]
      .toLowerCase()
      .split(/\s+/)
      .filter(Boolean);
    if (relValues.includes('next')) {
      return candidateUrl;
    }
  }

  return null;
}
