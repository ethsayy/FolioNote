import 'dotenv/config';
import { z } from 'zod';

function emptyToUndefined(value: unknown): unknown {
  if (typeof value === 'string' && value.trim() === '') {
    return undefined;
  }
  return value;
}

function normalizeNodeEnvInput(value: unknown): unknown {
  if (typeof value !== 'string') return value;
  const cleaned = value.trim().toLowerCase();
  if (!cleaned) return undefined;
  if (cleaned === 'development' || cleaned === 'production' || cleaned === 'test') {
    return cleaned;
  }
  return 'production';
}

const envSchema = z.object({
  NODE_ENV: z.preprocess(
    normalizeNodeEnvInput,
    z.enum(['development', 'production', 'test']).default('development')
  ),
  PORT: z.preprocess(emptyToUndefined, z.coerce.number().int().positive().default(3000)),
  APP_URL: z.string().optional().default(''),
  GEMINI_API_KEY: z.string().optional().default(''),
  GEMINI_MODEL: z.preprocess(
    emptyToUndefined,
    z.string().min(1).default('gemini-3.1-flash-lite')
  ),
  SUPABASE_URL: z.string().optional().default(''),
  SUPABASE_ANON_KEY: z.string().optional().default(''),
  SUPABASE_SERVICE_ROLE_KEY: z.string().optional().default(''),
  DAILY_NOTE_QUOTA: z.preprocess(
    emptyToUndefined,
    z.coerce.number().int().min(1).max(100).default(6)
  ),
  DAILY_QUIZ_QUOTA: z.preprocess(
    emptyToUndefined,
    z.coerce.number().int().min(1).max(200).default(20)
  ),
  SESSION_TTL_DAYS: z.preprocess(
    emptyToUndefined,
    z.coerce.number().int().min(1).max(60).default(14)
  ),
  ADMIN_USERNAME: z.string().optional().default('admin'),
  ADMIN_PASSWORD: z.string().optional().default(''),
  ALLOW_LOCAL_DEV_STORE: z.string().optional().default('false'),
  CANVAS_MANUAL_TOKEN_ENABLED: z.string().optional().default('false'),
  CANVAS_TOKEN_ENCRYPTION_KEY: z.string().optional().default(''),
  CANVAS_ALLOWED_HOSTS: z.string().optional().default(''),
  CANVAS_OAUTH_CLIENT_ID: z.string().optional().default(''),
  CANVAS_OAUTH_CLIENT_SECRET: z.string().optional().default(''),
  CANVAS_OAUTH_REDIRECT_URI: z.string().optional().default(''),
});

export interface ServerConfig {
  nodeEnv: 'development' | 'production' | 'test';
  port: number;
  appUrl: string;
  geminiApiKey: string;
  geminiModel: string;
  supabaseUrl: string;
  supabaseAnonKey: string;
  supabaseServiceRoleKey: string;
  dailyNoteQuota: number;
  dailyQuizQuota: number;
  sessionTtlDays: number;
  adminUsername: string;
  adminPassword: string;
  backendMode: 'supabase' | 'local-dev';
  canvasManualTokenEnabled: boolean;
  canvasTokenEncryptionKey: string;
  canvasAllowedHosts: string[];
  canvasOauthClientId: string;
  canvasOauthClientSecret: string;
  canvasOauthRedirectUri: string;
  canvasOauthConfigured: boolean;
}

let cachedConfig: ServerConfig | null = null;

function stripWrappingQuotes(value: string): string {
  const trimmed = value.trim();
  if (
    trimmed.length >= 2 &&
    ((trimmed.startsWith('"') && trimmed.endsWith('"')) ||
      (trimmed.startsWith("'") && trimmed.endsWith("'")))
  ) {
    return trimmed.slice(1, -1).trim();
  }
  return trimmed;
}

function parseBooleanFlag(rawValue: string | undefined, defaultValue = false): boolean {
  if (!rawValue) return defaultValue;
  const cleaned = stripWrappingQuotes(rawValue).toLowerCase();
  if (cleaned === 'true' || cleaned === '1' || cleaned === 'yes') return true;
  if (cleaned === 'false' || cleaned === '0' || cleaned === 'no') return false;
  return defaultValue;
}

function parseAllowedHosts(rawValue: string | undefined): string[] {
  if (!rawValue) return [];
  return Array.from(
    new Set(
      stripWrappingQuotes(rawValue)
        .split(',')
        .map((host) => host.trim().toLowerCase())
        .filter((host) => host.length > 0)
    )
  );
}

function normalizeApiKey(rawValue: string): string {
  return stripWrappingQuotes(rawValue).replace(/^Bearer\s+/i, '').trim();
}

