import crypto from 'node:crypto';
import type { SchoolFileAccessState } from '../../../db/schoolRepo.ts';
import type {
  ConnectionCheck,
  LmsAnnouncement,
  LmsAssignment,
  LmsCourse,
  LmsExternalLink,
  LmsFile,
  LmsModule,
  LmsModuleItem,
  LmsPage,
  LmsSyllabus,
} from '../../contracts/canonicalModels.ts';
import { sanitizeExternalHttpUrl } from '../../security/canvasUrlValidator.ts';
import {
  extractExternalLinksFromHtml,
  extractPlainTextExcerpt,
  sanitizeLmsHtml,
} from '../../security/htmlSanitizer.ts';
import type {
  RawCanvasAnnouncement,
  RawCanvasAssignment,
  RawCanvasCourse,
  RawCanvasFile,
  RawCanvasFolder,
  RawCanvasModule,
  RawCanvasModuleItem,
  RawCanvasPage,
  RawCanvasUserSelf,
} from './canvasSchemas.ts';

function normalizeTimestampToIso(raw: string | null | undefined): string | null {
  if (typeof raw !== 'string' || !raw.trim()) return null;
  const ms = Date.parse(raw.trim());
  if (Number.isNaN(ms)) return null;
  return new Date(ms).toISOString();
}

function sanitizeCanvasWebSourceUrl(
  rawUrl: string | null | undefined,
  institutionOrigin: string,
  fallbackPath: string
): string | null {
  const candidate = sanitizeExternalHttpUrl(rawUrl);
  if (candidate) {
    try {
      const parsed = new URL(candidate);
      if (parsed.origin === institutionOrigin) {
        // Never persist query tokens/verifiers in source URLs
        parsed.searchParams.delete('verifier');
        parsed.searchParams.delete('download_frd');
        parsed.searchParams.delete('access_token');
        return parsed.toString();
      }
    } catch {
      // fall back below
    }
  }
  return sanitizeExternalHttpUrl(`${institutionOrigin}${fallbackPath}`);
}

export function mapCanvasUserSelf(
  raw: RawCanvasUserSelf,
  institutionOrigin: string
): ConnectionCheck {
  const displayName =
    raw.name?.trim() || raw.short_name?.trim() || raw.sortable_name?.trim() || null;

  return {
    ok: true,
    institutionOrigin,
    providerUserId: raw.id,
    displayName,
  };
}

export function mapCanvasCourse(
  raw: RawCanvasCourse,
  institutionOrigin: string
): LmsCourse | null {
  const cleanName = raw.name?.trim();
  // Restricted past/future courses may be returned with only id + access_restricted_by_date=true
  if (!cleanName) {
    return null;
  }

  const firstSection = raw.sections?.find((s) => Boolean(s.name?.trim()));
  const syllabusHtmlSanitized = sanitizeLmsHtml(raw.syllabus_body, {
    baseOrigin: institutionOrigin,
  });

  return {
    canvasId: raw.id,
    name: cleanName,
    courseCode: raw.course_code?.trim() || null,
    termName: raw.term?.name?.trim() || null,
    sectionName: firstSection?.name?.trim() || null,
    workflowState: raw.workflow_state?.trim() || 'available',
    timeZone: raw.time_zone?.trim() || null,
    courseColor: raw.course_color?.trim() || null,
    courseImageUrl: sanitizeExternalHttpUrl(raw.image_download_url),
    syllabusHtmlSanitized,
    sourceUrl: sanitizeCanvasWebSourceUrl(
      undefined,
      institutionOrigin,
      `/courses/${encodeURIComponent(raw.id)}`
    ),
    providerData: {
      accessRestrictedByDate: Boolean(raw.access_restricted_by_date),
    },
  };
}

export function mapCanvasSyllabus(
  raw: RawCanvasCourse,
  institutionOrigin: string
): LmsSyllabus {
  return {
    courseCanvasId: raw.id,
    syllabusHtmlSanitized: sanitizeLmsHtml(raw.syllabus_body, {
      baseOrigin: institutionOrigin,
    }),
    sourceUrl: sanitizeCanvasWebSourceUrl(
      undefined,
      institutionOrigin,
      `/courses/${encodeURIComponent(raw.id)}/assignments/syllabus`
    ),
  };
}

/**
 * Derives assignment type strictly from Canvas submission metadata when reliable,
 * otherwise returns 'unspecified' rather than guessing from the assignment title.
 */
