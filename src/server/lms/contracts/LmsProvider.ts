import type { LmsProviderId } from '../../db/schoolRepo.ts';
import { redactSensitiveText } from '../security/tokenEncryption.ts';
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
} from './canonicalModels.ts';

export type { LmsProviderId };

export interface LmsConnectionCredentials {
  connectionId: string;
  institutionOrigin: string;
  /**
   * Decrypted provider token. Server-only — never log, persist plaintext, or send to the browser.
   */
  accessToken: string;
}

export type LmsProviderErrorKind =
  | 'unauthorized'
  | 'forbidden'
  | 'not_found'
  | 'rate_limited'
  | 'upstream_error'
  | 'network_error'
  | 'timeout'
  | 'invalid_response'
  | 'ssrf_blocked'
  | 'file_too_large'
  | 'file_unavailable';

export class LmsProviderError extends Error {
  readonly kind: LmsProviderErrorKind;
  readonly statusCode: number | null;
  readonly retryAfterSeconds: number | null;

  constructor(
    kind: LmsProviderErrorKind,
    message: string,
    options: {
      statusCode?: number | null;
      retryAfterSeconds?: number | null;
      secretsToRedact?: ReadonlyArray<string | undefined | null>;
    } = {}
  ) {
    super(redactSensitiveText(message, options.secretsToRedact));
    this.name = 'LmsProviderError';
    this.kind = kind;
    this.statusCode = options.statusCode ?? null;
    this.retryAfterSeconds = options.retryAfterSeconds ?? null;
  }
}

export interface LmsProvider {
  readonly providerId: LmsProviderId;

  verifyConnection(credentials: LmsConnectionCredentials): Promise<ConnectionCheck>;
  listCourses(credentials: LmsConnectionCredentials): Promise<LmsCourse[]>;
  listAssignments(
    credentials: LmsConnectionCredentials,
    courseId: string
  ): Promise<LmsAssignment[]>;
  listModules(credentials: LmsConnectionCredentials, courseId: string): Promise<LmsModule[]>;
  listPages(credentials: LmsConnectionCredentials, courseId: string): Promise<LmsPage[]>;
  listFiles(credentials: LmsConnectionCredentials, courseId: string): Promise<LmsFile[]>;
  getSyllabus(credentials: LmsConnectionCredentials, courseId: string): Promise<LmsSyllabus | null>;
  listAnnouncements(
    credentials: LmsConnectionCredentials,
    courseIds: string[]
  ): Promise<LmsAnnouncement[]>;
  listExternalLinks(
    credentials: LmsConnectionCredentials,
    courseId: string,
    prefetched?: {
      modules?: LmsModule[];
      syllabus?: LmsSyllabus | null;
      pages?: LmsPage[];
      announcements?: LmsAnnouncement[];
    }
  ): Promise<LmsExternalLink[]>;
  fetchFileBytes(
    credentials: LmsConnectionCredentials,
    courseId: string,
    fileId: string
  ): Promise<LmsDownloadedFile>;
}
