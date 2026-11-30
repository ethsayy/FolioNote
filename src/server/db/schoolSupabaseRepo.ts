import { createClient, type SupabaseClient } from '@supabase/supabase-js';
import { classifySupabaseError } from './supabaseError';
import {
  SchoolNotFoundError,
  type EstimateConfidence,
  type LmsConnectionStatus,
  type LmsCredentialMode,
  type LmsProviderId,
  type LmsSyncRunRecord,
  type LmsSyncRunStatus,
  type LmsSyncStatus,
  type PublicLmsConnection,
  type SchoolAnnouncementRecord,
  type SchoolAssignmentEstimateRecord,
  type SchoolAssignmentRecord,
  type SchoolAssignmentWithDetails,
  type SchoolCourseMaterialsBundle,
  type SchoolCourseNoteGroupLink,
  type SchoolCourseRecord,
  type SchoolExternalLinkRecord,
  type SchoolFileAccessState,
  type SchoolFileRecord,
  type SchoolModuleItemRecord,
  type SchoolModuleRecord,
  type SchoolPageRecord,
  type SchoolRecentlyVisitedCourse,
  type SchoolRepository,
  type StoredLmsConnectionWithSecret,
  type SyncResourceResults,
  type UpsertAnnouncementInput,
  type UpsertAssignmentInput,
  type UpsertCourseInput,
  type UpsertExternalLinkInput,
  type UpsertFileInput,
  type UpsertModuleInput,
  type UpsertModuleItemInput,
  type UpsertPageInput,
} from './schoolRepo';

const PUBLIC_CONNECTION_COLUMNS =
  'id, user_id, provider, institution_origin, credential_mode, connection_status, canvas_user_display_name, ai_estimates_enabled, ai_disclosure_acknowledged_at, last_sync_started_at, last_sync_completed_at, last_sync_status, last_sync_error_code, created_at, updated_at';

const SECRET_CONNECTION_COLUMNS = `${PUBLIC_CONNECTION_COLUMNS}, token_ciphertext, token_iv, token_auth_tag, encryption_key_version`;

function mapPublicConnection(row: Record<string, unknown>): PublicLmsConnection {
  return {
    id: String(row.id),
    userId: String(row.user_id),
    provider: row.provider as LmsProviderId,
    institutionOrigin: String(row.institution_origin),
    credentialMode: row.credential_mode as LmsCredentialMode,
    connectionStatus: row.connection_status as LmsConnectionStatus,
    canvasUserDisplayName: row.canvas_user_display_name
      ? String(row.canvas_user_display_name)
      : null,
    aiEstimatesEnabled: Boolean(row.ai_estimates_enabled),
    aiDisclosureAcknowledgedAt: row.ai_disclosure_acknowledged_at
      ? String(row.ai_disclosure_acknowledged_at)
      : null,
    lastSyncStartedAt: row.last_sync_started_at ? String(row.last_sync_started_at) : null,
    lastSyncCompletedAt: row.last_sync_completed_at
      ? String(row.last_sync_completed_at)
      : null,
    lastSyncStatus: (row.last_sync_status as LmsSyncStatus) ?? 'idle',
    lastSyncErrorCode: row.last_sync_error_code ? String(row.last_sync_error_code) : null,
    createdAt: String(row.created_at),
    updatedAt: String(row.updated_at),
  };
}

function mapSecretConnection(row: Record<string, unknown>): StoredLmsConnectionWithSecret {
  return {
    ...mapPublicConnection(row),
    tokenCiphertext: String(row.token_ciphertext ?? ''),
    tokenIv: String(row.token_iv ?? ''),
    tokenAuthTag: String(row.token_auth_tag ?? ''),
    encryptionKeyVersion: String(row.encryption_key_version ?? 'v1'),
  };
}

function mapSyncRun(row: Record<string, unknown>): LmsSyncRunRecord {
  return {
    id: String(row.id),
    connectionId: String(row.connection_id),
    userId: String(row.user_id),
    status: row.status as LmsSyncRunStatus,
    startedAt: String(row.started_at),
    completedAt: row.completed_at ? String(row.completed_at) : null,
    resourceResults: (row.resource_results_json as SyncResourceResults) ?? {},
    safeErrorSummary: row.safe_error_summary ? String(row.safe_error_summary) : null,
    createdAt: String(row.created_at),
  };
}

function mapCourse(row: Record<string, unknown>): SchoolCourseRecord {
  return {
    id: String(row.id),
    connectionId: String(row.connection_id),
    userId: String(row.user_id),
    canvasId: String(row.canvas_id),
    name: String(row.name),
    courseCode: row.course_code ? String(row.course_code) : null,
    termName: row.term_name ? String(row.term_name) : null,
    sectionName: row.section_name ? String(row.section_name) : null,
    workflowState: String(row.workflow_state ?? 'available'),
    timeZone: row.time_zone ? String(row.time_zone) : null,
    courseColor: row.course_color ? String(row.course_color) : null,
    courseImageUrl: row.course_image_url ? String(row.course_image_url) : null,
    syllabusHtmlSanitized: row.syllabus_html_sanitized
      ? String(row.syllabus_html_sanitized)
      : null,
    sourceUrl: row.source_url ? String(row.source_url) : null,
    providerData: (row.provider_data_json as Record<string, unknown>) ?? {},
    isRemovedUpstream: Boolean(row.is_removed_upstream),
    lastSyncedAt: String(row.last_synced_at),
    createdAt: String(row.created_at),
    updatedAt: String(row.updated_at),
  };
}

function mapAssignment(row: Record<string, unknown>): SchoolAssignmentRecord {
  return {
    id: String(row.id),
    connectionId: String(row.connection_id),
    courseId: String(row.course_id),
    userId: String(row.user_id),
    canvasId: String(row.canvas_id),
    courseCanvasId: String(row.course_canvas_id),
    title: String(row.title),
    descriptionHtmlSanitized: row.description_html_sanitized
      ? String(row.description_html_sanitized)
      : null,
    descriptionExcerpt: row.description_excerpt ? String(row.description_excerpt) : null,
    dueAt: row.due_at ? String(row.due_at) : null,
    dueAtRaw: row.due_at_raw ? String(row.due_at_raw) : null,
    assignmentType: String(row.assignment_type ?? 'unspecified'),
    submissionState: String(row.submission_state ?? 'unsubmitted'),
    isCompleted: Boolean(row.is_completed),
    pointsPossible:
      row.points_possible === null || row.points_possible === undefined
        ? null
        : Number(row.points_possible),
    sourceUrl: row.source_url ? String(row.source_url) : null,
    providerData: (row.provider_data_json as Record<string, unknown>) ?? {},
    isRemovedUpstream: Boolean(row.is_removed_upstream),
    lastSyncedAt: String(row.last_synced_at),
    createdAt: String(row.created_at),
    updatedAt: String(row.updated_at),
  };
}

function mapModule(row: Record<string, unknown>): SchoolModuleRecord {
  return {
    id: String(row.id),
    connectionId: String(row.connection_id),
    courseId: String(row.course_id),
    userId: String(row.user_id),
    canvasId: String(row.canvas_id),
    courseCanvasId: String(row.course_canvas_id),
    position: Number(row.position ?? 0),
    name: String(row.name),
    workflowState: row.workflow_state ? String(row.workflow_state) : null,
    itemsCount: Number(row.items_count ?? 0),
    sourceUrl: row.source_url ? String(row.source_url) : null,
    providerData: (row.provider_data_json as Record<string, unknown>) ?? {},
    isRemovedUpstream: Boolean(row.is_removed_upstream),
    lastSyncedAt: String(row.last_synced_at),
    createdAt: String(row.created_at),
    updatedAt: String(row.updated_at),
  };
}