export function classifyCanvasAssignmentType(raw: RawCanvasAssignment): string {
  if (raw.is_quiz_assignment) {
    return 'quiz';
  }

  const types = (raw.submission_types ?? [])
    .map((t) => t.trim().toLowerCase())
    .filter(Boolean);

  if (types.length === 0) {
    return raw.discussion_topic ? 'discussion' : 'unspecified';
  }

  if (types.includes('online_quiz')) return 'quiz';
  if (types.includes('discussion_topic')) return 'discussion';
  if (types.includes('external_tool')) return 'external_tool';

  if (types.length === 1) {
    const single = types[0];
    if (single === 'online_upload') return 'file_upload';
    if (single === 'online_text_entry') return 'online_text';
    if (single === 'on_paper') return 'on_paper';
    if (single === 'none' || single === 'not_graded') return 'ungraded';
    return 'unspecified';
  }

  // Multiple Canvas submission options (e.g. online_upload + online_text_entry)
  if (types.every((t) => t === 'online_upload' || t === 'online_text_entry' || t === 'online_url')) {
    return 'online_submission';
  }

  return 'unspecified';
}

export function classifyCanvasSubmissionState(raw: RawCanvasAssignment): {
  submissionState: string;
  isCompleted: boolean;
} {
  const submission = raw.submission;
  if (!submission) {
    return { submissionState: 'unsubmitted', isCompleted: false };
  }

  if (submission.excused) {
    return { submissionState: 'excused', isCompleted: true };
  }

  const state = submission.workflow_state?.trim().toLowerCase() || 'unsubmitted';
  if (state === 'graded' || state === 'submitted' || state === 'pending_review') {
    return { submissionState: state, isCompleted: true };
  }

  if (submission.submitted_at) {
    return { submissionState: 'submitted', isCompleted: true };
  }

  if (submission.missing) {
    return { submissionState: 'missing', isCompleted: false };
  }

  return { submissionState: state, isCompleted: false };
}

export function mapCanvasAssignment(
  raw: RawCanvasAssignment,
  courseCanvasId: string,
  institutionOrigin: string
): LmsAssignment {
  const descriptionHtmlSanitized = sanitizeLmsHtml(raw.description, {
    baseOrigin: institutionOrigin,
  });
  const descriptionExcerpt = extractPlainTextExcerpt(descriptionHtmlSanitized, 240);
  const { submissionState, isCompleted } = classifyCanvasSubmissionState(raw);
  const dueAtRaw = raw.due_at?.trim() || null;

  return {
    canvasId: raw.id,
    courseCanvasId,
    title: raw.name.trim(),
    descriptionHtmlSanitized,
    descriptionExcerpt,
    dueAt: normalizeTimestampToIso(dueAtRaw),
    dueAtRaw,
    assignmentType: classifyCanvasAssignmentType(raw),
    submissionState,
    isCompleted,
    pointsPossible:
      typeof raw.points_possible === 'number' && Number.isFinite(raw.points_possible)
        ? raw.points_possible
        : null,
    sourceUrl: sanitizeCanvasWebSourceUrl(
      raw.html_url,
      institutionOrigin,
      `/courses/${encodeURIComponent(courseCanvasId)}/assignments/${encodeURIComponent(raw.id)}`
    ),
    providerData: {
      submissionTypes: raw.submission_types ?? [],
      published: raw.published ?? true,
      lockedForUser: Boolean(raw.locked_for_user),
      late: Boolean(raw.submission?.late),
      missing: Boolean(raw.submission?.missing),
    },
  };
}

export function mapCanvasModuleItem(
  raw: RawCanvasModuleItem,
  courseCanvasId: string,
  moduleCanvasId: string,
  institutionOrigin: string,
  fallbackPosition: number
): LmsModuleItem {
  const cleanExternalUrl =
    raw.type === 'ExternalUrl' ? sanitizeExternalHttpUrl(raw.external_url) : null;

  return {
    canvasId: raw.id,
    courseCanvasId,
    moduleCanvasId,
    position: typeof raw.position === 'number' ? raw.position : fallbackPosition,
    title: raw.title?.trim() || raw.type,
    itemType: raw.type,
    contentCanvasId: raw.content_id ?? null,
    pageUrlSlug: raw.page_url?.trim() || null,
    externalUrl: cleanExternalUrl,
    sourceUrl: sanitizeCanvasWebSourceUrl(
      raw.html_url,
      institutionOrigin,
      `/courses/${encodeURIComponent(courseCanvasId)}/modules/items/${encodeURIComponent(raw.id)}`
    ),
    providerData: {
      published: raw.published ?? true,
    },
  };
}

