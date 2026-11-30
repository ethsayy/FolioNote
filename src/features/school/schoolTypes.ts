import type { SchoolConnectionCapabilities } from '../../shared/schemas';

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

export interface SchoolAssignmentWithDetails {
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
  isRemovedUpstream: boolean;
  lastSyncedAt: string;
  createdAt: string;
  updatedAt: string;
  courseName: string;
  courseCode: string | null;
  courseTimeZone: string | null;
  estimate: SchoolAssignmentEstimateRecord | null;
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
  isRemovedUpstream: boolean;
  lastSyncedAt: string;
  createdAt: string;
  updatedAt: string;
}

export interface SchoolModuleWithItems {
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
  isRemovedUpstream: boolean;
  lastSyncedAt: string;
  createdAt: string;
  updatedAt: string;
  items: SchoolModuleItemRecord[];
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
  isRemovedUpstream: boolean;
  lastSyncedAt: string;
  createdAt: string;
  updatedAt: string;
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

export interface SchoolRecentlyVisitedCourse {
  course: SchoolCourseRecord;
  lastVisitedAt: string;
}

export interface SchoolHomeAssignments {
  overdue: SchoolAssignmentWithDetails[];
  upcoming: SchoolAssignmentWithDetails[];
  noDueDate: SchoolAssignmentWithDetails[];
  totalIncomplete: number;
}

export interface SchoolDashboardResponse {
  connection: PublicLmsConnection | null;
  latestSyncRun: LmsSyncRunRecord | null;
  capabilities: SchoolConnectionCapabilities;
  totalCourses: number;
  homeAssignments: SchoolHomeAssignments;
  recentCourses: SchoolRecentlyVisitedCourse[];
}

export interface SchoolCourseOverviewItem {
  course: SchoolCourseRecord;
  upcomingAssignments: SchoolAssignmentWithDetails[];
  totalAssignmentsCount: number;
  incompleteAssignmentsCount: number;
  linkedGroupsCount: number;
}

export interface SchoolCoursesResponse {
  connection: PublicLmsConnection | null;
  latestSyncRun: LmsSyncRunRecord | null;
  capabilities: SchoolConnectionCapabilities;
  courses: SchoolCourseOverviewItem[];
}

export interface SchoolCourseMaterialsResponse {
  course: SchoolCourseRecord;
  modules: SchoolModuleWithItems[];
  pages: SchoolPageRecord[];
  files: SchoolFileRecord[];
  announcements: SchoolAnnouncementRecord[];
  externalLinks: SchoolExternalLinkRecord[];
  assignments: SchoolAssignmentWithDetails[];
  linkedGroups: SchoolCourseNoteGroupLink[];
  connection: PublicLmsConnection | null;
  latestSyncRun: LmsSyncRunRecord | null;
}

export interface SchoolAssignmentsResponse {
  connection: PublicLmsConnection | null;
  latestSyncRun: LmsSyncRunRecord | null;
  capabilities: SchoolConnectionCapabilities;
  courses: SchoolCourseRecord[];
  assignments: SchoolAssignmentWithDetails[];
}

export interface SchoolAssignmentEstimateMutationResponse {
  assignment: SchoolAssignmentWithDetails | null;
  estimate: SchoolAssignmentEstimateRecord | null;
  connection?: PublicLmsConnection | null;
}

export interface SchoolStudyGroupOption {
  id: string;
  userId: string;
  name: string;
  noteCount: number;
  createdAt: string;
  updatedAt: string;
}

export interface SchoolNoteGroupsResponse {
  links: SchoolCourseNoteGroupLink[];
  groups: SchoolStudyGroupOption[];
}

export interface SchoolCourseNoteGroupsResponse {
  courseId: string;
  linkedGroups: SchoolCourseNoteGroupLink[];
  allGroups: SchoolStudyGroupOption[];
}

export interface SchoolCourseNoteGroupMutationResponse {
  link?: SchoolCourseNoteGroupLink;
  unlinked?: boolean;
  linkedGroups: SchoolCourseNoteGroupLink[];
}

export type { SchoolConnectionCapabilities };