function mapModuleItem(row: Record<string, unknown>): SchoolModuleItemRecord {
  return {
    id: String(row.id),
    connectionId: String(row.connection_id),
    courseId: String(row.course_id),
    moduleId: String(row.module_id),
    userId: String(row.user_id),
    canvasId: String(row.canvas_id),
    courseCanvasId: String(row.course_canvas_id),
    moduleCanvasId: String(row.module_canvas_id),
    position: Number(row.position ?? 0),
    title: String(row.title),
    itemType: String(row.item_type),
    contentCanvasId: row.content_canvas_id ? String(row.content_canvas_id) : null,
    pageUrlSlug: row.page_url_slug ? String(row.page_url_slug) : null,
    externalUrl: row.external_url ? String(row.external_url) : null,
    sourceUrl: row.source_url ? String(row.source_url) : null,
    providerData: (row.provider_data_json as Record<string, unknown>) ?? {},
    isRemovedUpstream: Boolean(row.is_removed_upstream),
    lastSyncedAt: String(row.last_synced_at),
    createdAt: String(row.created_at),
    updatedAt: String(row.updated_at),
  };
}

function mapPage(row: Record<string, unknown>): SchoolPageRecord {
  return {
    id: String(row.id),
    connectionId: String(row.connection_id),
    courseId: String(row.course_id),
    userId: String(row.user_id),
    canvasId: String(row.canvas_id),
    courseCanvasId: String(row.course_canvas_id),
    urlSlug: String(row.url_slug),
    title: String(row.title),
    bodyHtmlSanitized: row.body_html_sanitized ? String(row.body_html_sanitized) : null,
    updatedAtLms: row.updated_at_lms ? String(row.updated_at_lms) : null,
    sourceUrl: row.source_url ? String(row.source_url) : null,
    providerData: (row.provider_data_json as Record<string, unknown>) ?? {},
    isRemovedUpstream: Boolean(row.is_removed_upstream),
    lastSyncedAt: String(row.last_synced_at),
    createdAt: String(row.created_at),
    updatedAt: String(row.updated_at),
  };
}

function mapFile(row: Record<string, unknown>): SchoolFileRecord {
  return {
    id: String(row.id),
    connectionId: String(row.connection_id),
    courseId: String(row.course_id),
    userId: String(row.user_id),
    canvasId: String(row.canvas_id),
    courseCanvasId: String(row.course_canvas_id),
    displayName: String(row.display_name),
    contentType: row.content_type ? String(row.content_type) : null,
    sizeBytes:
      row.size_bytes === null || row.size_bytes === undefined ? null : Number(row.size_bytes),
    folderPath: row.folder_path ? String(row.folder_path) : null,
    accessState: (row.access_state as SchoolFileAccessState) ?? 'available',
    updatedAtLms: row.updated_at_lms ? String(row.updated_at_lms) : null,
    sourceUrl: row.source_url ? String(row.source_url) : null,
    providerData: (row.provider_data_json as Record<string, unknown>) ?? {},
    isRemovedUpstream: Boolean(row.is_removed_upstream),
    lastSyncedAt: String(row.last_synced_at),
    createdAt: String(row.created_at),
    updatedAt: String(row.updated_at),
  };
}

function mapAnnouncement(row: Record<string, unknown>): SchoolAnnouncementRecord {
  return {
    id: String(row.id),
    connectionId: String(row.connection_id),
    courseId: String(row.course_id),
    userId: String(row.user_id),
    canvasId: String(row.canvas_id),
    courseCanvasId: String(row.course_canvas_id),
    title: String(row.title),
    bodyHtmlSanitized: row.body_html_sanitized ? String(row.body_html_sanitized) : null,
    bodyExcerpt: row.body_excerpt ? String(row.body_excerpt) : null,
    postedAt: row.posted_at ? String(row.posted_at) : null,
    sourceUrl: row.source_url ? String(row.source_url) : null,
    providerData: (row.provider_data_json as Record<string, unknown>) ?? {},
    isRemovedUpstream: Boolean(row.is_removed_upstream),
    lastSyncedAt: String(row.last_synced_at),
    createdAt: String(row.created_at),
    updatedAt: String(row.updated_at),
  };
}

function mapExternalLink(row: Record<string, unknown>): SchoolExternalLinkRecord {
  return {
    id: String(row.id),
    connectionId: String(row.connection_id),
    courseId: String(row.course_id),
    userId: String(row.user_id),
    canvasId: String(row.canvas_id),
    courseCanvasId: String(row.course_canvas_id),
    title: String(row.title),
    destinationUrl: String(row.destination_url),
    originKind: String(row.origin_kind),
    sourceUrl: row.source_url ? String(row.source_url) : null,
    providerData: (row.provider_data_json as Record<string, unknown>) ?? {},
    isRemovedUpstream: Boolean(row.is_removed_upstream),
    lastSyncedAt: String(row.last_synced_at),
    createdAt: String(row.created_at),
    updatedAt: String(row.updated_at),
  };
}

function mapEstimate(row: Record<string, unknown>): SchoolAssignmentEstimateRecord {
  return {
    id: String(row.id),
    assignmentId: String(row.assignment_id),
    userId: String(row.user_id),
    aiDifficulty:
      row.ai_difficulty === null || row.ai_difficulty === undefined
        ? null
        : Number(row.ai_difficulty),
    aiMinMinutes:
      row.ai_min_minutes === null || row.ai_min_minutes === undefined
        ? null
        : Number(row.ai_min_minutes),
    aiMaxMinutes:
      row.ai_max_minutes === null || row.ai_max_minutes === undefined
        ? null
        : Number(row.ai_max_minutes),
    aiAssignmentType: row.ai_assignment_type ? String(row.ai_assignment_type) : null,
    aiConfidence: (row.ai_confidence as EstimateConfidence | null) ?? null,
    aiReason: row.ai_reason ? String(row.ai_reason) : null,
    aiModel: row.ai_model ? String(row.ai_model) : null,
    aiEstimationVersion: row.ai_estimation_version
      ? String(row.ai_estimation_version)
      : null,
    aiEstimatedAt: row.ai_estimated_at ? String(row.ai_estimated_at) : null,
    studentDifficulty:
      row.student_difficulty === null || row.student_difficulty === undefined
        ? null
        : Number(row.student_difficulty),
    studentMinMinutes:
      row.student_min_minutes === null || row.student_min_minutes === undefined
        ? null
        : Number(row.student_min_minutes),
    studentMaxMinutes:
      row.student_max_minutes === null || row.student_max_minutes === undefined
        ? null
        : Number(row.student_max_minutes),
    studentOverriddenAt: row.student_overridden_at ? String(row.student_overridden_at) : null,
    createdAt: String(row.created_at),
    updatedAt: String(row.updated_at),
  };
}

export class SupabaseSchoolRepository implements SchoolRepository {
  private readonly client: SupabaseClient;

  constructor(supabaseUrl: string, serviceRoleKey: string) {
    this.client = createClient(supabaseUrl, serviceRoleKey, {
      auth: { persistSession: false, autoRefreshToken: false },
    });
  }

  private async verifyOwnedConnection(connectionId: string, userId: string): Promise<void> {
    const { data, error } = await this.client
      .from('lms_connections')
      .select('id')
      .eq('id', connectionId)
      .eq('user_id', userId)
      .maybeSingle();

    if (error) {
      throw classifySupabaseError('Failed to verify LMS connection', error);
    }
    if (!data) {
      throw new SchoolNotFoundError('LMS connection not found.');
    }
  }

  private async verifyOwnedCourse(
    courseId: string,
    userId: string,
    connectionId?: string
  ): Promise<SchoolCourseRecord> {
    let query = this.client
      .from('school_courses')
      .select('*')
      .eq('id', courseId)
      .eq('user_id', userId);
    if (connectionId) {
      query = query.eq('connection_id', connectionId);
    }
    const { data, error } = await query.maybeSingle();
    if (error) {
      throw classifySupabaseError('Failed to verify course ownership', error);
    }
    if (!data) {
      throw new SchoolNotFoundError('Course not found.');
    }
    return mapCourse(data as Record<string, unknown>);
  }