export function mapCanvasModule(
  raw: RawCanvasModule,
  rawItems: RawCanvasModuleItem[],
  courseCanvasId: string,
  institutionOrigin: string,
  fallbackPosition: number
): LmsModule {
  const items = rawItems.map((item, idx) =>
    mapCanvasModuleItem(item, courseCanvasId, raw.id, institutionOrigin, idx + 1)
  );

  return {
    canvasId: raw.id,
    courseCanvasId,
    position: typeof raw.position === 'number' ? raw.position : fallbackPosition,
    name: raw.name.trim(),
    workflowState: raw.workflow_state?.trim() || raw.state?.trim() || null,
    itemsCount: typeof raw.items_count === 'number' ? raw.items_count : items.length,
    sourceUrl: sanitizeCanvasWebSourceUrl(
      undefined,
      institutionOrigin,
      `/courses/${encodeURIComponent(courseCanvasId)}/modules#module_${encodeURIComponent(raw.id)}`
    ),
    providerData: {
      published: raw.published ?? true,
    },
    items,
  };
}

export function mapCanvasPage(
  raw: RawCanvasPage,
  courseCanvasId: string,
  institutionOrigin: string
): LmsPage {
  const urlSlug = raw.url.trim();
  const canvasId = raw.page_id ?? urlSlug;
  const bodyHtmlSanitized = sanitizeLmsHtml(raw.body, {
    baseOrigin: institutionOrigin,
  });

  return {
    canvasId,
    courseCanvasId,
    urlSlug,
    title: raw.title.trim(),
    bodyHtmlSanitized,
    updatedAtLms: normalizeTimestampToIso(raw.updated_at),
    sourceUrl: sanitizeCanvasWebSourceUrl(
      raw.html_url,
      institutionOrigin,
      `/courses/${encodeURIComponent(courseCanvasId)}/pages/${encodeURIComponent(urlSlug)}`
    ),
    providerData: {
      published: raw.published ?? true,
      lockedForUser: Boolean(raw.locked_for_user),
    },
  };
}

export function classifyCanvasFileAccessState(raw: RawCanvasFile): SchoolFileAccessState {
  if (raw.hidden_for_user || raw.hidden) return 'hidden';
  if (raw.locked_for_user || raw.locked) return 'locked';
  if (raw.lock_explanation?.trim() && !raw.url) return 'restricted';
  return 'available';
}

export function buildFolderPathLookup(
  folders: ReadonlyArray<RawCanvasFolder>
): Map<string, string> {
  const map = new Map<string, string>();
  for (const folder of folders) {
    const label = folder.full_name?.trim() || folder.name?.trim();
    if (label) {
      map.set(folder.id, label);
    }
  }
  return map;
}

export function mapCanvasFile(
  raw: RawCanvasFile,
  folderLookup: ReadonlyMap<string, string>,
  courseCanvasId: string,
  institutionOrigin: string
): LmsFile {
  const displayName = raw.display_name?.trim() || raw.filename?.trim() || `File ${raw.id}`;
  const contentType = raw['content-type']?.trim() || raw.content_type?.trim() || null;
  const folderPath = raw.folder_id ? folderLookup.get(raw.folder_id) ?? null : null;
  const accessState = classifyCanvasFileAccessState(raw);

  // Never store temporary signed download URLs (`raw.url` with verifier token) in sourceUrl or providerData.
  // Point `Open in Canvas` strictly to the Canvas course file preview page.
  const sourceUrl = sanitizeCanvasWebSourceUrl(
    undefined,
    institutionOrigin,
    `/courses/${encodeURIComponent(courseCanvasId)}/files?preview=${encodeURIComponent(raw.id)}`
  );

  return {
    canvasId: raw.id,
    courseCanvasId,
    displayName,
    contentType,
    sizeBytes: typeof raw.size === 'number' ? raw.size : null,
    folderPath,
    accessState,
    updatedAtLms: normalizeTimestampToIso(raw.updated_at),
    sourceUrl,
    providerData: {
      folderId: raw.folder_id ?? null,
    },
  };
}

function parseCourseIdFromContextCode(contextCode: string | null | undefined): string | null {
  if (!contextCode) return null;
  const match = contextCode.trim().match(/^course_([a-zA-Z0-9_-]+)$/);
  return match ? match[1] : null;
}

