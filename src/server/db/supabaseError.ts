export class DatabaseConfigurationError extends Error {
  readonly statusCode: number;

  constructor(message: string, statusCode = 503) {
    super(message);
    this.name = 'DatabaseConfigurationError';
    this.statusCode = statusCode;
  }
}

export function classifySupabaseError(
  context: string,
  err: { message?: string; code?: string; details?: string; hint?: string } | null | undefined
): Error {
  const rawMessage = err?.message ?? 'Unknown database error';
  const code = err?.code ?? '';
  const combined = `${code} ${rawMessage} ${err?.details ?? ''} ${err?.hint ?? ''}`;

  if (
    code === '42P01' ||
    code === 'PGRST205' ||
    code === 'PGRST202' ||
    /Could not find the (table|function)|relation .* does not exist|schema cache/i.test(combined)
  ) {
    return new DatabaseConfigurationError(
      'Database tables or RPC functions are missing in Supabase. Run supabase/migrations/0001_initial_schema.sql, 0002_builtin_reference_status.sql, and 0003_phase4_quota_and_notes.sql in your Supabase SQL Editor.',
      503
    );
  }

  if (
    /Invalid API key|No API key found|JWT|JWSInvalidSignature|PGRST301|invalid signature/i.test(
      combined
    )
  ) {
    return new DatabaseConfigurationError(
      'Supabase authentication failed. Verify SUPABASE_SERVICE_ROLE_KEY in Settings > Secrets.',
      503
    );
  }

  if (
    code === '42501' ||
    /row-level security policy|permission denied for (table|schema)/i.test(combined)
  ) {
    return new DatabaseConfigurationError(
      'Supabase permission denied by RLS. Ensure SUPABASE_SERVICE_ROLE_KEY is the service_role secret key, not the anon public key.',
      503
    );
  }

  if (
    /Invalid path specified in request URL|ENOTFOUND|ECONNREFUSED|fetch failed|Invalid URL/i.test(
      combined
    )
  ) {
    return new DatabaseConfigurationError(
      'Supabase URL is invalid or unreachable. Set SUPABASE_URL to your Project URL (https://<project-ref>.supabase.co).',
      503
    );
  }

  return new Error(`${context}: ${rawMessage}`);
}