  async getConnectionForUser(
    userId: string,
    provider: LmsProviderId = 'canvas'
  ): Promise<PublicLmsConnection | null> {
    const { data, error } = await this.client
      .from('lms_connections')
      .select(PUBLIC_CONNECTION_COLUMNS)
      .eq('user_id', userId)
      .eq('provider', provider)
      .neq('connection_status', 'disconnected')
      .maybeSingle();

    if (error) {
      throw classifySupabaseError('Failed to load LMS connection', error);
    }
    return data ? mapPublicConnection(data as Record<string, unknown>) : null;
  }

  async getConnectionWithSecretForUser(
    userId: string,
    provider: LmsProviderId = 'canvas'
  ): Promise<StoredLmsConnectionWithSecret | null> {
    const { data, error } = await this.client
      .from('lms_connections')
      .select(SECRET_CONNECTION_COLUMNS)
      .eq('user_id', userId)
      .eq('provider', provider)
      .neq('connection_status', 'disconnected')
      .maybeSingle();

    if (error) {
      throw classifySupabaseError('Failed to load LMS credential state', error);
    }
    if (!data) return null;
    const mapped = mapSecretConnection(data as Record<string, unknown>);
    if (!mapped.tokenCiphertext) return null;
    return mapped;
  }

  async upsertConnection(input: {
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
  }): Promise<PublicLmsConnection> {
    const provider: LmsProviderId = input.provider ?? 'canvas';

    const { data: existing, error: fetchErr } = await this.client
      .from('lms_connections')
      .select('id, institution_origin')
      .eq('user_id', input.userId)
      .eq('provider', provider)
      .maybeSingle();

    if (fetchErr) {
      throw classifySupabaseError('Failed to inspect existing LMS connection', fetchErr);
    }

    if (existing && existing.institution_origin !== input.institutionOrigin) {
      const { error: cleanupErr } = await this.client
        .from('school_courses')
        .delete()
        .eq('connection_id', existing.id)
        .eq('user_id', input.userId);
      if (cleanupErr) {
        throw classifySupabaseError('Failed to clear old institution course cache', cleanupErr);
      }
    }

    const { data, error } = await this.client
      .from('lms_connections')
      .upsert(
        {
          user_id: input.userId,
          provider,
          institution_origin: input.institutionOrigin,
          credential_mode: input.credentialMode,
          token_ciphertext: input.tokenCiphertext,
          token_iv: input.tokenIv,
          token_auth_tag: input.tokenAuthTag,
          encryption_key_version: input.encryptionKeyVersion,
          connection_status: input.connectionStatus ?? 'connected',
          canvas_user_display_name: input.canvasUserDisplayName ?? null,
          last_sync_error_code: null,
        },
        { onConflict: 'user_id,provider' }
      )
      .select(PUBLIC_CONNECTION_COLUMNS)
      .single();

    if (error || !data) {
      throw classifySupabaseError('Failed to save LMS connection', error);
    }

    return mapPublicConnection(data as Record<string, unknown>);
  }

  async updateConnectionSyncState(input: {
    connectionId: string;
    userId: string;
    connectionStatus?: LmsConnectionStatus;
    lastSyncStartedAt?: string | null;
    lastSyncCompletedAt?: string | null;
    lastSyncStatus?: LmsSyncStatus;
    lastSyncErrorCode?: string | null;
  }): Promise<PublicLmsConnection | null> {
    const patch: Record<string, unknown> = {};
    if (input.connectionStatus !== undefined) patch.connection_status = input.connectionStatus;
    if (input.lastSyncStartedAt !== undefined)
      patch.last_sync_started_at = input.lastSyncStartedAt;
    if (input.lastSyncCompletedAt !== undefined)
      patch.last_sync_completed_at = input.lastSyncCompletedAt;
    if (input.lastSyncStatus !== undefined) patch.last_sync_status = input.lastSyncStatus;
    if (input.lastSyncErrorCode !== undefined)
      patch.last_sync_error_code = input.lastSyncErrorCode;

    if (Object.keys(patch).length === 0) {
      const { data, error } = await this.client
        .from('lms_connections')
        .select(PUBLIC_CONNECTION_COLUMNS)
        .eq('id', input.connectionId)
        .eq('user_id', input.userId)
        .maybeSingle();
      if (error) throw classifySupabaseError('Failed to read LMS connection', error);
      return data ? mapPublicConnection(data as Record<string, unknown>) : null;
    }

    const { data, error } = await this.client
      .from('lms_connections')
      .update(patch)
      .eq('id', input.connectionId)
      .eq('user_id', input.userId)
      .select(PUBLIC_CONNECTION_COLUMNS)
      .maybeSingle();

    if (error) {
      throw classifySupabaseError('Failed to update LMS sync state', error);
    }
    return data ? mapPublicConnection(data as Record<string, unknown>) : null;
  }

  async updateAiPreferences(input: {
    userId: string;
    provider?: LmsProviderId;
    aiEstimatesEnabled?: boolean;
    aiDisclosureAcknowledgedAt?: string | null;
  }): Promise<PublicLmsConnection | null> {
    const patch: Record<string, unknown> = {};
    if (input.aiEstimatesEnabled !== undefined) {
      patch.ai_estimates_enabled = input.aiEstimatesEnabled;
    }
    if (input.aiDisclosureAcknowledgedAt !== undefined) {
      patch.ai_disclosure_acknowledged_at = input.aiDisclosureAcknowledgedAt;
    }
    if (Object.keys(patch).length === 0) {
      return this.getConnectionForUser(input.userId, input.provider ?? 'canvas');
    }

    const { data, error } = await this.client
      .from('lms_connections')
      .update(patch)
      .eq('user_id', input.userId)
      .eq('provider', input.provider ?? 'canvas')
      .select(PUBLIC_CONNECTION_COLUMNS)
      .maybeSingle();

    if (error) {
      throw classifySupabaseError('Failed to update School AI preferences', error);
    }
    return data ? mapPublicConnection(data as Record<string, unknown>) : null;
  }

  async disconnectConnection(input: {
    userId: string;
    provider?: LmsProviderId;
    purgeCache?: boolean;
  }): Promise<{ disconnected: boolean; purgedCache: boolean }> {
    const provider: LmsProviderId = input.provider ?? 'canvas';
    const purgeCache = input.purgeCache ?? true;

    const { data: existing, error: findErr } = await this.client
      .from('lms_connections')
      .select('id')
      .eq('user_id', input.userId)
      .eq('provider', provider)
      .maybeSingle();

    if (findErr) {
      throw classifySupabaseError('Failed to locate LMS connection for disconnect', findErr);
    }
    if (!existing) {
      return { disconnected: false, purgedCache: false };
    }

    if (purgeCache) {
      const { error: delErr } = await this.client
        .from('lms_connections')
        .delete()
        .eq('id', existing.id)
        .eq('user_id', input.userId);
      if (delErr) {
        throw classifySupabaseError('Failed to disconnect and purge LMS cache', delErr);
      }
      return { disconnected: true, purgedCache: true };
    }

    const { error: scrubErr } = await this.client
      .from('lms_connections')
      .update({
        token_ciphertext: '',
        token_iv: '',
        token_auth_tag: '',
        encryption_key_version: 'scrubbed',
        connection_status: 'disconnected',
        last_sync_error_code: null,
      })
      .eq('id', existing.id)
      .eq('user_id', input.userId);

    if (scrubErr) {
      throw classifySupabaseError('Failed to scrub disconnected LMS credentials', scrubErr);
    }
    return { disconnected: true, purgedCache: false };
  }

