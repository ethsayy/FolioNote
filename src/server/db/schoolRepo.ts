export type LmsProviderId = 'canvas';
export type LmsCredentialMode = 'manual_dev' | 'oauth';
export type LmsConnectionStatus = 'connected' | 'needs_attention' | 'disconnected';
export type LmsSyncStatus = 'idle' | 'running' | 'succeeded' | 'partial' | 'failed';
export type LmsSyncRunStatus = 'running' | 'succeeded' | 'partial' | 'failed';
export type SchoolResourceCategory =
  | 'courses'
  | 'assignments'
  | 'modules'
  | 'pages'
  | 'files'
  | 'syllabus'
  | 'announcements'
  | 'externalLinks';

export type SchoolFileAccessState = 'available' | 'locked' | 'hidden' | 'restricted';
export type EstimateConfidence = 'low' | 'medium' | 'high';

export interface ResourceSyncOutcome {
  status: 'succeeded' | 'partial' | 'permission_denied' | 'unavailable' | 'failed';
  count: number;
  message?: string;
}

export type SyncResourceResults = Partial<Record<SchoolResourceCategory, ResourceSyncOutcome>>;

export interface PublicLmsConnection {
  id: string;
  userId: string;
  provider: LmsProviderId;
  institutionOrigin: string;
  credentialMode: LmsCredentialMode;
  connectionStatus: LmsConnectionStatus;
  canvasUserDisplayName: string | null;
  aiEstimatesEnabled: boolean;
  aiDisclosureAcknowledgedAt: string | null;
  lastSyncStartedAt: string | null;
  lastSyncCompletedAt: string | null;
  lastSyncStatus: LmsSyncStatus;
  lastSyncErrorCode: string | null;
  createdAt: string;
  updatedAt: string;
}

export interface StoredLmsConnectionWithSecret extends PublicLmsConnection {
  tokenCiphertext: string;
  tokenIv: string;
  tokenAuthTag: string;
  encryptionKeyVersion: string;
}

export interface LmsSyncRunRecord {
  id: string;
  connectionId: string;
  userId: string;
  status: LmsSyncRunStatus;
  startedAt: string;
  completedAt: string | null;
  resourceResults: SyncResourceResults;
  safeErrorSummary: string | null;
  createdAt: string;
}

export interface SchoolCourseRecord {
  id: string;
  connectionId: string;
  userId: string;
  canvasId: string;
  name: string;
  courseCode: string | null;
  termName: string | null;
  sectionName: string | null;
  workflowState: string;
  timeZone: string | null;
  courseColor: string | null;
  courseImageUrl: string | null;
  syllabusHtmlSanitized: string | null;
  sourceUrl: string | null;
  providerData: Record<string, unknown>;
  isRemovedUpstream: boolean;
  lastSyncedAt: string;
  createdAt: string;
  updatedAt: string;
}

export interface SchoolAssignmentRecord {
  id: string;
  connectionId: string;
  courseId: string;
  userId: string;
  canvasId: string;
  courseCanvasId: string;
  title: string;
  descriptionHtmlSanitized: string | null;
  descriptionExcerpt: string | null;
  dueAt: string | null;
  dueAtRaw: string | null;
  assignmentType: string;
  submissionState: string;
  isCompleted: boolean;
  pointsPossible: number | null;
  sourceUrl: string | null;
  providerData: Record<string, unknown>;
  isRemovedUpstream: boolean;
  lastSyncedAt: string;
  createdAt: string;
  updatedAt: string;
}

export interface SchoolModuleRecord {
  id: string;
  connectionId: string;
  courseId: string;
  userId: string;
  canvasId: string;
  courseCanvasId: string;
  position: number;
  name: string;
  workflowState: string | null;
  itemsCount: number;
  sourceUrl: string | null;
  providerData: Record<string, unknown>;
  isRemovedUpstream: boolean;
  lastSyncedAt: string;
  createdAt: string;
  updatedAt: string;
}

export interface SchoolModuleItemRecord {
  id: string;
  connectionId: string;
  courseId: string;
  moduleId: string;
  userId: string;
  canvasId: string;
  courseCanvasId: string;
  moduleCanvasId: string;
  position: number;
  title: string;
  itemType: string;
  contentCanvasId: string | null;
  pageUrlSlug: string | null;
  externalUrl: string | null;
  sourceUrl: string | null;
  providerData: Record<string, unknown>;
  isRemovedUpstream: boolean;
  lastSyncedAt: string;
  createdAt: string;
  updatedAt: string;
}

