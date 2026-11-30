-- 0004_phase6_quizzes.sql
-- Phase 6: Independent atomic daily quiz quota, quiz usage tracking, and one-time ethsayy limit reset.

CREATE TABLE IF NOT EXISTS public.quiz_usage (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id uuid NOT NULL REFERENCES public.users(id) ON DELETE CASCADE,
  usage_date_utc date NOT NULL,
  idempotency_key text NOT NULL,
  status text NOT NULL CHECK (status IN ('reserved', 'succeeded', 'released')),
  quiz_id uuid REFERENCES public.quizzes(id) ON DELETE SET NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (user_id, usage_date_utc, idempotency_key)
);

CREATE INDEX IF NOT EXISTS idx_quiz_usage_user_date
  ON public.quiz_usage (user_id, usage_date_utc, status);

CREATE INDEX IF NOT EXISTS idx_quiz_usage_quiz_id
  ON public.quiz_usage (quiz_id);

ALTER TABLE public.quiz_usage ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS deny_direct_anon_quiz_usage ON public.quiz_usage;
CREATE POLICY deny_direct_anon_quiz_usage ON public.quiz_usage
  FOR ALL TO anon USING (false) WITH CHECK (false);

DROP POLICY IF EXISTS quiz_usage_owner_all ON public.quiz_usage;
CREATE POLICY quiz_usage_owner_all ON public.quiz_usage
  FOR ALL TO authenticated
  USING (auth.uid() = user_id) WITH CHECK (auth.uid() = user_id);

-- Atomic independent quiz quota reservation RPC serialized per (user_id, usage_date_utc).
CREATE OR REPLACE FUNCTION public.reserve_quiz_quota(
  p_user_id uuid,
  p_usage_date_utc date,
  p_idempotency_key text,
  p_daily_limit integer
)
RETURNS TABLE (
  outcome text,
  reservation_id uuid,
  existing_quiz_id uuid,
  used_count integer
)
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_existing public.quiz_usage%ROWTYPE;
  v_active_count integer;
  v_new_id uuid;
BEGIN
  PERFORM pg_advisory_xact_lock(hashtext('quiz:' || p_user_id::text || ':' || p_usage_date_utc::text));

  SELECT * INTO v_existing
  FROM public.quiz_usage
  WHERE user_id = p_user_id
    AND usage_date_utc = p_usage_date_utc
    AND idempotency_key = p_idempotency_key
  LIMIT 1;

  -- Stale reservations (>90s old) were orphaned by timeouts/crashes; exclude them from active count
  SELECT COUNT(*)::integer INTO v_active_count
  FROM public.quiz_usage
  WHERE user_id = p_user_id
    AND usage_date_utc = p_usage_date_utc
    AND (status = 'succeeded' OR (status = 'reserved' AND created_at >= (NOW() - INTERVAL '90 seconds')));

  IF v_existing.id IS NOT NULL THEN
    IF v_existing.status = 'succeeded' AND v_existing.quiz_id IS NOT NULL THEN
      RETURN QUERY SELECT 'replay'::text, v_existing.id, v_existing.quiz_id, v_active_count;
      RETURN;
    ELSIF v_existing.status = 'reserved' THEN
      IF v_existing.created_at < (NOW() - INTERVAL '90 seconds') THEN
        IF v_active_count >= p_daily_limit THEN
          RETURN QUERY SELECT 'exhausted'::text, NULL::uuid, NULL::uuid, v_active_count;
          RETURN;
        END IF;
        UPDATE public.quiz_usage
        SET status = 'reserved', created_at = NOW(), quiz_id = NULL
        WHERE id = v_existing.id;
        RETURN QUERY SELECT 'reserved'::text, v_existing.id, NULL::uuid, v_active_count + 1;
        RETURN;
      ELSE
        RETURN QUERY SELECT 'in_progress'::text, v_existing.id, NULL::uuid, v_active_count;
        RETURN;
      END IF;
    ELSIF v_existing.status = 'released' THEN
      IF v_active_count >= p_daily_limit THEN
        RETURN QUERY SELECT 'exhausted'::text, NULL::uuid, NULL::uuid, v_active_count;
        RETURN;
      END IF;
      UPDATE public.quiz_usage
      SET status = 'reserved', created_at = NOW(), quiz_id = NULL
      WHERE id = v_existing.id;
      RETURN QUERY SELECT 'reserved'::text, v_existing.id, NULL::uuid, v_active_count + 1;
      RETURN;
    END IF;
  END IF;

  IF v_active_count >= p_daily_limit THEN
    RETURN QUERY SELECT 'exhausted'::text, NULL::uuid, NULL::uuid, v_active_count;
    RETURN;
  END IF;

  INSERT INTO public.quiz_usage (user_id, usage_date_utc, idempotency_key, status)
  VALUES (p_user_id, p_usage_date_utc, p_idempotency_key, 'reserved')
  RETURNING id INTO v_new_id;

  RETURN QUERY SELECT 'reserved'::text, v_new_id, NULL::uuid, v_active_count + 1;
END;
$$;

REVOKE ALL ON FUNCTION public.reserve_quiz_quota(uuid, date, text, integer) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.reserve_quiz_quota(uuid, date, text, integer) TO service_role;

-- One-time reset of note generation limits for user ethsayy
UPDATE public.generation_usage
SET status = 'released', note_id = NULL
WHERE user_id IN (SELECT id FROM public.users WHERE username = 'ethsayy')
  AND status IN ('reserved', 'succeeded');