  async createSyncRun(input: {
    connectionId: string;
    userId: string;
  }): Promise<LmsSyncRunRecord> {
    await this.verifyOwnedConnection(input.connectionId, input.userId);

    const { data, error } = await this.client
      .from('lms_sync_runs')
      .insert({
        connection_id: input.connectionId,
        user_id: input.userId,
        status: 'running',
        started_at: new Date().toISOString(),
        resource_results_json: {},
      })
      .select('*')
      .single();

    if (error || !data) {
      throw classifySupabaseError('Failed to create sync run', error);
    }
    return mapSyncRun(data as Record<string, unknown>);
  }

  async completeSyncRun(input: {
    runId: string;
    userId: string;
    status: Exclude<LmsSyncRunStatus, 'running'>;
    resourceResults: SyncResourceResults;
    safeErrorSummary?: string | null;
    completedAt?: string;
  }): Promise<LmsSyncRunRecord | null> {
    const { data, error } = await this.client
      .from('lms_sync_runs')
      .update({
        status: input.status,
        resource_results_json: input.resourceResults,
        safe_error_summary: input.safeErrorSummary ?? null,
        completed_at: input.completedAt ?? new Date().toISOString(),
      })
      .eq('id', input.runId)
      .eq('user_id', input.userId)
      .select('*')
      .maybeSingle();

    if (error) {
      throw classifySupabaseError('Failed to complete sync run', error);
    }
    return data ? mapSyncRun(data as Record<string, unknown>) : null;
  }

  async getLatestSyncRunForUser(
    userId: string,
    connectionId?: string
  ): Promise<LmsSyncRunRecord | null> {
    let query = this.client
      .from('lms_sync_runs')
      .select('*')
      .eq('user_id', userId)
      .order('started_at', { ascending: false })
      .limit(1);

    if (connectionId) {
      query = query.eq('connection_id', connectionId);
    }

    const { data, error } = await query.maybeSingle();
    if (error) {
      throw classifySupabaseError('Failed to read latest sync run', error);
    }
    return data ? mapSyncRun(data as Record<string, unknown>) : null;
  }

  async upsertCourses(input: {
    connectionId: string;
    userId: string;
    courses: UpsertCourseInput[];
    markMissingRemoved?: boolean;
    syncedAt?: string;
  }): Promise<SchoolCourseRecord[]> {
    await this.verifyOwnedConnection(input.connectionId, input.userId);
    const now = input.syncedAt ?? new Date().toISOString();
    let upserted: SchoolCourseRecord[] = [];

    if (input.courses.length > 0) {
      const payload = input.courses.map((item) => {
        const row: Record<string, unknown> = {
          connection_id: input.connectionId,
          user_id: input.userId,
          canvas_id: item.canvasId,
          name: item.name,
          course_code: item.courseCode ?? null,
          term_name: item.termName ?? null,
          section_name: item.sectionName ?? null,
          workflow_state: item.workflowState ?? 'available',
          time_zone: item.timeZone ?? null,
          course_color: item.courseColor ?? null,
          course_image_url: item.courseImageUrl ?? null,
          source_url: item.sourceUrl ?? null,
          provider_data_json: item.providerData ?? {},
          is_removed_upstream: false,
          last_synced_at: now,
        };
        if (item.syllabusHtmlSanitized !== undefined) {
          row.syllabus_html_sanitized = item.syllabusHtmlSanitized;
        }
        return row;
      });

      const { data, error } = await this.client
        .from('school_courses')
        .upsert(payload, { onConflict: 'connection_id,canvas_id' })
        .select('*');

      if (error) {
        throw classifySupabaseError('Failed to upsert courses', error);
      }
      upserted = ((data ?? []) as Array<Record<string, unknown>>).map(mapCourse);
    }

    if (input.markMissingRemoved) {
      const incoming = new Set(input.courses.map((c) => c.canvasId));
      const { data: existingRows, error: listErr } = await this.client
        .from('school_courses')
        .select('id, canvas_id')
        .eq('connection_id', input.connectionId)
        .eq('user_id', input.userId)
        .eq('is_removed_upstream', false);

      if (listErr) {
        throw classifySupabaseError('Failed to reconcile removed courses', listErr);
      }

      const staleIds = (existingRows ?? [])
        .filter((r) => !incoming.has(String(r.canvas_id)))
        .map((r) => String(r.id));

      if (staleIds.length > 0) {
        const { error: markErr } = await this.client
          .from('school_courses')
          .update({ is_removed_upstream: true })
          .eq('user_id', input.userId)
          .in('id', staleIds);
        if (markErr) {
          throw classifySupabaseError('Failed to mark removed courses', markErr);
        }
      }
    }

    return upserted;
  }

  async upsertAssignments(input: {
    connectionId: string;
    userId: string;
    courseId: string;
    assignments: UpsertAssignmentInput[];
    markMissingRemoved?: boolean;
    syncedAt?: string;
  }): Promise<SchoolAssignmentRecord[]> {
    await this.verifyOwnedCourse(input.courseId, input.userId, input.connectionId);
    const now = input.syncedAt ?? new Date().toISOString();
    let upserted: SchoolAssignmentRecord[] = [];

    if (input.assignments.length > 0) {
      const payload = input.assignments.map((item) => ({
        connection_id: input.connectionId,
        course_id: input.courseId,
        user_id: input.userId,
        canvas_id: item.canvasId,
        course_canvas_id: item.courseCanvasId,
        title: item.title,
        description_html_sanitized: item.descriptionHtmlSanitized ?? null,
        description_excerpt: item.descriptionExcerpt ?? null,
        due_at: item.dueAt ?? null,
        due_at_raw: item.dueAtRaw ?? null,
        assignment_type: item.assignmentType ?? 'unspecified',
        submission_state: item.submissionState ?? 'unsubmitted',
        is_completed: item.isCompleted ?? false,
        points_possible: item.pointsPossible ?? null,
        source_url: item.sourceUrl ?? null,
        provider_data_json: item.providerData ?? {},
        is_removed_upstream: false,
        last_synced_at: now,
      }));

      const { data, error } = await this.client
        .from('school_assignments')
        .upsert(payload, { onConflict: 'connection_id,canvas_id' })
        .select('*');

      if (error) {
        throw classifySupabaseError('Failed to upsert assignments', error);
      }
      upserted = ((data ?? []) as Array<Record<string, unknown>>).map(mapAssignment);
    }

    if (input.markMissingRemoved) {
      const incoming = new Set(input.assignments.map((a) => a.canvasId));
      const { data: existingRows, error: listErr } = await this.client
        .from('school_assignments')
        .select('id, canvas_id')
        .eq('connection_id', input.connectionId)
        .eq('course_id', input.courseId)
        .eq('user_id', input.userId)
        .eq('is_removed_upstream', false);

      if (listErr) {
        throw classifySupabaseError('Failed to reconcile removed assignments', listErr);
      }

      const staleIds = (existingRows ?? [])
        .filter((r) => !incoming.has(String(r.canvas_id)))
        .map((r) => String(r.id));

      if (staleIds.length > 0) {
        const { error: markErr } = await this.client
          .from('school_assignments')
          .update({ is_removed_upstream: true })
          .eq('user_id', input.userId)
          .in('id', staleIds);
        if (markErr) {
          throw classifySupabaseError('Failed to mark removed assignments', markErr);
        }
      }
    }

    return upserted;
  }