function parseCourseIdFromAnnouncementUrl(url: string | null | undefined): string | null {
  if (!url) return null;
  const match = url.match(/\/courses\/([a-zA-Z0-9_-]+)\/discussion_topics\//);
  return match ? match[1] : null;
}

export function mapCanvasAnnouncement(
  raw: RawCanvasAnnouncement,
  institutionOrigin: string,
  fallbackCourseCanvasId?: string
): LmsAnnouncement | null {
  const courseCanvasId =
    parseCourseIdFromContextCode(raw.context_code) ??
    parseCourseIdFromAnnouncementUrl(raw.html_url ?? raw.url) ??
    fallbackCourseCanvasId ??
    null;

  if (!courseCanvasId) {
    return null;
  }

  const bodyHtmlSanitized = sanitizeLmsHtml(raw.message, {
    baseOrigin: institutionOrigin,
  });

  return {
    canvasId: raw.id,
    courseCanvasId,
    title: raw.title.trim(),
    bodyHtmlSanitized,
    bodyExcerpt: extractPlainTextExcerpt(bodyHtmlSanitized, 240),
    postedAt: normalizeTimestampToIso(raw.posted_at ?? raw.created_at),
    sourceUrl: sanitizeCanvasWebSourceUrl(
      raw.html_url ?? raw.url,
      institutionOrigin,
      `/courses/${encodeURIComponent(courseCanvasId)}/discussion_topics/${encodeURIComponent(raw.id)}`
    ),
    providerData: {
      contextCode: raw.context_code ?? `course_${courseCanvasId}`,
    },
  };
}

function deterministicLinkCanvasId(
  courseCanvasId: string,
  originKind: string,
  destinationUrl: string
): string {
  const hash = crypto
    .createHash('sha256')
    .update(`${courseCanvasId}:${originKind}:${destinationUrl}`)
    .digest('hex')
    .slice(0, 16);
  return `${originKind}:${hash}`;
}

export function extractCourseExternalLinks(params: {
  courseCanvasId: string;
  institutionOrigin: string;
  modules?: ReadonlyArray<LmsModule>;
  syllabus?: LmsSyllabus | null;
  pages?: ReadonlyArray<LmsPage>;
  announcements?: ReadonlyArray<LmsAnnouncement>;
}): LmsExternalLink[] {
  const { courseCanvasId, institutionOrigin } = params;
  const byDestination = new Map<string, LmsExternalLink>();

  const addLink = (candidate: LmsExternalLink) => {
    if (!byDestination.has(candidate.destinationUrl)) {
      byDestination.set(candidate.destinationUrl, candidate);
    }
  };

  for (const mod of params.modules ?? []) {
    for (const item of mod.items) {
      if (item.itemType === 'ExternalUrl' && item.externalUrl) {
        addLink({
          canvasId: `module_item:${item.canvasId}`,
          courseCanvasId,
          title: item.title,
          destinationUrl: item.externalUrl,
          originKind: 'module_item',
          sourceUrl: item.sourceUrl ?? null,
          providerData: {
            moduleCanvasId: mod.canvasId,
            moduleName: mod.name,
          },
        });
      }
    }
  }

  if (params.syllabus?.syllabusHtmlSanitized) {
    const links = extractExternalLinksFromHtml(
      params.syllabus.syllabusHtmlSanitized,
      institutionOrigin
    );
    for (const link of links) {
      addLink({
        canvasId: deterministicLinkCanvasId(courseCanvasId, 'syllabus', link.destinationUrl),
        courseCanvasId,
        title: link.title,
        destinationUrl: link.destinationUrl,
        originKind: 'syllabus',
        sourceUrl: params.syllabus.sourceUrl,
        providerData: {},
      });
    }
  }

  for (const page of params.pages ?? []) {
    if (!page.bodyHtmlSanitized) continue;
    const links = extractExternalLinksFromHtml(page.bodyHtmlSanitized, institutionOrigin);
    for (const link of links) {
      addLink({
        canvasId: deterministicLinkCanvasId(courseCanvasId, 'page', link.destinationUrl),
        courseCanvasId,
        title: link.title,
        destinationUrl: link.destinationUrl,
        originKind: 'page',
        sourceUrl: page.sourceUrl ?? null,
        providerData: {
          pageSlug: page.urlSlug,
          pageTitle: page.title,
        },
      });
    }
  }

  for (const announcement of params.announcements ?? []) {
    if (!announcement.bodyHtmlSanitized) continue;
    const links = extractExternalLinksFromHtml(announcement.bodyHtmlSanitized, institutionOrigin);
    for (const link of links) {
      addLink({
        canvasId: deterministicLinkCanvasId(
          courseCanvasId,
          'announcement',
          link.destinationUrl
        ),
        courseCanvasId,
        title: link.title,
        destinationUrl: link.destinationUrl,
        originKind: 'announcement',
        sourceUrl: announcement.sourceUrl ?? null,
        providerData: {
          announcementCanvasId: announcement.canvasId,
          announcementTitle: announcement.title,
        },
      });
    }
  }

  return Array.from(byDestination.values());
}
