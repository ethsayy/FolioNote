import {
  type LmsConnectionCredentials,
  type LmsProvider,
  LmsProviderError,
} from '../../contracts/LmsProvider.ts';
import type {
  ConnectionCheck,
  LmsAnnouncement,
  LmsAssignment,
  LmsCourse,
  LmsDownloadedFile,
  LmsExternalLink,
  LmsFile,
  LmsModule,
  LmsPage,
  LmsSyllabus,
} from '../../contracts/canonicalModels.ts';
import { CanvasHttpClient, type CanvasHttpClientConfig } from './canvasHttpClient.ts';
import {
  buildFolderPathLookup,
  classifyCanvasFileAccessState,
  extractCourseExternalLinks,
  mapCanvasAnnouncement,
  mapCanvasAssignment,
  mapCanvasCourse,
  mapCanvasFile,
  mapCanvasModule,
  mapCanvasPage,
  mapCanvasSyllabus,
  mapCanvasUserSelf,
} from './canvasMappers.ts';
import {
  type RawCanvasFolder,
  type RawCanvasModuleItem,
  canvasAnnouncementsResponseSchema,
  canvasAssignmentsResponseSchema,
  canvasCourseSchema,
  canvasCoursesResponseSchema,
  canvasFileSchema,
  canvasFilesResponseSchema,
  canvasFoldersResponseSchema,
  canvasModuleItemsResponseSchema,
  canvasModulesResponseSchema,
  canvasPageSchema,
  canvasPagesResponseSchema,
  canvasUserSelfSchema,
} from './canvasSchemas.ts';
import {
  buildAnnouncementsUrl,
  buildAssignmentsUrl,
  buildCourseSyllabusUrl,
  buildCoursesUrl,
  buildFileDetailUrl,
  buildFilesUrl,
  buildFoldersUrl,
  buildModuleItemsUrl,
  buildModulesUrl,
  buildPageDetailUrl,
  buildPagesUrl,
  buildSelfUserUrl,
} from './canvasUrls.ts';

const DEFAULT_PER_PAGE = 100;
const MAX_PAGE_DETAIL_FETCHES = 20;
const MAX_MODULE_ITEM_FALLBACK_FETCHES = 20;
const PAGE_DETAIL_CONCURRENCY = 5;
const MODULE_ITEM_CONCURRENCY = 4;
const ANNOUNCEMENT_COURSE_CHUNK_SIZE = 15;
const MAX_DOWNLOAD_CHECK_BYTES = 15 * 1024 * 1024;

async function runWithBoundedConcurrency<T>(
  items: ReadonlyArray<T>,
  limit: number,
  worker: (item: T, index: number) => Promise<void>
): Promise<void> {
  if (items.length === 0) return;
  let cursor = 0;
  const count = Math.min(limit, items.length);
  await Promise.all(
    Array.from({ length: count }, async () => {
      while (cursor < items.length) {
        const idx = cursor;
        cursor += 1;
        await worker(items[idx], idx);
      }
    })
  );
}

export interface CanvasProviderOptions extends CanvasHttpClientConfig {
  perPage?: number;
}

export class CanvasProvider implements LmsProvider {
  readonly providerId = 'canvas' as const;
  private readonly httpClient: CanvasHttpClient;
  private readonly perPage: number;
  private readonly maxDownloadBytes: number;

  constructor(options: CanvasProviderOptions = {}) {
    this.httpClient = new CanvasHttpClient(options);
    this.perPage = options.perPage ?? DEFAULT_PER_PAGE;
    this.maxDownloadBytes = options.maxFileBytes ?? MAX_DOWNLOAD_CHECK_BYTES;
  }

  async verifyConnection(credentials: LmsConnectionCredentials): Promise<ConnectionCheck> {
    const origin = await this.httpClient.assertValidOrigin(credentials);
    const url = buildSelfUserUrl(origin);
    const { data } = await this.httpClient.getJson(credentials, url, canvasUserSelfSchema);
    return mapCanvasUserSelf(data, origin);
  }