  async upsertModulesAndItems(input: {
    connectionId: string;
    userId: string;
    courseId: string;
    modules: UpsertModuleInput[];
    items: UpsertModuleItemInput[];
    markMissingRemoved?: boolean;
    syncedAt?: string;
  }): Promise<{ modules: SchoolModuleRecord[]; items: SchoolModuleItemRecord[] }> {
    await this.verifyOwnedCourse(input.courseId, input.userId, input.connectionId);
    const now = input.syncedAt ?? new Date().toISOString();
    let upsertedModules: SchoolModuleRecord[] = [];

    if (input.modules.length > 0) {
      const modPayload = input.modules.map((m) => ({
        connection_id: input.connectionId,
        course_id: input.courseId,
        user_id: input.userId,
        canvas_id: m.canvasId,
        course_canvas_id: m.courseCanvasId,
        position: m.position,
        name: m.name,
        workflow_state: m.workflowState ?? null,
        items_count: m.itemsCount ?? 0,
        source_url: m.sourceUrl ?? null,
        provider_data_json: m.providerData ?? {},
        is_removed_upstream: false,
        last_synced_at: now,
      }));

      const { data: modData, error: modErr } = await this.client
        .from('school_modules')
        .upsert(modPayload, { onConflict: 'connection_id,canvas_id' })
        .select('*');

      if (modErr) {
        throw classifySupabaseError('Failed to upsert modules', modErr);
      }
      upsertedModules = ((modData ?? []) as Array<Record<string, unknown>>).map(mapModule);
    }

    const moduleIdMap = new Map(upsertedModules.map((m) => [m.canvasId, m.id]));
    if (input.items.some((it) => !moduleIdMap.has(it.moduleCanvasId))) {
      const { data: allCourseMods } = await this.client
        .from('school_modules')
        .select('id, canvas_id')
        .eq('connection_id', input.connectionId)
        .eq('course_id', input.courseId)
        .eq('user_id', input.userId);
      for (const row of allCourseMods ?? []) {
        moduleIdMap.set(String(row.canvas_id), String(row.id));
      }
    }

    let upsertedItems: SchoolModuleItemRecord[] = [];
    const itemPayload = input.items
      .filter((it) => moduleIdMap.has(it.moduleCanvasId))
      .map((it) => ({
        connection_id: input.connectionId,
        course_id: input.courseId,
        module_id: moduleIdMap.get(it.moduleCanvasId)!,
        user_id: input.userId,
        canvas_id: it.canvasId,
        course_canvas_id: it.courseCanvasId,
        module_canvas_id: it.moduleCanvasId,
        position: it.position,
        title: it.title,
        item_type: it.itemType,
        content_canvas_id: it.contentCanvasId ?? null,
        page_url_slug: it.pageUrlSlug ?? null,
        external_url: it.externalUrl ?? null,
        source_url: it.sourceUrl ?? null,
        provider_data_json: it.providerData ?? {},
        is_removed_upstream: false,
        last_synced_at: now,
      }));

    if (itemPayload.length > 0) {
      const { data: itemData, error: itemErr } = await this.client
        .from('school_module_items')
        .upsert(itemPayload, { onConflict: 'connection_id,module_canvas_id,canvas_id' })
        .select('*');

      if (itemErr) {
        throw classifySupabaseError('Failed to upsert module items', itemErr);
      }
      upsertedItems = ((itemData ?? []) as Array<Record<string, unknown>>).map(mapModuleItem);
    }

    if (input.markMissingRemoved) {
      const incomingModIds = new Set(input.modules.map((m) => m.canvasId));
      const { data: existingMods } = await this.client
        .from('school_modules')
        .select('id, canvas_id')
        .eq('connection_id', input.connectionId)
        .eq('course_id', input.courseId)
        .eq('user_id', input.userId)
        .eq('is_removed_upstream', false);

      const staleModIds = (existingMods ?? [])
        .filter((m) => !incomingModIds.has(String(m.canvas_id)))
        .map((m) => String(m.id));
      if (staleModIds.length > 0) {
        await this.client
          .from('school_modules')
          .update({ is_removed_upstream: true })
          .eq('user_id', input.userId)
          .in('id', staleModIds);
      }

      const incomingItemKeys = new Set(
        input.items.map((it) => `${it.moduleCanvasId}::${it.canvasId}`)
      );
      const { data: existingItems } = await this.client
        .from('school_module_items')
        .select('id, module_canvas_id, canvas_id')
        .eq('connection_id', input.connectionId)
        .eq('course_id', input.courseId)
        .eq('user_id', input.userId)
        .eq('is_removed_upstream', false);

      const staleItemIds = (existingItems ?? [])
        .filter((it) => !incomingItemKeys.has(`${it.module_canvas_id}::${it.canvas_id}`))
        .map((it) => String(it.id));
      if (staleItemIds.length > 0) {
        await this.client
          .from('school_module_items')
          .update({ is_removed_upstream: true })
          .eq('user_id', input.userId)
          .in('id', staleItemIds);
      }
    }

    return { modules: upsertedModules, items: upsertedItems };
  }

  async upsertPages(input: {
    connectionId: string;
    userId: string;
    courseId: string;
    pages: UpsertPageInput[];
    markMissingRemoved?: boolean;
    syncedAt?: string;
  }): Promise<SchoolPageRecord[]> {
    await this.verifyOwnedCourse(input.courseId, input.userId, input.connectionId);
    const now = input.syncedAt ?? new Date().toISOString();
    let upserted: SchoolPageRecord[] = [];

    if (input.pages.length > 0) {
      const payload = input.pages.map((p) => {
        const row: Record<string, unknown> = {
          connection_id: input.connectionId,
          course_id: input.courseId,
          user_id: input.userId,
          canvas_id: p.canvasId,
          course_canvas_id: p.courseCanvasId,
          url_slug: p.urlSlug,
          title: p.title,
          updated_at_lms: p.updatedAtLms ?? null,
          source_url: p.sourceUrl ?? null,
          provider_data_json: p.providerData ?? {},
          is_removed_upstream: false,
          last_synced_at: now,
        };
        if (p.bodyHtmlSanitized !== undefined) {
          row.body_html_sanitized = p.bodyHtmlSanitized;
        }
        return row;
      });

      const { data, error } = await this.client
        .from('school_pages')
        .upsert(payload, { onConflict: 'connection_id,course_canvas_id,canvas_id' })
        .select('*');

      if (error) {
        throw classifySupabaseError('Failed to upsert course pages', error);
      }
      upserted = ((data ?? []) as Array<Record<string, unknown>>).map(mapPage);
    }

    if (input.markMissingRemoved) {
      const incoming = new Set(input.pages.map((p) => `${p.courseCanvasId}::${p.canvasId}`));
      const { data: existingRows } = await this.client
        .from('school_pages')
        .select('id, course_canvas_id, canvas_id')
        .eq('connection_id', input.connectionId)
        .eq('course_id', input.courseId)
        .eq('user_id', input.userId)
        .eq('is_removed_upstream', false);

      const staleIds = (existingRows ?? [])
        .filter((r) => !incoming.has(`${r.course_canvas_id}::${r.canvas_id}`))
        .map((r) => String(r.id));
      if (staleIds.length > 0) {
        await this.client
          .from('school_pages')
          .update({ is_removed_upstream: true })
          .eq('user_id', input.userId)
          .in('id', staleIds);
      }
    }

    return upserted;
  }