export function normalizeSupabaseUrl(rawValue: string): string {
  let cleaned = stripWrappingQuotes(rawValue);
  if (!cleaned) return '';

  if (/^[a-z0-9-]+\.supabase\.(co|in|net)(\/.*)?$/i.test(cleaned)) {
    cleaned = `https://${cleaned}`;
  }

  try {
    const parsed = new URL(cleaned);
    if (parsed.protocol !== 'https:' && parsed.protocol !== 'http:') {
      return '';
    }

    // Handle accidental Supabase Dashboard URL:
    // https://supabase.com/dashboard/project/<ref>/... -> https://<ref>.supabase.co
    if (
      parsed.hostname === 'supabase.com' ||
      parsed.hostname === 'app.supabase.com'
    ) {
      const match = parsed.pathname.match(/^\/(?:dashboard\/)?project\/([a-z0-9-]+)(?:\/|$)/i);
      if (match) {
        return `https://${match[1].toLowerCase()}.supabase.co`;
      }
      return '';
    }

    // Standard Supabase project host (<ref>.supabase.co / .supabase.in) must never include
    // subpaths like /rest/v1, /auth/v1, /storage/v1, etc. because @supabase/supabase-js appends them.
    if (/\.supabase\.(co|in|net)$/i.test(parsed.hostname)) {
      return parsed.origin;
    }

    // For custom/self-hosted Supabase proxies, strip accidental /rest/v1, /auth/v1, /storage/v1 suffixes
    const strippedPath = parsed.pathname
      .replace(/\/(rest|auth|storage|graphql|realtime)\/v1\/?$/i, '')
      .replace(/\/+$/, '');
    return `${parsed.origin}${strippedPath}`;
  } catch {
    return '';
  }
}

export function loadServerConfig(envInput: NodeJS.ProcessEnv = process.env): ServerConfig {
  const parsed = envSchema.safeParse(envInput);
  if (!parsed.success) {
    const issues = parsed.error.issues.map((i) => `${i.path.join('.')}: ${i.message}`).join('; ');
    throw new Error(`Invalid environment configuration: ${issues}`);
  }

  const raw = parsed.data;
  const supabaseUrl = normalizeSupabaseUrl(raw.SUPABASE_URL);
  const supabaseAnonKey = normalizeApiKey(raw.SUPABASE_ANON_KEY);
  const supabaseServiceRoleKey = normalizeApiKey(raw.SUPABASE_SERVICE_ROLE_KEY);
  const geminiApiKey = stripWrappingQuotes(raw.GEMINI_API_KEY);
  const geminiModel = stripWrappingQuotes(raw.GEMINI_MODEL);
  const vercelHost = stripWrappingQuotes(
    envInput.VERCEL_PROJECT_PRODUCTION_URL ?? envInput.VERCEL_URL ?? ''
  );
  const appUrl =
    stripWrappingQuotes(raw.APP_URL) ||
    (vercelHost
      ? vercelHost.startsWith('http://') || vercelHost.startsWith('https://')
        ? vercelHost
        : `https://${vercelHost}`
      : '');
  const adminUsernameRaw = stripWrappingQuotes(raw.ADMIN_USERNAME).toLowerCase();
  const adminUsername = adminUsernameRaw || 'admin';
  const adminPassword = stripWrappingQuotes(raw.ADMIN_PASSWORD);

  const canvasManualTokenEnabled = parseBooleanFlag(raw.CANVAS_MANUAL_TOKEN_ENABLED, false);
  const canvasTokenEncryptionKey = stripWrappingQuotes(raw.CANVAS_TOKEN_ENCRYPTION_KEY);
  const canvasAllowedHosts = parseAllowedHosts(raw.CANVAS_ALLOWED_HOSTS);
  const canvasOauthClientId = stripWrappingQuotes(raw.CANVAS_OAUTH_CLIENT_ID);
  const canvasOauthClientSecret = stripWrappingQuotes(raw.CANVAS_OAUTH_CLIENT_SECRET);
  const canvasOauthRedirectUri = stripWrappingQuotes(raw.CANVAS_OAUTH_REDIRECT_URI);
  const canvasOauthConfigured = Boolean(
    canvasOauthClientId && canvasOauthClientSecret && canvasOauthRedirectUri
  );

  const supabaseConfigured =
    supabaseUrl.length > 0 && supabaseServiceRoleKey.length > 0;

  if (!supabaseConfigured && raw.NODE_ENV === 'production' && raw.ALLOW_LOCAL_DEV_STORE !== 'true') {
    throw new Error(
      'Missing required production environment variables: SUPABASE_URL and SUPABASE_SERVICE_ROLE_KEY must be configured.'
    );
  }

  return {
    nodeEnv: raw.NODE_ENV,
    port: raw.PORT,
    appUrl,
    geminiApiKey,
    geminiModel,
    supabaseUrl,
    supabaseAnonKey,
    supabaseServiceRoleKey,
    dailyNoteQuota: raw.DAILY_NOTE_QUOTA,
    dailyQuizQuota: raw.DAILY_QUIZ_QUOTA,
    sessionTtlDays: raw.SESSION_TTL_DAYS,
    adminUsername,
    adminPassword,
    backendMode: supabaseConfigured ? 'supabase' : 'local-dev',
    canvasManualTokenEnabled,
    canvasTokenEncryptionKey,
    canvasAllowedHosts,
    canvasOauthClientId,
    canvasOauthClientSecret,
    canvasOauthRedirectUri,
    canvasOauthConfigured,
  };
}

export function getServerConfig(): ServerConfig {
  if (!cachedConfig) {
    cachedConfig = loadServerConfig();
  }
  return cachedConfig;
}
