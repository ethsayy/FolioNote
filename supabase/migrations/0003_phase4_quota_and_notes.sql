-- 0003_phase4_quota_and_notes.sql
-- Phase 4: Atomic daily generation quota RPC, idempotency note linkage, and DOCX export tracking.

ALTER TABLE public.notes
  ADD COLUMN IF NOT EXISTS formatting_profile_name text NOT NULL DEFAULT 'Default Study Notes',
  ADD COLUMN IF NOT EXISTS study_note_json jsonb,
  ADD COLUMN IF NOT EXISTS translated_to_english boolean NOT NULL DEFAULT false,
  ADD COLUMN IF NOT EXISTS docx_export_status text NOT NULL DEFAULT 'pending'
    CHECK (docx_export_status IN ('pending', 'ready', 'failed')),
  ADD COLUMN IF NOT EXISTS docx_export_error text;

ALTER TABLE public.generation_usage
  ADD COLUMN IF NOT EXISTS note_id uuid REFERENCES public.notes(id) ON DELETE SET NULL;

CREATE INDEX IF NOT EXISTS idx_generation_usage_note_id
  ON public.generation_usage (note_id);

-- Atomic quota reservation RPC serialized per (user_id, usage_date_utc).
-- Returns:
--   outcome: 'reserved' | 'replay' | 'in_progress' | 'exhausted'
--   reservation_id: uuid (when reserved or replay/in_progress)
--   existing_note_id: uuid (when replay)
--   used_count: integer
CREATE OR REPLACE FUNCTION public.reserve_generation_quota(
  p_user_id uuid,
  p_usage_date_utc date,
  p_idempotency_key text,
  p_daily_limit integer
)
RETURNS TABLE (
  outcome text,
  reservation_id uuid,
  existing_note_id uuid,
  used_count integer
)
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_existing public.generation_usage%ROWTYPE;
  v_active_count integer;
  v_new_id uuid;
BEGIN
  PERFORM pg_advisory_xact_lock(hashtext(p_user_id::text || ':' || p_usage_date_utc::text));

  SELECT * INTO v_existing
  FROM public.generation_usage
  WHERE user_id = p_user_id
    AND usage_date_utc = p_usage_date_utc
    AND idempotency_key = p_idempotency_key
  LIMIT 1;

  SELECT COUNT(*)::integer INTO v_active_count
  FROM public.generation_usage
  WHERE user_id = p_user_id
    AND usage_date_utc = p_usage_date_utc
    AND status IN ('reserved', 'succeeded');

  IF FOUND THEN
    IF v_existing.status = 'succeeded' AND v_existing.note_id IS NOT NULL THEN
      RETURN QUERY SELECT 'replay'::text, v_existing.id, v_existing.note_id, v_active_count;
      RETURN;
    ELSIF v_existing.status = 'reserved' THEN
      RETURN QUERY SELECT 'in_progress'::text, v_existing.id, NULL::uuid, v_active_count;
      RETURN;
    ELSIF v_existing.status = 'released' THEN
      IF v_active_count >= p_daily_limit THEN
        RETURN QUERY SELECT 'exhausted'::text, NULL::uuid, NULL::uuid, v_active_count;
        RETURN;
      END IF;
      UPDATE public.generation_usage
      SET status = 'reserved', note_id = NULL
      WHERE id = v_existing.id;
      RETURN QUERY SELECT 'reserved'::text, v_existing.id, NULL::uuid, v_active_count + 1;
      RETURN;
    END IF;
  END IF;

  IF v_active_count >= p_daily_limit THEN
    RETURN QUERY SELECT 'exhausted'::text, NULL::uuid, NULL::uuid, v_active_count;
    RETURN;
  END IF;

  INSERT INTO public.generation_usage (user_id, usage_date_utc, idempotency_key, status)
  VALUES (p_user_id, p_usage_date_utc, p_idempotency_key, 'reserved')
  RETURNING id INTO v_new_id;

  RETURN QUERY SELECT 'reserved'::text, v_new_id, NULL::uuid, v_active_count + 1;
END;
$$;

REVOKE ALL ON FUNCTION public.reserve_generation_quota(uuid, date, text, integer) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.reserve_generation_quota(uuid, date, text, integer) TO service_role;