  async upsertFiles(input: {
    connectionId: string;
    userId: string;
    courseId: string;
    files: UpsertFileInput[];
    markMissingRemoved?: boolean;
    syncedAt?: string;
  }): Promise<SchoolFileRecord[]> {
    await this.verifyOwnedCourse(input.courseId, input.userId, input.connectionId);
    const now = input.syncedAt ?? new Date().toISOString();
    let upserted: SchoolFileRecord[] = [];

    if (input.files.length > 0) {
      const payload = input.files.map((f) => ({
        connection_id: input.connectionId,
        course_id: input.courseId,
        user_id: input.userId,
        canvas_id: f.canvasId,
        course_canvas_id: f.courseCanvasId,
        display_name: f.displayName,
        content_type: f.contentType ?? null,
        size_bytes: f.sizeBytes ?? null,
        folder_path: f.folderPath ?? null,
        access_state: f.accessState ?? 'available',
        updated_at_lms: f.updatedAtLms ?? null,
        source_url: f.sourceUrl ?? null,
        provider_data_json: f.providerData ?? {},
        is_removed_upstream: false,
        last_synced_at: now,
      }));

      const { data, error } = await this.client
        .from('school_files')
        .upsert(payload, { onConflict: 'connection_id,canvas_id' })
        .select('*');

      if (error) {
        throw classifySupabaseError('Failed to upsert course files', error);
      }
      upserted = ((data ?? []) as Array<Record<string, unknown>>).map(mapFile);
    }

    if (input.markMissingRemoved) {
      const incoming = new Set(input.files.map((f) => f.canvasId));
      const { data: existingRows } = await this.client
        .from('school_files')
        .select('id, canvas_id')
        .eq('connection_id', input.connectionId)
        .eq('course_id', input.courseId)
        .eq('user_id', input.userId)
        .eq('is_removed_upstream', false);

      const staleIds = (existingRows ?? [])
        .filter((r) => !incoming.has(String(r.canvas_id)))
        .map((r) => String(r.id));
      if (staleIds.length > 0) {
        await this.client
          .from('school_files')
          .update({ is_removed_upstream: true })
          .eq('user_id', input.userId)
          .in('id', staleIds);
      }
    }

    return upserted;
  }

  async upsertAnnouncements(input: {
    connectionId: string;
    userId: string;
    courseId: string;
    announcements: UpsertAnnouncementInput[];
    markMissingRemoved?: boolean;
    syncedAt?: string;
  }): Promise<SchoolAnnouncementRecord[]> {
    await this.verifyOwnedCourse(input.courseId, input.userId, input.connectionId);
    const now = input.syncedAt ?? new Date().toISOString();
    let upserted: SchoolAnnouncementRecord[] = [];

    if (input.announcements.length > 0) {
      const payload = input.announcements.map((a) => ({
        connection_id: input.connectionId,
        course_id: input.courseId,
        user_id: input.userId,
        canvas_id: a.canvasId,
        course_canvas_id: a.courseCanvasId,
        title: a.title,
        body_html_sanitized: a.bodyHtmlSanitized ?? null,
        body_excerpt: a.bodyExcerpt ?? null,
        posted_at: a.postedAt ?? null,
        source_url: a.sourceUrl ?? null,
        provider_data_json: a.providerData ?? {},
        is_removed_upstream: false,
        last_synced_at: now,
      }));

      const { data, error } = await this.client
        .from('school_announcements')
        .upsert(payload, { onConflict: 'connection_id,canvas_id' })
        .select('*');

      if (error) {
        throw classifySupabaseError('Failed to upsert announcements', error);
      }
      upserted = ((data ?? []) as Array<Record<string, unknown>>).map(mapAnnouncement);
    }

    if (input.markMissingRemoved) {
      const incoming = new Set(input.announcements.map((a) => a.canvasId));
      const { data: existingRows } = await this.client
        .from('school_announcements')
        .select('id, canvas_id')
        .eq('connection_id', input.connectionId)
        .eq('course_id', input.courseId)
        .eq('user_id', input.userId)
        .eq('is_removed_upstream', false);

      const staleIds = (existingRows ?? [])
        .filter((r) => !incoming.has(String(r.canvas_id)))
        .map((r) => String(r.id));
      if (staleIds.length > 0) {
        await this.client
          .from('school_announcements')
          .update({ is_removed_upstream: true })
          .eq('user_id', input.userId)
          .in('id', staleIds);
      }
    }

    return upserted;
  }

  async upsertExternalLinks(input: {
    connectionId: string;
    userId: string;
    courseId: string;
    links: UpsertExternalLinkInput[];
    markMissingRemoved?: boolean;
    syncedAt?: string;
  }): Promise<SchoolExternalLinkRecord[]> {
    await this.verifyOwnedCourse(input.courseId, input.userId, input.connectionId);
    const now = input.syncedAt ?? new Date().toISOString();
    let upserted: SchoolExternalLinkRecord[] = [];

    if (input.links.length > 0) {
      const payload = input.links.map((l) => ({
        connection_id: input.connectionId,
        course_id: input.courseId,
        user_id: input.userId,
        canvas_id: l.canvasId,
        course_canvas_id: l.courseCanvasId,
        title: l.title,
        destination_url: l.destinationUrl,
        origin_kind: l.originKind,
        source_url: l.sourceUrl ?? null,
        provider_data_json: l.providerData ?? {},
        is_removed_upstream: false,
        last_synced_at: now,
      }));

      const { data, error } = await this.client
        .from('school_external_links')
        .upsert(payload, { onConflict: 'connection_id,course_canvas_id,canvas_id' })
        .select('*');

      if (error) {
        throw classifySupabaseError('Failed to upsert external links', error);
      }
      upserted = ((data ?? []) as Array<Record<string, unknown>>).map(mapExternalLink);
    }

    if (input.markMissingRemoved) {
      const incoming = new Set(input.links.map((l) => `${l.courseCanvasId}::${l.canvasId}`));
      const { data: existingRows } = await this.client
        .from('school_external_links')
        .select('id, course_canvas_id, canvas_id')
        .eq('connection_id', input.connectionId)
        .eq('course_id', input.courseId)
        .eq('user_id', input.userId)
        .eq('is_removed_upstream', false);

      const staleIds = (existingRows ?? [])
        .filter((r) => !incoming.has(`${r.course_canvas_id}::${r.canvas_id}`))
        .map((r) => String(r.id));
      if (staleIds.length > 0) {
        await this.client
          .from('school_external_links')
          .update({ is_removed_upstream: true })
          .eq('user_id', input.userId)
          .in('id', staleIds);
      }
    }

    return upserted;
  }

  async listCoursesForUser(userId: string): Promise<SchoolCourseRecord[]> {
    const { data, error } = await this.client
      .from('school_courses')
      .select('*')
      .eq('user_id', userId)
      .eq('is_removed_upstream', false)
      .order('name', { ascending: true });

    if (error) {
      throw classifySupabaseError('Failed to list School courses', error);
    }
    return ((data ?? []) as Array<Record<string, unknown>>).map(mapCourse);
  }

  async getCourseByIdForUser(courseId: string, userId: string): Promise<SchoolCourseRecord | null> {
    const { data, error } = await this.client
      .from('school_courses')
      .select('*')
      .eq('id', courseId)
      .eq('user_id', userId)
      .eq('is_removed_upstream', false)
      .maybeSingle();

    if (error) {
      throw classifySupabaseError('Failed to load School course', error);
    }
    return data ? mapCourse(data as Record<string, unknown>) : null;
  }

  async listAssignmentsForUser(
    userId: string,
    filters: { courseId?: string; includeRemoved?: boolean } = {}
  ): Promise<SchoolAssignmentWithDetails[]> {
    let assignQuery = this.client
      .from('school_assignments')
      .select('*')
      .eq('user_id', userId);
    if (!filters.includeRemoved) {
      assignQuery = assignQuery.eq('is_removed_upstream', false);
    }
    if (filters.courseId) {
      assignQuery = assignQuery.eq('course_id', filters.courseId);
    }

    const [{ data: assignRows, error: assignErr }, { data: courseRows, error: courseErr }, { data: estRows, error: estErr }] =
      await Promise.all([
        assignQuery,
        this.client.from('school_courses').select('*').eq('user_id', userId),
        this.client.from('school_assignment_estimates').select('*').eq('user_id', userId),
      ]);

    if (assignErr) throw classifySupabaseError('Failed to list assignments', assignErr);
    if (courseErr) throw classifySupabaseError('Failed to load courses for assignments', courseErr);
    if (estErr) throw classifySupabaseError('Failed to load assignment estimates', estErr);

    const courseMap = new Map(
      ((courseRows ?? []) as Array<Record<string, unknown>>).map((c) => {
        const mapped = mapCourse(c);
        return [mapped.id, mapped] as const;
      })
    );
    const estimateMap = new Map(
      ((estRows ?? []) as Array<Record<string, unknown>>).map((e) => {
        const mapped = mapEstimate(e);
        return [mapped.assignmentId, mapped] as const;
      })
    );

    const results: SchoolAssignmentWithDetails[] = [];
    for (const raw of (assignRows ?? []) as Array<Record<string, unknown>>) {
      const a = mapAssignment(raw);
      const course = courseMap.get(a.courseId);
      if (!filters.includeRemoved && course?.isRemovedUpstream) continue;
      results.push({
        ...a,
        courseName: course?.name ?? 'Unknown course',
        courseCode: course?.courseCode ?? null,
        courseTimeZone: course?.timeZone ?? null,
        estimate: estimateMap.get(a.id) ?? null,
      });
    }
    return results;
  }

