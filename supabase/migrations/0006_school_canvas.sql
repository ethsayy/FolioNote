-- 0006_school_canvas.sql
-- FolioNote 2.0 Phase 1: School / Canvas LMS integration schema.
-- Enforces UUID primary keys, strict ownership foreign keys to public.users(id)
-- and public.groups(id), updated_at triggers, and Row Level Security locking out anon access.

-- ---------------------------------------------------------------------------
-- 1. LMS Connections & Sync Audit Runs
-- ---------------------------------------------------------------------------

CREATE TABLE IF NOT EXISTS public.lms_connections (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id uuid NOT NULL REFERENCES public.users(id) ON DELETE CASCADE,
  provider text NOT NULL DEFAULT 'canvas' CHECK (provider IN ('canvas')),
  institution_origin text NOT NULL,
  credential_mode text NOT NULL CHECK (credential_mode IN ('manual_dev', 'oauth')),
  token_ciphertext text NOT NULL,
  token_iv text NOT NULL,
  token_auth_tag text NOT NULL,
  encryption_key_version text NOT NULL DEFAULT 'v1',
  connection_status text NOT NULL DEFAULT 'connected'
    CHECK (connection_status IN ('connected', 'needs_attention', 'disconnected')),
  canvas_user_display_name text,
  ai_estimates_enabled boolean NOT NULL DEFAULT true,
  ai_disclosure_acknowledged_at timestamptz,
  last_sync_started_at timestamptz,
  last_sync_completed_at timestamptz,
  last_sync_status text NOT NULL DEFAULT 'idle'
    CHECK (last_sync_status IN ('idle', 'running', 'succeeded', 'partial', 'failed')),
  last_sync_error_code text,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (user_id, provider)
);

CREATE INDEX IF NOT EXISTS idx_lms_connections_user_id ON public.lms_connections (user_id);

