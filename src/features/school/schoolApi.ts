import { apiRequest } from '../../lib/api';
import type {
  LmsSyncRunRecord,
  PublicLmsConnection,
  SchoolAssignmentEstimateMutationResponse,
  SchoolAssignmentsResponse,
  SchoolConnectionCapabilities,
  SchoolCourseMaterialsResponse,
  SchoolCourseNoteGroupMutationResponse,
  SchoolCourseNoteGroupsResponse,
  SchoolCoursesResponse,
  SchoolDashboardResponse,
  SchoolNoteGroupsResponse,
} from './schoolTypes';

export interface SchoolConnectionResponse {
  connection: PublicLmsConnection | null;
  latestSyncRun: LmsSyncRunRecord | null;
  capabilities: SchoolConnectionCapabilities;
}

export interface SchoolSyncResponse {
  connection: PublicLmsConnection | null;
  syncRun: LmsSyncRunRecord | null;
  coalesced: boolean;
}

export interface ConnectCanvasManualInput {
  institutionUrl: string;
  accessToken: string;
  acknowledgedSelfUseOnly: boolean;
  runInitialSync?: boolean;
}

export interface ConnectCanvasManualResponse {
  connected: boolean;
  connection: PublicLmsConnection | null;
  syncRun: LmsSyncRunRecord | null;
  capabilities: SchoolConnectionCapabilities;
}

export function getSchoolConnection(): Promise<SchoolConnectionResponse> {
  return apiRequest<SchoolConnectionResponse>('/api/school/connection');
}

export function connectCanvasManual(
  input: ConnectCanvasManualInput
): Promise<ConnectCanvasManualResponse> {
  return apiRequest<ConnectCanvasManualResponse>('/api/school/canvas/connect', {
    method: 'POST',
    body: JSON.stringify(input),
  });
}

export function syncSchoolData(options?: {
  scope?: 'full' | 'core';
}): Promise<SchoolSyncResponse> {
  return apiRequest<SchoolSyncResponse>('/api/school/sync', {
    method: 'POST',
    body: options?.scope ? JSON.stringify({ scope: options.scope }) : undefined,
  });
}

export function disconnectSchool(
  purgeCache = true
): Promise<{ disconnected: boolean; purgedCache: boolean }> {
  return apiRequest<{ disconnected: boolean; purgedCache: boolean }>(
    '/api/school/connection',
    {
      method: 'DELETE',
      body: JSON.stringify({ purgeCache }),
    }
  );
}

export function getSchoolDashboard(): Promise<SchoolDashboardResponse> {
  return apiRequest<SchoolDashboardResponse>('/api/school/dashboard');
}

export function getSchoolCourses(): Promise<SchoolCoursesResponse> {
  return apiRequest<SchoolCoursesResponse>('/api/school/courses');
}

export function getSchoolCourseMaterials(
  courseId: string
): Promise<SchoolCourseMaterialsResponse> {
  return apiRequest<SchoolCourseMaterialsResponse>(
    `/api/school/courses/${encodeURIComponent(courseId)}/materials`
  );
}

export function recordSchoolCourseVisit(courseId: string): Promise<{ recorded: boolean }> {
  return apiRequest<{ recorded: boolean }>(
    `/api/school/courses/${encodeURIComponent(courseId)}/visit`,
    { method: 'POST' }
  );
}

export function getSchoolAssignments(): Promise<SchoolAssignmentsResponse> {
  return apiRequest<SchoolAssignmentsResponse>('/api/school/assignments');
}

export function updateSchoolAiPreferences(input: {
  aiEstimatesEnabled: boolean;
  acknowledgeDisclosure?: boolean;
}): Promise<{ connection: PublicLmsConnection | null }> {
  return apiRequest<{ connection: PublicLmsConnection | null }>(
    '/api/school/ai-preferences',
    {
      method: 'PATCH',
      body: JSON.stringify(input),
    }
  );
}

