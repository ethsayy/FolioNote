-- 0001_initial_schema.sql
-- Versioned schema for FolioNote (AI Study Notes & Quiz Platform)
-- Enforces UUID primary keys, foreign-key ownership isolation, RLS on all tables,
-- and private Supabase Storage buckets.

CREATE EXTENSION IF NOT EXISTS pgcrypto;

-- ---------------------------------------------------------------------------
-- 1. Core Identity, Sessions, and Preferences
-- ---------------------------------------------------------------------------

CREATE TABLE IF NOT EXISTS public.users (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  username text NOT NULL UNIQUE,
  password_hash text NOT NULL,
  recovery_key_hash text NOT NULL,
  deletion_status text NOT NULL DEFAULT 'active' CHECK (deletion_status IN ('active', 'pending_deletion')),
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS idx_users_username ON public.users (username);

CREATE TABLE IF NOT EXISTS public.sessions (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id uuid NOT NULL REFERENCES public.users(id) ON DELETE CASCADE,
  token_hash text NOT NULL UNIQUE,
  expires_at timestamptz NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  last_seen_at timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS idx_sessions_user_id ON public.sessions (user_id);
CREATE INDEX IF NOT EXISTS idx_sessions_token_hash ON public.sessions (token_hash);
CREATE INDEX IF NOT EXISTS idx_sessions_expires_at ON public.sessions (expires_at);

CREATE TABLE IF NOT EXISTS public.profiles (
  user_id uuid PRIMARY KEY REFERENCES public.users(id) ON DELETE CASCADE,
  theme text NOT NULL DEFAULT 'light' CHECK (theme IN ('light', 'dark')),
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);

-- ---------------------------------------------------------------------------
-- 2. Study Groups & Formatting Profiles
-- ---------------------------------------------------------------------------

CREATE TABLE IF NOT EXISTS public.groups (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id uuid NOT NULL REFERENCES public.users(id) ON DELETE CASCADE,
  name text NOT NULL,
  normalized_name text NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (user_id, normalized_name)
);

CREATE INDEX IF NOT EXISTS idx_groups_user_id ON public.groups (user_id);

CREATE TABLE IF NOT EXISTS public.formatting_profiles (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id uuid REFERENCES public.users(id) ON DELETE CASCADE,
  name text NOT NULL,
  profile_json jsonb NOT NULL,
  is_builtin boolean NOT NULL DEFAULT false,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  CHECK (is_builtin = true OR user_id IS NOT NULL)
);

CREATE INDEX IF NOT EXISTS idx_formatting_profiles_user_id ON public.formatting_profiles (user_id);

CREATE TABLE IF NOT EXISTS public.formatting_files (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  profile_id uuid NOT NULL REFERENCES public.formatting_profiles(id) ON DELETE CASCADE,
  user_id uuid NOT NULL REFERENCES public.users(id) ON DELETE CASCADE,
  storage_path text NOT NULL,
  original_name text NOT NULL,
  mime_type text NOT NULL,
  size_bytes bigint NOT NULL CHECK (size_bytes >= 0),
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS idx_formatting_files_profile_id ON public.formatting_files (profile_id);
CREATE INDEX IF NOT EXISTS idx_formatting_files_user_id ON public.formatting_files (user_id);

-- ---------------------------------------------------------------------------
-- 3. Source Uploads, Notes, and Daily Quota Tracking
-- ---------------------------------------------------------------------------

CREATE TABLE IF NOT EXISTS public.uploads (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id uuid NOT NULL REFERENCES public.users(id) ON DELETE CASCADE,
  storage_path text NOT NULL,
  original_name text NOT NULL,
  mime_type text NOT NULL,
  size_bytes bigint NOT NULL CHECK (size_bytes >= 0),
  processing_status text NOT NULL DEFAULT 'uploaded' CHECK (processing_status IN ('uploaded', 'parsed', 'failed', 'deleted')),
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS idx_uploads_user_id ON public.uploads (user_id);

CREATE TABLE IF NOT EXISTS public.notes (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id uuid NOT NULL REFERENCES public.users(id) ON DELETE CASCADE,
  group_id uuid REFERENCES public.groups(id) ON DELETE SET NULL,
  title text NOT NULL,
  subject text,
  editor_json jsonb NOT NULL,
  source_refs_json jsonb NOT NULL DEFAULT '[]'::jsonb,
  formatting_profile_id uuid REFERENCES public.formatting_profiles(id) ON DELETE SET NULL,
  docx_storage_path text,
  revision integer NOT NULL DEFAULT 1 CHECK (revision >= 1),
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS idx_notes_user_id ON public.notes (user_id);
CREATE INDEX IF NOT EXISTS idx_notes_group_id ON public.notes (group_id);
CREATE INDEX IF NOT EXISTS idx_notes_updated_at ON public.notes (user_id, updated_at DESC);

CREATE TABLE IF NOT EXISTS public.generation_usage (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id uuid NOT NULL REFERENCES public.users(id) ON DELETE CASCADE,
  usage_date_utc date NOT NULL,
  idempotency_key text NOT NULL,
  status text NOT NULL CHECK (status IN ('reserved', 'succeeded', 'released')),
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (user_id, usage_date_utc, idempotency_key)
);

CREATE INDEX IF NOT EXISTS idx_generation_usage_user_date ON public.generation_usage (user_id, usage_date_utc, status);

-- ---------------------------------------------------------------------------
-- 4. Quizzes & Attempts
-- ---------------------------------------------------------------------------

CREATE TABLE IF NOT EXISTS public.quizzes (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id uuid NOT NULL REFERENCES public.users(id) ON DELETE CASCADE,
  title text NOT NULL,
  question_count integer NOT NULL CHECK (question_count BETWEEN 5 AND 50),
  question_types text[] NOT NULL,
  questions_json jsonb NOT NULL,
  source_note_ids uuid[] NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS idx_quizzes_user_id ON public.quizzes (user_id);

CREATE TABLE IF NOT EXISTS public.quiz_attempts (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  quiz_id uuid NOT NULL REFERENCES public.quizzes(id) ON DELETE CASCADE,
  user_id uuid NOT NULL REFERENCES public.users(id) ON DELETE CASCADE,
  answers_json jsonb NOT NULL,
  score numeric(5, 2) NOT NULL CHECK (score >= 0),
  submitted_at timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS idx_quiz_attempts_quiz_id ON public.quiz_attempts (quiz_id);
CREATE INDEX IF NOT EXISTS idx_quiz_attempts_user_id ON public.quiz_attempts (user_id);

-- ---------------------------------------------------------------------------
-- 5. Updated-at Trigger
-- ---------------------------------------------------------------------------

CREATE OR REPLACE FUNCTION public.set_updated_at()
RETURNS trigger
LANGUAGE plpgsql
AS $$
BEGIN
  NEW.updated_at = now();
  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS trg_users_updated_at ON public.users;
CREATE TRIGGER trg_users_updated_at
  BEFORE UPDATE ON public.users
  FOR EACH ROW EXECUTE FUNCTION public.set_updated_at();

DROP TRIGGER IF EXISTS trg_profiles_updated_at ON public.profiles;
CREATE TRIGGER trg_profiles_updated_at
  BEFORE UPDATE ON public.profiles
  FOR EACH ROW EXECUTE FUNCTION public.set_updated_at();

DROP TRIGGER IF EXISTS trg_groups_updated_at ON public.groups;
CREATE TRIGGER trg_groups_updated_at
  BEFORE UPDATE ON public.groups
  FOR EACH ROW EXECUTE FUNCTION public.set_updated_at();

DROP TRIGGER IF EXISTS trg_formatting_profiles_updated_at ON public.formatting_profiles;
CREATE TRIGGER trg_formatting_profiles_updated_at
  BEFORE UPDATE ON public.formatting_profiles
  FOR EACH ROW EXECUTE FUNCTION public.set_updated_at();

DROP TRIGGER IF EXISTS trg_notes_updated_at ON public.notes;
CREATE TRIGGER trg_notes_updated_at
  BEFORE UPDATE ON public.notes
  FOR EACH ROW EXECUTE FUNCTION public.set_updated_at();

-- ---------------------------------------------------------------------------
-- 6. Row Level Security (RLS)
--    All tables lock down anon/public access. Server API handlers authenticate
--    HttpOnly sessions and scope every query strictly to session.userId.
-- ---------------------------------------------------------------------------

ALTER TABLE public.users ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.sessions ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.profiles ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.groups ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.formatting_profiles ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.formatting_files ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.uploads ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.notes ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.generation_usage ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.quizzes ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.quiz_attempts ENABLE ROW LEVEL SECURITY;

-- Explicitly block direct anon/authenticated PostgREST access unless using
-- service_role on the server, ensuring password/session hashes and user data
-- cannot be queried directly from browser clients.
DO $$
DECLARE
  tbl text;
BEGIN
  FOREACH tbl IN ARRAY ARRAY[
    'users',
    'sessions',
    'profiles',
    'groups',
    'formatting_profiles',
    'formatting_files',
    'uploads',
    'notes',
    'generation_usage',
    'quizzes',
    'quiz_attempts'
  ]
  LOOP
    EXECUTE format('DROP POLICY IF EXISTS deny_direct_anon_%I ON public.%I', tbl, tbl);
    EXECUTE format('CREATE POLICY deny_direct_anon_%I ON public.%I FOR ALL TO anon USING (false) WITH CHECK (false)', tbl, tbl);
  END LOOP;
END $$;

-- Owner-scoped policies for authenticated role (defense-in-depth if JWT auth is used)
DROP POLICY IF EXISTS users_owner_select ON public.users;
CREATE POLICY users_owner_select ON public.users FOR SELECT TO authenticated USING (auth.uid() = id);

DROP POLICY IF EXISTS profiles_owner_all ON public.profiles;
CREATE POLICY profiles_owner_all ON public.profiles FOR ALL TO authenticated
  USING (auth.uid() = user_id) WITH CHECK (auth.uid() = user_id);

DROP POLICY IF EXISTS groups_owner_all ON public.groups;
CREATE POLICY groups_owner_all ON public.groups FOR ALL TO authenticated
  USING (auth.uid() = user_id) WITH CHECK (auth.uid() = user_id);

DROP POLICY IF EXISTS formatting_profiles_owner_all ON public.formatting_profiles;
CREATE POLICY formatting_profiles_owner_all ON public.formatting_profiles FOR ALL TO authenticated
  USING (is_builtin = true OR auth.uid() = user_id) WITH CHECK (auth.uid() = user_id AND is_builtin = false);

DROP POLICY IF EXISTS formatting_files_owner_all ON public.formatting_files;
CREATE POLICY formatting_files_owner_all ON public.formatting_files FOR ALL TO authenticated
  USING (auth.uid() = user_id) WITH CHECK (auth.uid() = user_id);

DROP POLICY IF EXISTS uploads_owner_all ON public.uploads;
CREATE POLICY uploads_owner_all ON public.uploads FOR ALL TO authenticated
  USING (auth.uid() = user_id) WITH CHECK (auth.uid() = user_id);

DROP POLICY IF EXISTS notes_owner_all ON public.notes;
CREATE POLICY notes_owner_all ON public.notes FOR ALL TO authenticated
  USING (auth.uid() = user_id) WITH CHECK (auth.uid() = user_id);

DROP POLICY IF EXISTS generation_usage_owner_all ON public.generation_usage;
CREATE POLICY generation_usage_owner_all ON public.generation_usage FOR ALL TO authenticated
  USING (auth.uid() = user_id) WITH CHECK (auth.uid() = user_id);

DROP POLICY IF EXISTS quizzes_owner_all ON public.quizzes;
CREATE POLICY quizzes_owner_all ON public.quizzes FOR ALL TO authenticated
  USING (auth.uid() = user_id) WITH CHECK (auth.uid() = user_id);

DROP POLICY IF EXISTS quiz_attempts_owner_all ON public.quiz_attempts;
CREATE POLICY quiz_attempts_owner_all ON public.quiz_attempts FOR ALL TO authenticated
  USING (auth.uid() = user_id) WITH CHECK (auth.uid() = user_id);

-- ---------------------------------------------------------------------------
-- 7. Private Supabase Storage Buckets
-- ---------------------------------------------------------------------------

INSERT INTO storage.buckets (id, name, public)
VALUES
  ('source-uploads', 'source-uploads', false),
  ('note-exports', 'note-exports', false),
  ('formatting-references', 'formatting-references', false)
ON CONFLICT (id) DO UPDATE SET public = false;

DROP POLICY IF EXISTS deny_public_storage_reads ON storage.objects;
CREATE POLICY deny_public_storage_reads ON storage.objects
  FOR ALL TO anon USING (false) WITH CHECK (false);