  private mapAndDedupeCourses(rawCourses: Parameters<typeof mapCanvasCourse>[0][], origin: string): LmsCourse[] {
    const mapped: LmsCourse[] = [];
    const seen = new Set<string>();
    for (const raw of rawCourses) {
      const course = mapCanvasCourse(raw, origin);
      if (!course || seen.has(course.canvasId)) continue;
      seen.add(course.canvasId);
      mapped.push(course);
    }
    return mapped;
  }

  async listCourses(credentials: LmsConnectionCredentials): Promise<LmsCourse[]> {
    const origin = await this.httpClient.assertValidOrigin(credentials);
    const activeUrl = buildCoursesUrl(origin, this.perPage, { enrollmentState: 'active' });
    let rawCourses = await this.httpClient.getPaginated(
      credentials,
      activeUrl,
      canvasCoursesResponseSchema
    );

    let mapped = this.mapAndDedupeCourses(rawCourses, origin);
    if (mapped.length === 0) {
      const allUrl = buildCoursesUrl(origin, this.perPage);
      rawCourses = await this.httpClient.getPaginated(
        credentials,
        allUrl,
        canvasCoursesResponseSchema
      );
      mapped = this.mapAndDedupeCourses(rawCourses, origin);
    }

    return mapped;
  }

  async listAssignments(
    credentials: LmsConnectionCredentials,
    courseId: string
  ): Promise<LmsAssignment[]> {
    const origin = await this.httpClient.assertValidOrigin(credentials);
    const url = buildAssignmentsUrl(origin, courseId, this.perPage);
    const rawAssignments = await this.httpClient.getPaginated(
      credentials,
      url,
      canvasAssignmentsResponseSchema
    );

    const seen = new Set<string>();
    const mapped: LmsAssignment[] = [];
    for (const raw of rawAssignments) {
      if (seen.has(raw.id)) continue;
      seen.add(raw.id);
      mapped.push(mapCanvasAssignment(raw, courseId, origin));
    }
    return mapped;
  }

  async listModules(
    credentials: LmsConnectionCredentials,
    courseId: string
  ): Promise<LmsModule[]> {
    const origin = await this.httpClient.assertValidOrigin(credentials);
    const url = buildModulesUrl(origin, courseId, this.perPage);
    const rawModules = await this.httpClient.getPaginated(
      credentials,
      url,
      canvasModulesResponseSchema
    );

    const seenModules = new Set<string>();
    const deduped: typeof rawModules = [];
    for (const rawModule of rawModules) {
      if (seenModules.has(rawModule.id)) continue;
      seenModules.add(rawModule.id);
      deduped.push(rawModule);
    }

    const itemsByIndex: RawCanvasModuleItem[][] = deduped.map((m) => m.items ?? []);
    const fallbackIndices: number[] = [];
    for (let idx = 0; idx < deduped.length; idx += 1) {
      const rawModule = deduped[idx];
      const inlineItems = itemsByIndex[idx];
      const expectedCount = rawModule.items_count ?? 0;
      const needsExplicitItemsFetch =
        fallbackIndices.length < MAX_MODULE_ITEM_FALLBACK_FETCHES &&
        expectedCount > inlineItems.length &&
        (rawModule.items === undefined || rawModule.items === null || inlineItems.length === 0);
      if (needsExplicitItemsFetch) {
        fallbackIndices.push(idx);
      }
    }

    await runWithBoundedConcurrency(fallbackIndices, MODULE_ITEM_CONCURRENCY, async (idx) => {
      const rawModule = deduped[idx];
      try {
        const itemsUrl = buildModuleItemsUrl(origin, courseId, rawModule.id, this.perPage);
        itemsByIndex[idx] = await this.httpClient.getPaginated(
          credentials,
          itemsUrl,
          canvasModuleItemsResponseSchema
        );
      } catch (err) {
        // If module items endpoint is unavailable or hidden, keep module metadata cleanly
        if (
          !(err instanceof LmsProviderError) ||
          (err.kind !== 'forbidden' && err.kind !== 'not_found')
        ) {
          throw err;
        }
      }
    });

    return deduped.map((rawModule, idx) =>
      mapCanvasModule(rawModule, itemsByIndex[idx], courseId, origin, idx + 1)
    );
  }