  async getAssignmentByIdForUser(
    assignmentId: string,
    userId: string
  ): Promise<SchoolAssignmentWithDetails | null> {
    const { data: assignRow, error: assignErr } = await this.client
      .from('school_assignments')
      .select('*')
      .eq('id', assignmentId)
      .eq('user_id', userId)
      .eq('is_removed_upstream', false)
      .maybeSingle();

    if (assignErr) {
      throw classifySupabaseError('Failed to load assignment', assignErr);
    }
    if (!assignRow) return null;

    const assignment = mapAssignment(assignRow as Record<string, unknown>);
    const course = await this.getCourseByIdForUser(assignment.courseId, userId);
    if (!course) return null;

    const { data: estRow, error: estErr } = await this.client
      .from('school_assignment_estimates')
      .select('*')
      .eq('assignment_id', assignment.id)
      .eq('user_id', userId)
      .maybeSingle();

    if (estErr) {
      throw classifySupabaseError('Failed to load assignment estimate', estErr);
    }

    return {
      ...assignment,
      courseName: course.name,
      courseCode: course.courseCode,
      courseTimeZone: course.timeZone,
      estimate: estRow ? mapEstimate(estRow as Record<string, unknown>) : null,
    };
  }

  async getCourseMaterialsForUser(
    courseId: string,
    userId: string
  ): Promise<SchoolCourseMaterialsBundle | null> {
    const course = await this.getCourseByIdForUser(courseId, userId);
    if (!course) return null;

    const [
      modRes,
      itemRes,
      pageRes,
      fileRes,
      annRes,
      linkRes,
      assignments,
      linkedGroups,
    ] = await Promise.all([
      this.client
        .from('school_modules')
        .select('*')
        .eq('course_id', courseId)
        .eq('user_id', userId)
        .eq('is_removed_upstream', false)
        .order('position', { ascending: true }),
      this.client
        .from('school_module_items')
        .select('*')
        .eq('course_id', courseId)
        .eq('user_id', userId)
        .eq('is_removed_upstream', false)
        .order('position', { ascending: true }),
      this.client
        .from('school_pages')
        .select('*')
        .eq('course_id', courseId)
        .eq('user_id', userId)
        .eq('is_removed_upstream', false)
        .order('title', { ascending: true }),
      this.client
        .from('school_files')
        .select('*')
        .eq('course_id', courseId)
        .eq('user_id', userId)
        .eq('is_removed_upstream', false)
        .order('display_name', { ascending: true }),
      this.client
        .from('school_announcements')
        .select('*')
        .eq('course_id', courseId)
        .eq('user_id', userId)
        .eq('is_removed_upstream', false)
        .order('posted_at', { ascending: false }),
      this.client
        .from('school_external_links')
        .select('*')
        .eq('course_id', courseId)
        .eq('user_id', userId)
        .eq('is_removed_upstream', false)
        .order('title', { ascending: true }),
      this.listAssignmentsForUser(userId, { courseId }),
      this.listLinkedGroupsForCourse(courseId, userId),
    ]);

    if (modRes.error) throw classifySupabaseError('Failed to load modules', modRes.error);
    if (itemRes.error) throw classifySupabaseError('Failed to load module items', itemRes.error);
    if (pageRes.error) throw classifySupabaseError('Failed to load course pages', pageRes.error);
    if (fileRes.error) throw classifySupabaseError('Failed to load course files', fileRes.error);
    if (annRes.error) throw classifySupabaseError('Failed to load announcements', annRes.error);
    if (linkRes.error) throw classifySupabaseError('Failed to load external links', linkRes.error);

    const itemsByModuleId = new Map<string, SchoolModuleItemRecord[]>();
    for (const rawItem of (itemRes.data ?? []) as Array<Record<string, unknown>>) {
      const mapped = mapModuleItem(rawItem);
      const list = itemsByModuleId.get(mapped.moduleId) ?? [];
      list.push(mapped);
      itemsByModuleId.set(mapped.moduleId, list);
    }

    const modules = ((modRes.data ?? []) as Array<Record<string, unknown>>).map((rawMod) => {
      const mod = mapModule(rawMod);
      return {
        ...mod,
        items: itemsByModuleId.get(mod.id) ?? [],
      };
    });

    return {
      course,
      modules,
      pages: ((pageRes.data ?? []) as Array<Record<string, unknown>>).map(mapPage),
      files: ((fileRes.data ?? []) as Array<Record<string, unknown>>).map(mapFile),
      announcements: ((annRes.data ?? []) as Array<Record<string, unknown>>).map(mapAnnouncement),
      externalLinks: ((linkRes.data ?? []) as Array<Record<string, unknown>>).map(mapExternalLink),
      assignments,
      linkedGroups,
    };
  }

  async getFileByIdForUser(fileId: string, userId: string): Promise<SchoolFileRecord | null> {
    const { data, error } = await this.client
      .from('school_files')
      .select('*')
      .eq('id', fileId)
      .eq('user_id', userId)
      .eq('is_removed_upstream', false)
      .maybeSingle();

    if (error) {
      throw classifySupabaseError('Failed to load School file record', error);
    }
    return data ? mapFile(data as Record<string, unknown>) : null;
  }

  async recordCourseVisit(input: {
    userId: string;
    courseId: string;
    visitedAt?: string;
  }): Promise<void> {
    await this.verifyOwnedCourse(input.courseId, input.userId);
    const { error } = await this.client.from('school_course_visits').upsert(
      {
        user_id: input.userId,
        course_id: input.courseId,
        last_visited_at: input.visitedAt ?? new Date().toISOString(),
      },
      { onConflict: 'user_id,course_id' }
    );
    if (error) {
      throw classifySupabaseError('Failed to record course visit', error);
    }
  }

  async listRecentlyVisitedCourses(
    userId: string,
    limit = 3
  ): Promise<SchoolRecentlyVisitedCourse[]> {
    const [{ data: visits, error: visitErr }, courses] = await Promise.all([
      this.client
        .from('school_course_visits')
        .select('course_id, last_visited_at')
        .eq('user_id', userId)
        .order('last_visited_at', { ascending: false })
        .limit(Math.max(1, limit * 2)),
      this.listCoursesForUser(userId),
    ]);

    if (visitErr) {
      throw classifySupabaseError('Failed to load recently visited courses', visitErr);
    }

    const courseMap = new Map(courses.map((c) => [c.id, c]));
    const result: SchoolRecentlyVisitedCourse[] = [];
    for (const v of visits ?? []) {
      const course = courseMap.get(String(v.course_id));
      if (!course) continue;
      result.push({
        course,
        lastVisitedAt: String(v.last_visited_at),
      });
      if (result.length >= limit) break;
    }
    return result;
  }