export interface SchoolPageRecord {
  id: string;
  connectionId: string;
  courseId: string;
  userId: string;
  canvasId: string;
  courseCanvasId: string;
  urlSlug: string;
  title: string;
  bodyHtmlSanitized: string | null;
  updatedAtLms: string | null;
  sourceUrl: string | null;
  providerData: Record<string, unknown>;
  isRemovedUpstream: boolean;
  lastSyncedAt: string;
  createdAt: string;
  updatedAt: string;
}

export interface SchoolFileRecord {
  id: string;
  connectionId: string;
  courseId: string;
  userId: string;
  canvasId: string;
  courseCanvasId: string;
  displayName: string;
  contentType: string | null;
  sizeBytes: number | null;
  folderPath: string | null;
  accessState: SchoolFileAccessState;
  updatedAtLms: string | null;
  sourceUrl: string | null;
  providerData: Record<string, unknown>;
  isRemovedUpstream: boolean;
  lastSyncedAt: string;
  createdAt: string;
  updatedAt: string;
}

export interface SchoolAnnouncementRecord {
  id: string;
  connectionId: string;
  courseId: string;
  userId: string;
  canvasId: string;
  courseCanvasId: string;
  title: string;
  bodyHtmlSanitized: string | null;
  bodyExcerpt: string | null;
  postedAt: string | null;
  sourceUrl: string | null;
  providerData: Record<string, unknown>;
  isRemovedUpstream: boolean;
  lastSyncedAt: string;
  createdAt: string;
  updatedAt: string;
}

export interface SchoolExternalLinkRecord {
  id: string;
  connectionId: string;
  courseId: string;
  userId: string;
  canvasId: string;
  courseCanvasId: string;
  title: string;
  destinationUrl: string;
  originKind: string;
  sourceUrl: string | null;
  providerData: Record<string, unknown>;
  isRemovedUpstream: boolean;
  lastSyncedAt: string;
  createdAt: string;
  updatedAt: string;
}

export interface SchoolAssignmentEstimateRecord {
  id: string;
  assignmentId: string;
  userId: string;
  aiDifficulty: number | null;
  aiMinMinutes: number | null;
  aiMaxMinutes: number | null;
  aiAssignmentType: string | null;
  aiConfidence: EstimateConfidence | null;
  aiReason: string | null;
  aiModel: string | null;
  aiEstimationVersion: string | null;
  aiEstimatedAt: string | null;
  studentDifficulty: number | null;
  studentMinMinutes: number | null;
  studentMaxMinutes: number | null;
  studentOverriddenAt: string | null;
  createdAt: string;
  updatedAt: string;
}

export interface SchoolAssignmentWithDetails extends SchoolAssignmentRecord {
  courseName: string;
  courseCode: string | null;
  courseTimeZone: string | null;
  estimate: SchoolAssignmentEstimateRecord | null;
}

export interface SchoolRecentlyVisitedCourse {
  course: SchoolCourseRecord;
  lastVisitedAt: string;
}

export interface SchoolCourseNoteGroupLink {
  id: string;
  userId: string;
  courseId: string;
  courseName: string;
  courseCode: string | null;
  groupId: string;
  groupName: string;
  createdAt: string;
}

export interface SchoolCourseMaterialsBundle {
  course: SchoolCourseRecord;
  modules: Array<SchoolModuleRecord & { items: SchoolModuleItemRecord[] }>;
  pages: SchoolPageRecord[];
  files: SchoolFileRecord[];
  announcements: SchoolAnnouncementRecord[];
  externalLinks: SchoolExternalLinkRecord[];
  assignments: SchoolAssignmentWithDetails[];
  linkedGroups: SchoolCourseNoteGroupLink[];
}

export interface UpsertCourseInput {
  canvasId: string;
  name: string;
  courseCode?: string | null;
  termName?: string | null;
  sectionName?: string | null;
  workflowState?: string;
  timeZone?: string | null;
  courseColor?: string | null;
  courseImageUrl?: string | null;
  syllabusHtmlSanitized?: string | null;
  sourceUrl?: string | null;
  providerData?: Record<string, unknown>;
}

export interface UpsertAssignmentInput {
  canvasId: string;
  courseCanvasId: string;
  title: string;
  descriptionHtmlSanitized?: string | null;
  descriptionExcerpt?: string | null;
  dueAt?: string | null;
  dueAtRaw?: string | null;
  assignmentType?: string;
  submissionState?: string;
  isCompleted?: boolean;
  pointsPossible?: number | null;
  sourceUrl?: string | null;
  providerData?: Record<string, unknown>;
}