  async listPages(
    credentials: LmsConnectionCredentials,
    courseId: string
  ): Promise<LmsPage[]> {
    const origin = await this.httpClient.assertValidOrigin(credentials);
    const url = buildPagesUrl(origin, courseId, this.perPage);
    const rawPages = await this.httpClient.getPaginated(
      credentials,
      url,
      canvasPagesResponseSchema
    );

    const seenSlugs = new Set<string>();
    const deduped: typeof rawPages = [];
    for (const rawPage of rawPages) {
      const slug = rawPage.url.trim();
      if (!slug || seenSlugs.has(slug)) continue;
      seenSlugs.add(slug);
      deduped.push(rawPage);
    }

    const detailIndices: number[] = [];
    for (let idx = 0; idx < deduped.length; idx += 1) {
      const page = deduped[idx];
      if (
        page.body === undefined &&
        !page.locked_for_user &&
        detailIndices.length < MAX_PAGE_DETAIL_FETCHES
      ) {
        detailIndices.push(idx);
      }
    }

    await runWithBoundedConcurrency(detailIndices, PAGE_DETAIL_CONCURRENCY, async (idx) => {
      const slug = deduped[idx].url.trim();
      try {
        const detailUrl = buildPageDetailUrl(origin, courseId, slug);
        const { data } = await this.httpClient.getJson(
          credentials,
          detailUrl,
          canvasPageSchema
        );
        deduped[idx] = data;
      } catch (err) {
        // Individual locked/removed pages should not fail the rest of the course's pages
        if (
          !(err instanceof LmsProviderError) ||
          (err.kind !== 'forbidden' && err.kind !== 'not_found')
        ) {
          throw err;
        }
      }
    });

    return deduped.map((fullPage) => mapCanvasPage(fullPage, courseId, origin));
  }

  async listFiles(
    credentials: LmsConnectionCredentials,
    courseId: string
  ): Promise<LmsFile[]> {
    const origin = await this.httpClient.assertValidOrigin(credentials);

    const foldersPromise = (async (): Promise<RawCanvasFolder[]> => {
      try {
        const foldersUrl = buildFoldersUrl(origin, courseId, 100);
        return await this.httpClient.getPaginated(
          credentials,
          foldersUrl,
          canvasFoldersResponseSchema
        );
      } catch (err) {
        // Folder listing may be disabled by institution permissions; files still work without folder names
        if (
          !(err instanceof LmsProviderError) ||
          (err.kind !== 'forbidden' && err.kind !== 'not_found')
        ) {
          throw err;
        }
        return [];
      }
    })();

    const filesUrl = buildFilesUrl(origin, courseId, this.perPage);
    const filesPromise = this.httpClient.getPaginated(
      credentials,
      filesUrl,
      canvasFilesResponseSchema
    );

    const [folders, rawFiles] = await Promise.all([foldersPromise, filesPromise]);

    const folderLookup = buildFolderPathLookup(folders);
    const seen = new Set<string>();
    const mapped: LmsFile[] = [];
    for (const rawFile of rawFiles) {
      if (seen.has(rawFile.id)) continue;
      seen.add(rawFile.id);
      mapped.push(mapCanvasFile(rawFile, folderLookup, courseId, origin));
    }
    return mapped;
  }

  async getSyllabus(
    credentials: LmsConnectionCredentials,
    courseId: string
  ): Promise<LmsSyllabus | null> {
    const origin = await this.httpClient.assertValidOrigin(credentials);
    const url = buildCourseSyllabusUrl(origin, courseId);
    try {
      const { data } = await this.httpClient.getJson(credentials, url, canvasCourseSchema);
      return mapCanvasSyllabus(data, origin);
    } catch (err) {
      if (err instanceof LmsProviderError && err.kind === 'not_found') {
        return null;
      }
      throw err;
    }
  }