  async upsertAiAssignmentEstimate(input: {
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
  }): Promise<SchoolAssignmentEstimateRecord> {
    const existingAssign = await this.getAssignmentByIdForUser(input.assignmentId, input.userId);
    if (!existingAssign) {
      throw new SchoolNotFoundError('Assignment not found.');
    }

    const { data, error } = await this.client
      .from('school_assignment_estimates')
      .upsert(
        {
          assignment_id: input.assignmentId,
          user_id: input.userId,
          ai_difficulty: input.difficulty,
          ai_min_minutes: input.minMinutes,
          ai_max_minutes: input.maxMinutes,
          ai_assignment_type: input.assignmentType,
          ai_confidence: input.confidence,
          ai_reason: input.reason,
          ai_model: input.model,
          ai_estimation_version: input.estimationVersion,
          ai_estimated_at: input.estimatedAt ?? new Date().toISOString(),
        },
        { onConflict: 'assignment_id' }
      )
      .select('*')
      .single();

    if (error || !data) {
      throw classifySupabaseError('Failed to save AI assignment estimate', error);
    }
    return mapEstimate(data as Record<string, unknown>);
  }

  async upsertStudentEstimateOverride(input: {
    assignmentId: string;
    userId: string;
    difficulty: number;
    minMinutes: number;
    maxMinutes: number;
    overriddenAt?: string;
  }): Promise<SchoolAssignmentEstimateRecord> {
    const existingAssign = await this.getAssignmentByIdForUser(input.assignmentId, input.userId);
    if (!existingAssign) {
      throw new SchoolNotFoundError('Assignment not found.');
    }

    const { data, error } = await this.client
      .from('school_assignment_estimates')
      .upsert(
        {
          assignment_id: input.assignmentId,
          user_id: input.userId,
          student_difficulty: input.difficulty,
          student_min_minutes: input.minMinutes,
          student_max_minutes: input.maxMinutes,
          student_overridden_at: input.overriddenAt ?? new Date().toISOString(),
        },
        { onConflict: 'assignment_id' }
      )
      .select('*')
      .single();

    if (error || !data) {
      throw classifySupabaseError('Failed to save student estimate override', error);
    }
    return mapEstimate(data as Record<string, unknown>);
  }

  async clearStudentEstimateOverride(input: {
    assignmentId: string;
    userId: string;
  }): Promise<SchoolAssignmentEstimateRecord | null> {
    const { data, error } = await this.client
      .from('school_assignment_estimates')
      .update({
        student_difficulty: null,
        student_min_minutes: null,
        student_max_minutes: null,
        student_overridden_at: null,
      })
      .eq('assignment_id', input.assignmentId)
      .eq('user_id', input.userId)
      .select('*')
      .maybeSingle();

    if (error) {
      throw classifySupabaseError('Failed to clear student estimate override', error);
    }
    return data ? mapEstimate(data as Record<string, unknown>) : null;
  }

  async listLinkedGroupsForCourse(
    courseId: string,
    userId: string
  ): Promise<SchoolCourseNoteGroupLink[]> {
    const course = await this.getCourseByIdForUser(courseId, userId);
    if (!course) return [];

    const [{ data: linkRows, error: linkErr }, { data: groupRows, error: groupErr }] =
      await Promise.all([
        this.client
          .from('school_course_note_groups')
          .select('id, user_id, course_id, group_id, created_at')
          .eq('course_id', courseId)
          .eq('user_id', userId),
        this.client.from('groups').select('id, name').eq('user_id', userId),
      ]);

    if (linkErr) throw classifySupabaseError('Failed to list linked groups', linkErr);
    if (groupErr) throw classifySupabaseError('Failed to load study groups', groupErr);

    const groupNames = new Map(
      (groupRows ?? []).map((g) => [String(g.id), String(g.name)])
    );

    return (linkRows ?? [])
      .filter((l) => groupNames.has(String(l.group_id)))
      .map((l) => ({
        id: String(l.id),
        userId: String(l.user_id),
        courseId: course.id,
        courseName: course.name,
        courseCode: course.courseCode,
        groupId: String(l.group_id),
        groupName: groupNames.get(String(l.group_id))!,
        createdAt: String(l.created_at),
      }))
      .sort((a, b) => a.groupName.localeCompare(b.groupName));
  }

  async listAllCourseGroupLinksForUser(userId: string): Promise<SchoolCourseNoteGroupLink[]> {
    const [courses, { data: linkRows, error: linkErr }, { data: groupRows, error: groupErr }] =
      await Promise.all([
        this.listCoursesForUser(userId),
        this.client
          .from('school_course_note_groups')
          .select('id, user_id, course_id, group_id, created_at')
          .eq('user_id', userId),
        this.client.from('groups').select('id, name').eq('user_id', userId),
      ]);

    if (linkErr) throw classifySupabaseError('Failed to list course group links', linkErr);
    if (groupErr) throw classifySupabaseError('Failed to load study groups', groupErr);

    const courseMap = new Map(courses.map((c) => [c.id, c]));
    const groupMap = new Map((groupRows ?? []).map((g) => [String(g.id), String(g.name)]));

    return (linkRows ?? [])
      .filter((l) => courseMap.has(String(l.course_id)) && groupMap.has(String(l.group_id)))
      .map((l) => {
        const course = courseMap.get(String(l.course_id))!;
        const groupName = groupMap.get(String(l.group_id))!;
        return {
          id: String(l.id),
          userId: String(l.user_id),
          courseId: course.id,
          courseName: course.name,
          courseCode: course.courseCode,
          groupId: String(l.group_id),
          groupName,
          createdAt: String(l.created_at),
        };
      })
      .sort((a, b) => a.courseName.localeCompare(b.courseName) || a.groupName.localeCompare(b.groupName));
  }

  async linkCourseToGroup(input: {
    userId: string;
    courseId: string;
    groupId: string;
  }): Promise<SchoolCourseNoteGroupLink> {
    const course = await this.verifyOwnedCourse(input.courseId, input.userId);
    if (course.isRemovedUpstream) {
      throw new SchoolNotFoundError('Course not found.');
    }

    const { data: groupRow, error: groupErr } = await this.client
      .from('groups')
      .select('id, name')
      .eq('id', input.groupId)
      .eq('user_id', input.userId)
      .maybeSingle();

    if (groupErr) {
      throw classifySupabaseError('Failed to verify study group ownership', groupErr);
    }
    if (!groupRow) {
      throw new SchoolNotFoundError('Study group not found.');
    }

    const { data, error } = await this.client
      .from('school_course_note_groups')
      .upsert(
        {
          user_id: input.userId,
          course_id: input.courseId,
          group_id: input.groupId,
        },
        { onConflict: 'user_id,course_id,group_id' }
      )
      .select('id, user_id, course_id, group_id, created_at')
      .single();

    if (error || !data) {
      throw classifySupabaseError('Failed to link study group to course', error);
    }

    return {
      id: String(data.id),
      userId: String(data.user_id),
      courseId: course.id,
      courseName: course.name,
      courseCode: course.courseCode,
      groupId: String(groupRow.id),
      groupName: String(groupRow.name),
      createdAt: String(data.created_at),
    };
  }

  async unlinkCourseFromGroup(input: {
    userId: string;
    courseId: string;
    groupId: string;
  }): Promise<boolean> {
    const { data, error } = await this.client
      .from('school_course_note_groups')
      .delete()
      .eq('user_id', input.userId)
      .eq('course_id', input.courseId)
      .eq('group_id', input.groupId)
      .select('id');

    if (error) {
      throw classifySupabaseError('Failed to unlink study group from course', error);
    }
    return Array.isArray(data) && data.length > 0;
  }

  async purgeUserSchoolData(userId: string): Promise<void> {
    const tablesInOrder = [
      'school_course_note_groups',
      'school_course_visits',
      'school_assignment_estimates',
      'school_external_links',
      'school_announcements',
      'school_files',
      'school_pages',
      'school_module_items',
      'school_modules',
      'school_assignments',
      'school_courses',
      'lms_sync_runs',
      'lms_connections',
    ];

    for (const table of tablesInOrder) {
      const { error } = await this.client.from(table).delete().eq('user_id', userId);
      if (error) {
        throw classifySupabaseError(`Failed to purge ${table} during cleanup`, error);
      }
    }
  }
}