export interface UpsertModuleInput {
  canvasId: string;
  courseCanvasId: string;
  position: number;
  name: string;
  workflowState?: string | null;
  itemsCount?: number;
  sourceUrl?: string | null;
  providerData?: Record<string, unknown>;
}

export interface UpsertModuleItemInput {
  canvasId: string;
  courseCanvasId: string;
  moduleCanvasId: string;
  position: number;
  title: string;
  itemType: string;
  contentCanvasId?: string | null;
  pageUrlSlug?: string | null;
  externalUrl?: string | null;
  sourceUrl?: string | null;
  providerData?: Record<string, unknown>;
}

export interface UpsertPageInput {
  canvasId: string;
  courseCanvasId: string;
  urlSlug: string;
  title: string;
  bodyHtmlSanitized?: string | null;
  updatedAtLms?: string | null;
  sourceUrl?: string | null;
  providerData?: Record<string, unknown>;
}

export interface UpsertFileInput {
  canvasId: string;
  courseCanvasId: string;
  displayName: string;
  contentType?: string | null;
  sizeBytes?: number | null;
  folderPath?: string | null;
  accessState?: SchoolFileAccessState;
  updatedAtLms?: string | null;
  sourceUrl?: string | null;
  providerData?: Record<string, unknown>;
}

export interface UpsertAnnouncementInput {
  canvasId: string;
  courseCanvasId: string;
  title: string;
  bodyHtmlSanitized?: string | null;
  bodyExcerpt?: string | null;
  postedAt?: string | null;
  sourceUrl?: string | null;
  providerData?: Record<string, unknown>;
}

export interface UpsertExternalLinkInput {
  canvasId: string;
  courseCanvasId: string;
  title: string;
  destinationUrl: string;
  originKind: string;
  sourceUrl?: string | null;
  providerData?: Record<string, unknown>;
}

export class SchoolNotFoundError extends Error {
  readonly statusCode = 404;

  constructor(message: string) {
    super(message);
    this.name = 'SchoolNotFoundError';
  }
}

export interface SchoolRepository {
  // Connections & sync lifecycle
  getConnectionForUser(
    userId: string,
    provider?: LmsProviderId
  ): Promise<PublicLmsConnection | null>;

  getConnectionWithSecretForUser(
    userId: string,
    provider?: LmsProviderId
  ): Promise<StoredLmsConnectionWithSecret | null>;

  upsertConnection(input: {
    userId: string;
    provider?: LmsProviderId;
    institutionOrigin: string;
    credentialMode: LmsCredentialMode;
    tokenCiphertext: string;
    tokenIv: string;
    tokenAuthTag: string;
    encryptionKeyVersion: string;
    connectionStatus?: LmsConnectionStatus;
    canvasUserDisplayName?: string | null;
  }): Promise<PublicLmsConnection>;

  updateConnectionSyncState(input: {
    connectionId: string;
    userId: string;
    connectionStatus?: LmsConnectionStatus;
    lastSyncStartedAt?: string | null;
    lastSyncCompletedAt?: string | null;
    lastSyncStatus?: LmsSyncStatus;
    lastSyncErrorCode?: string | null;
  }): Promise<PublicLmsConnection | null>;

  updateAiPreferences(input: {
    userId: string;
    provider?: LmsProviderId;
    aiEstimatesEnabled?: boolean;
    aiDisclosureAcknowledgedAt?: string | null;
  }): Promise<PublicLmsConnection | null>;

  disconnectConnection(input: {
    userId: string;
    provider?: LmsProviderId;
    purgeCache?: boolean;
  }): Promise<{ disconnected: boolean; purgedCache: boolean }>;

  createSyncRun(input: {
    connectionId: string;
    userId: string;
  }): Promise<LmsSyncRunRecord>;

  completeSyncRun(input: {
    runId: string;
    userId: string;
    status: Exclude<LmsSyncRunStatus, 'running'>;
    resourceResults: SyncResourceResults;
    safeErrorSummary?: string | null;
    completedAt?: string;
  }): Promise<LmsSyncRunRecord | null>;

  getLatestSyncRunForUser(userId: string, connectionId?: string): Promise<LmsSyncRunRecord | null>;