CREATE TABLE IF NOT EXISTS public.lms_sync_runs (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  connection_id uuid NOT NULL REFERENCES public.lms_connections(id) ON DELETE CASCADE,
  user_id uuid NOT NULL REFERENCES public.users(id) ON DELETE CASCADE,
  status text NOT NULL CHECK (status IN ('running', 'succeeded', 'partial', 'failed')),
  started_at timestamptz NOT NULL DEFAULT now(),
  completed_at timestamptz,
  resource_results_json jsonb NOT NULL DEFAULT '{}'::jsonb,
  safe_error_summary text,
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS idx_lms_sync_runs_connection_id ON public.lms_sync_runs (connection_id, started_at DESC);
CREATE INDEX IF NOT EXISTS idx_lms_sync_runs_user_id ON public.lms_sync_runs (user_id);

-- ---------------------------------------------------------------------------
-- 2. Canonical School Resources
-- ---------------------------------------------------------------------------

CREATE TABLE IF NOT EXISTS public.school_courses (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  connection_id uuid NOT NULL REFERENCES public.lms_connections(id) ON DELETE CASCADE,
  user_id uuid NOT NULL REFERENCES public.users(id) ON DELETE CASCADE,
  canvas_id text NOT NULL,
  name text NOT NULL,
  course_code text,
  term_name text,
  section_name text,
  workflow_state text NOT NULL DEFAULT 'available',
  time_zone text,
  course_color text,
  course_image_url text,
  syllabus_html_sanitized text,
  source_url text,
  provider_data_json jsonb NOT NULL DEFAULT '{}'::jsonb,
  is_removed_upstream boolean NOT NULL DEFAULT false,
  last_synced_at timestamptz NOT NULL DEFAULT now(),
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (connection_id, canvas_id)
);

CREATE INDEX IF NOT EXISTS idx_school_courses_user_id ON public.school_courses (user_id);
CREATE INDEX IF NOT EXISTS idx_school_courses_connection_id ON public.school_courses (connection_id);

CREATE TABLE IF NOT EXISTS public.school_assignments (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  connection_id uuid NOT NULL REFERENCES public.lms_connections(id) ON DELETE CASCADE,
  course_id uuid NOT NULL REFERENCES public.school_courses(id) ON DELETE CASCADE,
  user_id uuid NOT NULL REFERENCES public.users(id) ON DELETE CASCADE,
  canvas_id text NOT NULL,
  course_canvas_id text NOT NULL,
  title text NOT NULL,
  description_html_sanitized text,
  description_excerpt text,
  due_at timestamptz,
  due_at_raw text,
  assignment_type text NOT NULL DEFAULT 'unspecified',
  submission_state text NOT NULL DEFAULT 'unsubmitted',
  is_completed boolean NOT NULL DEFAULT false,
  points_possible numeric(8, 2),
  source_url text,
  provider_data_json jsonb NOT NULL DEFAULT '{}'::jsonb,
  is_removed_upstream boolean NOT NULL DEFAULT false,
  last_synced_at timestamptz NOT NULL DEFAULT now(),
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (connection_id, canvas_id)
);

CREATE INDEX IF NOT EXISTS idx_school_assignments_user_id ON public.school_assignments (user_id);
CREATE INDEX IF NOT EXISTS idx_school_assignments_course_id ON public.school_assignments (course_id);
CREATE INDEX IF NOT EXISTS idx_school_assignments_due_at ON public.school_assignments (user_id, is_completed, due_at);

CREATE TABLE IF NOT EXISTS public.school_modules (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  connection_id uuid NOT NULL REFERENCES public.lms_connections(id) ON DELETE CASCADE,
  course_id uuid NOT NULL REFERENCES public.school_courses(id) ON DELETE CASCADE,
  user_id uuid NOT NULL REFERENCES public.users(id) ON DELETE CASCADE,
  canvas_id text NOT NULL,
  course_canvas_id text NOT NULL,
  position integer NOT NULL DEFAULT 0,
  name text NOT NULL,
  workflow_state text,
  items_count integer NOT NULL DEFAULT 0,
  source_url text,
  provider_data_json jsonb NOT NULL DEFAULT '{}'::jsonb,
  is_removed_upstream boolean NOT NULL DEFAULT false,
  last_synced_at timestamptz NOT NULL DEFAULT now(),
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (connection_id, canvas_id)
);

CREATE INDEX IF NOT EXISTS idx_school_modules_user_course ON public.school_modules (user_id, course_id, position);

CREATE TABLE IF NOT EXISTS public.school_module_items (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  connection_id uuid NOT NULL REFERENCES public.lms_connections(id) ON DELETE CASCADE,
  course_id uuid NOT NULL REFERENCES public.school_courses(id) ON DELETE CASCADE,
  module_id uuid NOT NULL REFERENCES public.school_modules(id) ON DELETE CASCADE,
  user_id uuid NOT NULL REFERENCES public.users(id) ON DELETE CASCADE,
  canvas_id text NOT NULL,
  course_canvas_id text NOT NULL,
  module_canvas_id text NOT NULL,
  position integer NOT NULL DEFAULT 0,
  title text NOT NULL,
  item_type text NOT NULL,
  content_canvas_id text,
  page_url_slug text,
  external_url text,
  source_url text,
  provider_data_json jsonb NOT NULL DEFAULT '{}'::jsonb,
  is_removed_upstream boolean NOT NULL DEFAULT false,
  last_synced_at timestamptz NOT NULL DEFAULT now(),
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (connection_id, module_canvas_id, canvas_id)
);

CREATE INDEX IF NOT EXISTS idx_school_module_items_user_module ON public.school_module_items (user_id, module_id, position);

CREATE TABLE IF NOT EXISTS public.school_pages (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  connection_id uuid NOT NULL REFERENCES public.lms_connections(id) ON DELETE CASCADE,
  course_id uuid NOT NULL REFERENCES public.school_courses(id) ON DELETE CASCADE,
  user_id uuid NOT NULL REFERENCES public.users(id) ON DELETE CASCADE,
  canvas_id text NOT NULL,
  course_canvas_id text NOT NULL,
  url_slug text NOT NULL,
  title text NOT NULL,
  body_html_sanitized text,
  updated_at_lms timestamptz,
  source_url text,
  provider_data_json jsonb NOT NULL DEFAULT '{}'::jsonb,
  is_removed_upstream boolean NOT NULL DEFAULT false,
  last_synced_at timestamptz NOT NULL DEFAULT now(),
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (connection_id, course_canvas_id, canvas_id)
);

CREATE INDEX IF NOT EXISTS idx_school_pages_user_course ON public.school_pages (user_id, course_id);

CREATE TABLE IF NOT EXISTS public.school_files (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  connection_id uuid NOT NULL REFERENCES public.lms_connections(id) ON DELETE CASCADE,
  course_id uuid NOT NULL REFERENCES public.school_courses(id) ON DELETE CASCADE,
  user_id uuid NOT NULL REFERENCES public.users(id) ON DELETE CASCADE,
  canvas_id text NOT NULL,
  course_canvas_id text NOT NULL,
  display_name text NOT NULL,
  content_type text,
  size_bytes bigint CHECK (size_bytes IS NULL OR size_bytes >= 0),
  folder_path text,
  access_state text NOT NULL DEFAULT 'available'
    CHECK (access_state IN ('available', 'locked', 'hidden', 'restricted')),
  updated_at_lms timestamptz,
  source_url text,
  provider_data_json jsonb NOT NULL DEFAULT '{}'::jsonb,
  is_removed_upstream boolean NOT NULL DEFAULT false,
  last_synced_at timestamptz NOT NULL DEFAULT now(),
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (connection_id, canvas_id)
);

CREATE INDEX IF NOT EXISTS idx_school_files_user_course ON public.school_files (user_id, course_id);

CREATE TABLE IF NOT EXISTS public.school_announcements (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  connection_id uuid NOT NULL REFERENCES public.lms_connections(id) ON DELETE CASCADE,
  course_id uuid NOT NULL REFERENCES public.school_courses(id) ON DELETE CASCADE,
  user_id uuid NOT NULL REFERENCES public.users(id) ON DELETE CASCADE,
  canvas_id text NOT NULL,
  course_canvas_id text NOT NULL,
  title text NOT NULL,
  body_html_sanitized text,
  body_excerpt text,
  posted_at timestamptz,
  source_url text,
  provider_data_json jsonb NOT NULL DEFAULT '{}'::jsonb,
  is_removed_upstream boolean NOT NULL DEFAULT false,
  last_synced_at timestamptz NOT NULL DEFAULT now(),
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (connection_id, canvas_id)
);

CREATE INDEX IF NOT EXISTS idx_school_announcements_user_course ON public.school_announcements (user_id, course_id, posted_at DESC);

CREATE TABLE IF NOT EXISTS public.school_external_links (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  connection_id uuid NOT NULL REFERENCES public.lms_connections(id) ON DELETE CASCADE,
  course_id uuid NOT NULL REFERENCES public.school_courses(id) ON DELETE CASCADE,
  user_id uuid NOT NULL REFERENCES public.users(id) ON DELETE CASCADE,
  canvas_id text NOT NULL,
  course_canvas_id text NOT NULL,
  title text NOT NULL,
  destination_url text NOT NULL,
  origin_kind text NOT NULL,
  source_url text,
  provider_data_json jsonb NOT NULL DEFAULT '{}'::jsonb,
  is_removed_upstream boolean NOT NULL DEFAULT false,
  last_synced_at timestamptz NOT NULL DEFAULT now(),
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (connection_id, course_canvas_id, canvas_id)
);

CREATE INDEX IF NOT EXISTS idx_school_external_links_user_course ON public.school_external_links (user_id, course_id);

-- ---------------------------------------------------------------------------
-- 3. Course Visits, Notes Group Linking, and Assignment Estimates
-- ---------------------------------------------------------------------------

CREATE TABLE IF NOT EXISTS public.school_course_visits (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id uuid NOT NULL REFERENCES public.users(id) ON DELETE CASCADE,
  course_id uuid NOT NULL REFERENCES public.school_courses(id) ON DELETE CASCADE,
  last_visited_at timestamptz NOT NULL DEFAULT now(),
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (user_id, course_id)
);

CREATE INDEX IF NOT EXISTS idx_school_course_visits_user_recent ON public.school_course_visits (user_id, last_visited_at DESC);

CREATE TABLE IF NOT EXISTS public.school_course_note_groups (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id uuid NOT NULL REFERENCES public.users(id) ON DELETE CASCADE,
  course_id uuid NOT NULL REFERENCES public.school_courses(id) ON DELETE CASCADE,
  group_id uuid NOT NULL REFERENCES public.groups(id) ON DELETE CASCADE,
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (user_id, course_id, group_id)
);

CREATE INDEX IF NOT EXISTS idx_school_course_note_groups_user_course ON public.school_course_note_groups (user_id, course_id);
CREATE INDEX IF NOT EXISTS idx_school_course_note_groups_user_group ON public.school_course_note_groups (user_id, group_id);

CREATE TABLE IF NOT EXISTS public.school_assignment_estimates (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  assignment_id uuid NOT NULL UNIQUE REFERENCES public.school_assignments(id) ON DELETE CASCADE,
  user_id uuid NOT NULL REFERENCES public.users(id) ON DELETE CASCADE,
  ai_difficulty integer CHECK (ai_difficulty IS NULL OR ai_difficulty BETWEEN 1 AND 5),
  ai_min_minutes integer CHECK (ai_min_minutes IS NULL OR ai_min_minutes >= 1),
  ai_max_minutes integer CHECK (ai_max_minutes IS NULL OR ai_max_minutes >= 1),
  ai_assignment_type text,
  ai_confidence text CHECK (ai_confidence IS NULL OR ai_confidence IN ('low', 'medium', 'high')),
  ai_reason text,
  ai_model text,
  ai_estimation_version text,
  ai_estimated_at timestamptz,
  student_difficulty integer CHECK (student_difficulty IS NULL OR student_difficulty BETWEEN 1 AND 5),
  student_min_minutes integer CHECK (student_min_minutes IS NULL OR student_min_minutes >= 1),
  student_max_minutes integer CHECK (student_max_minutes IS NULL OR student_max_minutes >= 1),
  student_overridden_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS idx_school_assignment_estimates_user_id ON public.school_assignment_estimates (user_id);

-- ---------------------------------------------------------------------------
-- 4. Updated-at Triggers
-- ---------------------------------------------------------------------------

DO $$
DECLARE
  tbl text;
BEGIN
  FOREACH tbl IN ARRAY ARRAY[
    'lms_connections',
    'school_courses',
    'school_assignments',
    'school_modules',
    'school_module_items',
    'school_pages',
    'school_files',
    'school_announcements',
    'school_external_links',
    'school_course_visits',
    'school_assignment_estimates'
  ]
  LOOP
    EXECUTE format('DROP TRIGGER IF EXISTS trg_%I_updated_at ON public.%I', tbl, tbl);
    EXECUTE format(
      'CREATE TRIGGER trg_%I_updated_at BEFORE UPDATE ON public.%I FOR EACH ROW EXECUTE FUNCTION public.set_updated_at()',
      tbl,
      tbl
    );
  END LOOP;
END $$;

-- ---------------------------------------------------------------------------
-- 5. Row Level Security (RLS)
-- ---------------------------------------------------------------------------

DO $$
DECLARE
  tbl text;
BEGIN
  FOREACH tbl IN ARRAY ARRAY[
    'lms_connections',
    'lms_sync_runs',
    'school_courses',
    'school_assignments',
    'school_modules',
    'school_module_items',
    'school_pages',
    'school_files',
    'school_announcements',
    'school_external_links',
    'school_course_visits',
    'school_course_note_groups',
    'school_assignment_estimates'
  ]
  LOOP
    EXECUTE format('ALTER TABLE public.%I ENABLE ROW LEVEL SECURITY', tbl);
    EXECUTE format('DROP POLICY IF EXISTS deny_direct_anon_%I ON public.%I', tbl, tbl);
    EXECUTE format(
      'CREATE POLICY deny_direct_anon_%I ON public.%I FOR ALL TO anon USING (false) WITH CHECK (false)',
      tbl,
      tbl
    );
    EXECUTE format('DROP POLICY IF EXISTS %I_owner_all ON public.%I', tbl, tbl);
    EXECUTE format(
      'CREATE POLICY %I_owner_all ON public.%I FOR ALL TO authenticated USING (auth.uid() = user_id) WITH CHECK (auth.uid() = user_id)',
      tbl,
      tbl
    );
  END LOOP;
END $$;
