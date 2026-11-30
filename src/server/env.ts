import 'dotenv/config';
import { z } from 'zod';

const envSchema = z.object({
  NODE_ENV: z.enum(['development', 'production', 'test']).default('development'),
  PORT: z.coerce.number().int().positive().default(3000),
  APP_URL: z.string().optional().default(''),
  GEMINI_API_KEY: z.string().optional().default(''),
  GEMINI_MODEL: z.string().min(1).default('gemini-4-hydrogen'),
  SUPABASE_URL: z.string().optional().default(''),
  SUPABASE_ANON_KEY: z.string().optional().default(''),
  SUPABASE_SERVICE_ROLE_KEY: z.string().optional().default(''),
  DAILY_NOTE_QUOTA: z.coerce.number().int().min(1).max(100).default(6),
  SESSION_TTL_DAYS: z.coerce.number().int().min(1).max(60).default(14),
  ALLOW_LOCAL_DEV_STORE: z.string().optional().default('false'),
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
  sessionTtlDays: number;
  backendMode: 'supabase' | 'local-dev';
}

let cachedConfig: ServerConfig | null = null;

function isValidHttpUrl(value: string): boolean {
  if (!value) return false;
  try {
    const parsed = new URL(value);
    return parsed.protocol === 'https:' || parsed.protocol === 'http:';
  } catch {
    return false;
  }
}

export function loadServerConfig(envInput: NodeJS.ProcessEnv = process.env): ServerConfig {
  const parsed = envSchema.safeParse(envInput);
  if (!parsed.success) {
    const issues = parsed.error.issues.map((i) => `${i.path.join('.')}: ${i.message}`).join('; ');
    throw new Error(`Invalid environment configuration: ${issues}`);
  }

  const raw = parsed.data;
  const supabaseConfigured =
    isValidHttpUrl(raw.SUPABASE_URL.trim()) && raw.SUPABASE_SERVICE_ROLE_KEY.trim().length > 0;

  if (!supabaseConfigured && raw.NODE_ENV === 'production' && raw.ALLOW_LOCAL_DEV_STORE !== 'true') {
    throw new Error(
      'Missing required production environment variables: SUPABASE_URL and SUPABASE_SERVICE_ROLE_KEY must be configured.'
    );
  }

  return {
    nodeEnv: raw.NODE_ENV,
    port: raw.PORT,
    appUrl: raw.APP_URL.trim(),
    geminiApiKey: raw.GEMINI_API_KEY.trim(),
    geminiModel: raw.GEMINI_MODEL.trim(),
    supabaseUrl: raw.SUPABASE_URL.trim(),
    supabaseAnonKey: raw.SUPABASE_ANON_KEY.trim(),
    supabaseServiceRoleKey: raw.SUPABASE_SERVICE_ROLE_KEY.trim(),
    dailyNoteQuota: raw.DAILY_NOTE_QUOTA,
    sessionTtlDays: raw.SESSION_TTL_DAYS,
    backendMode: supabaseConfigured ? 'supabase' : 'local-dev',
  };
}

export function getServerConfig(): ServerConfig {
  if (!cachedConfig) {
    cachedConfig = loadServerConfig();
  }
  return cachedConfig;
}