  // Idempotent LMS resource synchronization
  upsertCourses(input: {
    connectionId: string;
    userId: string;
    courses: UpsertCourseInput[];
    markMissingRemoved?: boolean;
    syncedAt?: string;
  }): Promise<SchoolCourseRecord[]>;

  upsertAssignments(input: {
    connectionId: string;
    userId: string;
    courseId: string;
    assignments: UpsertAssignmentInput[];
    markMissingRemoved?: boolean;
    syncedAt?: string;
  }): Promise<SchoolAssignmentRecord[]>;

  upsertModulesAndItems(input: {
    connectionId: string;
    userId: string;
    courseId: string;
    modules: UpsertModuleInput[];
    items: UpsertModuleItemInput[];
    markMissingRemoved?: boolean;
    syncedAt?: string;
  }): Promise<{ modules: SchoolModuleRecord[]; items: SchoolModuleItemRecord[] }>;

  upsertPages(input: {
    connectionId: string;
    userId: string;
    courseId: string;
    pages: UpsertPageInput[];
    markMissingRemoved?: boolean;
    syncedAt?: string;
  }): Promise<SchoolPageRecord[]>;

  upsertFiles(input: {
    connectionId: string;
    userId: string;
    courseId: string;
    files: UpsertFileInput[];
    markMissingRemoved?: boolean;
    syncedAt?: string;
  }): Promise<SchoolFileRecord[]>;

  upsertAnnouncements(input: {
    connectionId: string;
    userId: string;
    courseId: string;
    announcements: UpsertAnnouncementInput[];
    markMissingRemoved?: boolean;
    syncedAt?: string;
  }): Promise<SchoolAnnouncementRecord[]>;

  upsertExternalLinks(input: {
    connectionId: string;
    userId: string;
    courseId: string;
    links: UpsertExternalLinkInput[];
    markMissingRemoved?: boolean;
    syncedAt?: string;
  }): Promise<SchoolExternalLinkRecord[]>;

  // User-scoped queries
  listCoursesForUser(userId: string): Promise<SchoolCourseRecord[]>;
  getCourseByIdForUser(courseId: string, userId: string): Promise<SchoolCourseRecord | null>;
  getCourseMaterialsForUser(
    courseId: string,
    userId: string
  ): Promise<SchoolCourseMaterialsBundle | null>;
  getFileByIdForUser(fileId: string, userId: string): Promise<SchoolFileRecord | null>;

  listAssignmentsForUser(
    userId: string,
    filters?: { courseId?: string; includeRemoved?: boolean }
  ): Promise<SchoolAssignmentWithDetails[]>;

  getAssignmentByIdForUser(
    assignmentId: string,
    userId: string
  ): Promise<SchoolAssignmentWithDetails | null>;

  // Recently visited courses
  recordCourseVisit(input: {
    userId: string;
    courseId: string;
    visitedAt?: string;
  }): Promise<void>;

  listRecentlyVisitedCourses(
    userId: string,
    limit?: number
  ): Promise<SchoolRecentlyVisitedCourse[]>;

  // Assignment estimates (AI vs Student Override kept distinct)
  upsertAiAssignmentEstimate(input: {
    assignmentId: string;
    userId: string;
    difficulty: number;
    minMinutes: number;
    maxMinutes: number;
    assignmentType: string;
    confidence: EstimateConfidence;
    reason: string;
    model: string;
    estimationVersion: string;
    estimatedAt?: string;
  }): Promise<SchoolAssignmentEstimateRecord>;

  upsertStudentEstimateOverride(input: {
    assignmentId: string;
    userId: string;
    difficulty: number;
    minMinutes: number;
    maxMinutes: number;
    overriddenAt?: string;
  }): Promise<SchoolAssignmentEstimateRecord>;

  clearStudentEstimateOverride(input: {
    assignmentId: string;
    userId: string;
  }): Promise<SchoolAssignmentEstimateRecord | null>;

  // Many-to-many Notes group <-> Course linking
  listLinkedGroupsForCourse(
    courseId: string,
    userId: string
  ): Promise<SchoolCourseNoteGroupLink[]>;

  listAllCourseGroupLinksForUser(userId: string): Promise<SchoolCourseNoteGroupLink[]>;

  linkCourseToGroup(input: {
    userId: string;
    courseId: string;
    groupId: string;
  }): Promise<SchoolCourseNoteGroupLink>;

  unlinkCourseFromGroup(input: {
    userId: string;
    courseId: string;
    groupId: string;
  }): Promise<boolean>;

  // Account deletion purge
  purgeUserSchoolData(userId: string): Promise<void>;
}