  async listAnnouncements(
    credentials: LmsConnectionCredentials,
    courseIds: string[]
  ): Promise<LmsAnnouncement[]> {
    const uniqueCourseIds = Array.from(
      new Set(courseIds.map((id) => id.trim()).filter(Boolean))
    );
    if (uniqueCourseIds.length === 0) {
      return [];
    }

    const origin = await this.httpClient.assertValidOrigin(credentials);
    const seenIds = new Set<string>();
    const mapped: LmsAnnouncement[] = [];

    for (let i = 0; i < uniqueCourseIds.length; i += ANNOUNCEMENT_COURSE_CHUNK_SIZE) {
      const chunk = uniqueCourseIds.slice(i, i + ANNOUNCEMENT_COURSE_CHUNK_SIZE);
      const url = buildAnnouncementsUrl(origin, chunk, this.perPage);
      const rawAnnouncements = await this.httpClient.getPaginated(
        credentials,
        url,
        canvasAnnouncementsResponseSchema
      );

      for (const raw of rawAnnouncements) {
        const item = mapCanvasAnnouncement(
          raw,
          origin,
          chunk.length === 1 ? chunk[0] : undefined
        );
        if (!item) continue;
        const dedupeKey = `${item.courseCanvasId}:${item.canvasId}`;
        if (seenIds.has(dedupeKey)) continue;
        seenIds.add(dedupeKey);
        mapped.push(item);
      }
    }

    return mapped;
  }

  async listExternalLinks(
    credentials: LmsConnectionCredentials,
    courseId: string,
    prefetched?: {
      modules?: LmsModule[];
      syllabus?: LmsSyllabus | null;
      pages?: LmsPage[];
      announcements?: LmsAnnouncement[];
    }
  ): Promise<LmsExternalLink[]> {
    const origin = await this.httpClient.assertValidOrigin(credentials);
    const modules = prefetched?.modules ?? (await this.listModules(credentials, courseId));

    return extractCourseExternalLinks({
      courseCanvasId: courseId,
      institutionOrigin: origin,
      modules,
      syllabus: prefetched?.syllabus,
      pages: prefetched?.pages,
      announcements: prefetched?.announcements,
    });
  }

  async fetchFileBytes(
    credentials: LmsConnectionCredentials,
    courseId: string,
    fileId: string
  ): Promise<LmsDownloadedFile> {
    const origin = await this.httpClient.assertValidOrigin(credentials);
    const metadataUrl = buildFileDetailUrl(origin, courseId, fileId);
    const { data: meta } = await this.httpClient.getJson(
      credentials,
      metadataUrl,
      canvasFileSchema
    );

    const accessState = classifyCanvasFileAccessState(meta);
    if (accessState !== 'available') {
      throw new LmsProviderError(
        'file_unavailable',
        'This file is locked or hidden by your course settings.',
        { statusCode: 403, secretsToRedact: [credentials.accessToken] }
      );
    }

    if (typeof meta.size === 'number' && meta.size > this.maxDownloadBytes) {
      throw new LmsProviderError(
        'file_too_large',
        'This file exceeds the maximum supported download size.',
        { secretsToRedact: [credentials.accessToken] }
      );
    }

    const downloadUrl = meta.url?.trim();
    if (!downloadUrl) {
      throw new LmsProviderError(
        'file_unavailable',
        'Canvas did not provide a download location for this file.',
        { secretsToRedact: [credentials.accessToken] }
      );
    }

    const downloaded = await this.httpClient.downloadFile(credentials, downloadUrl);
    const filename =
      meta.display_name?.trim() || meta.filename?.trim() || `canvas-file-${meta.id}`;
    const contentType =
      meta['content-type']?.trim() || meta.content_type?.trim() || downloaded.contentType;

    return {
      canvasId: meta.id,
      courseCanvasId: courseId,
      filename,
      contentType,
      sizeBytes: downloaded.data.byteLength,
      data: downloaded.data,
    };
  }
}