export function generateAssignmentAiEstimate(
  assignmentId: string,
  acknowledgeDisclosure = false
): Promise<SchoolAssignmentEstimateMutationResponse> {
  return apiRequest<SchoolAssignmentEstimateMutationResponse>(
    `/api/school/assignments/${encodeURIComponent(assignmentId)}/estimate`,
    {
      method: 'POST',
      body: JSON.stringify(acknowledgeDisclosure ? { acknowledgeDisclosure: true } : {}),
    }
  );
}

export function saveAssignmentEstimateOverride(
  assignmentId: string,
  input:
    | { clearOverride: true }
    | { difficulty: number; minMinutes: number; maxMinutes: number }
): Promise<SchoolAssignmentEstimateMutationResponse> {
  return apiRequest<SchoolAssignmentEstimateMutationResponse>(
    `/api/school/assignments/${encodeURIComponent(assignmentId)}/estimate`,
    {
      method: 'PATCH',
      body: JSON.stringify(input),
    }
  );
}

export function getSchoolNoteGroups(): Promise<SchoolNoteGroupsResponse> {
  return apiRequest<SchoolNoteGroupsResponse>('/api/school/note-groups');
}

export function getCourseNoteGroups(
  courseId: string
): Promise<SchoolCourseNoteGroupsResponse> {
  return apiRequest<SchoolCourseNoteGroupsResponse>(
    `/api/school/courses/${encodeURIComponent(courseId)}/note-groups`
  );
}

export function linkCourseNoteGroup(
  courseId: string,
  groupId: string
): Promise<SchoolCourseNoteGroupMutationResponse> {
  return apiRequest<SchoolCourseNoteGroupMutationResponse>(
    `/api/school/courses/${encodeURIComponent(courseId)}/note-groups`,
    {
      method: 'POST',
      body: JSON.stringify({ groupId }),
    }
  );
}

export function unlinkCourseNoteGroup(
  courseId: string,
  groupId: string
): Promise<SchoolCourseNoteGroupMutationResponse> {
  return apiRequest<SchoolCourseNoteGroupMutationResponse>(
    `/api/school/courses/${encodeURIComponent(courseId)}/note-groups/${encodeURIComponent(groupId)}`,
    {
      method: 'DELETE',
    }
  );
}

export function getSchoolFileDownloadUrl(courseId: string, fileId: string): string {
  return `/api/school/courses/${encodeURIComponent(courseId)}/files/${encodeURIComponent(fileId)}/download`;
}

export function isSafeHttpUrl(rawUrl: string | null | undefined): rawUrl is string {
  if (!rawUrl || typeof rawUrl !== 'string') return false;
  try {
    const parsed = new URL(rawUrl);
    return parsed.protocol === 'https:' || parsed.protocol === 'http:';
  } catch {
    return false;
  }
}

export async function downloadSchoolFile(
  courseId: string,
  fileId: string,
  fallbackFilename: string
): Promise<void> {
  const response = await fetch(getSchoolFileDownloadUrl(courseId, fileId), {
    method: 'GET',
    credentials: 'include',
    headers: {
      'X-Requested-With': 'FolioNote',
    },
  });

  if (!response.ok) {
    let message = `Unable to download file (${response.status}).`;
    const contentType = response.headers.get('content-type') ?? '';
    if (contentType.includes('application/json')) {
      try {
        const body = (await response.json()) as { error?: string };
        if (typeof body.error === 'string' && body.error.trim()) {
          message = body.error;
        }
      } catch {
        // Fallback to default message
      }
    }
    throw new Error(message);
  }

  const blob = await response.blob();
  const objectUrl = URL.createObjectURL(blob);
  try {
    const disposition = response.headers.get('content-disposition') ?? '';
    const match = disposition.match(/filename="([^"]+)"/i);
    const filename = match?.[1] || fallbackFilename || 'course-file';

    const anchor = document.createElement('a');
    anchor.href = objectUrl;
    anchor.download = filename;
    document.body.appendChild(anchor);
    anchor.click();
    anchor.remove();
  } finally {
    URL.revokeObjectURL(objectUrl);
  }
}
