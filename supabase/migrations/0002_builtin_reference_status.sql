-- 0002_builtin_reference_status.sql
-- Adds metadata column on formatting_profiles for built-in reference import status
-- and adds a default translation preference column for future note generation defaults.

ALTER TABLE public.formatting_profiles
  ADD COLUMN IF NOT EXISTS reference_statuses_json jsonb DEFAULT '[]'::jsonb;

ALTER TABLE public.notes
  ADD COLUMN IF NOT EXISTS translate_to_english boolean NOT NULL DEFAULT false;
