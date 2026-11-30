-- 0005_admin_and_limits.sql
-- Admin credentials & sessions for the Admin Panel, plus resetting all note limits for ethsayy.

CREATE TABLE IF NOT EXISTS public.admin_credentials (
  username text PRIMARY KEY,
  password_hash text NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS public.admin_sessions (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  username text NOT NULL,
  token_hash text NOT NULL UNIQUE,
  expires_at timestamptz NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  last_seen_at timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS idx_admin_sessions_token_hash
  ON public.admin_sessions (token_hash);

CREATE INDEX IF NOT EXISTS idx_admin_sessions_expires_at
  ON public.admin_sessions (expires_at);

DROP TRIGGER IF EXISTS trg_admin_credentials_updated_at ON public.admin_credentials;
CREATE TRIGGER trg_admin_credentials_updated_at
  BEFORE UPDATE ON public.admin_credentials
  FOR EACH ROW EXECUTE FUNCTION public.set_updated_at();

ALTER TABLE public.admin_credentials ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.admin_sessions ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS deny_direct_anon_admin_credentials ON public.admin_credentials;
CREATE POLICY deny_direct_anon_admin_credentials ON public.admin_credentials
  FOR ALL TO anon USING (false) WITH CHECK (false);

DROP POLICY IF EXISTS deny_direct_authenticated_admin_credentials ON public.admin_credentials;
CREATE POLICY deny_direct_authenticated_admin_credentials ON public.admin_credentials
  FOR ALL TO authenticated USING (false) WITH CHECK (false);

DROP POLICY IF EXISTS deny_direct_anon_admin_sessions ON public.admin_sessions;
CREATE POLICY deny_direct_anon_admin_sessions ON public.admin_sessions
  FOR ALL TO anon USING (false) WITH CHECK (false);

DROP POLICY IF EXISTS deny_direct_authenticated_admin_sessions ON public.admin_sessions;
CREATE POLICY deny_direct_authenticated_admin_sessions ON public.admin_sessions
  FOR ALL TO authenticated USING (false) WITH CHECK (false);

-- Reset all note generation limits for user ethsayy
UPDATE public.generation_usage
SET status = 'released', note_id = NULL
WHERE user_id IN (SELECT id FROM public.users WHERE username = 'ethsayy')
  AND status IN ('reserved', 'succeeded');
