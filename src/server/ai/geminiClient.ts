import { GoogleGenAI } from '@google/genai';
import { ZodError } from 'zod';
import { getServerConfig } from '../env';

export class GeminiConfigurationError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'GeminiConfigurationError';
  }
}

export class GeminiUpstreamError extends Error {
  readonly statusCode: number;

  constructor(message: string, statusCode = 502) {
    super(message);
    this.name = 'GeminiUpstreamError';
    this.statusCode = statusCode;
  }
}

export function cleanModelName(rawModel: string): string {
  const trimmed = rawModel.trim().replace(/^models\//i, '');
  // Map deprecated models to active equivalents as required by @google/genai guidelines
  if (/^gemini-1\.5-|^gemini-2\.0-|^gemini-2\.5-flash/i.test(trimmed)) {
    return 'gemini-4-hydrogen';
  }
  return trimmed || 'gemini-4-hydrogen';
}

export function getCandidateModels(primaryModel: string): string[] {
  const cleaned = cleanModelName(primaryModel);
  const candidates: string[] = [cleaned];

  if (cleaned === 'gemini-4-hydrogen') {
    candidates.push('gemini-3.1-flash-lite');
  } else if (cleaned === 'gemini-3.1-flash-lite') {
    candidates.push('gemini-4-hydrogen');
  } else {
    if (!candidates.includes('gemini-3.1-flash-lite')) {
      candidates.push('gemini-3.1-flash-lite');
    }
    if (!candidates.includes('gemini-4-hydrogen')) {
      candidates.push('gemini-4-hydrogen');
    }
  }

  return candidates;
}

export function isTransientUpstreamError(err: unknown): boolean {
  if (err instanceof GeminiUpstreamError && (err.statusCode === 503 || err.statusCode === 429)) {
    return true;
  }
  const msg = err instanceof Error ? err.message : String(err);
  return /\b(503|429)\b|UNAVAILABLE|overloaded|high demand|temporarily unavailable|spikes in demand|RESOURCE_EXHAUSTED/i.test(
    msg
  );
}

export function getGeminiClient(): { ai: GoogleGenAI; model: string; candidateModels: string[] } {
  const config = getServerConfig();
  if (!config.geminiApiKey || config.geminiApiKey === 'MY_GEMINI_API_KEY') {
    throw new GeminiConfigurationError(
      'GEMINI_API_KEY is not configured on the server. Add GEMINI_API_KEY in Settings > Secrets to enable AI generation.'
    );
  }

  const ai = new GoogleGenAI({
    apiKey: config.geminiApiKey,
    httpOptions: {
      headers: {
        'User-Agent': 'aistudio-build',
      },
    },
  });

  const model = cleanModelName(config.geminiModel);
  const candidateModels = getCandidateModels(model);
  return { ai, model, candidateModels };
}

export function normalizeGeminiError(error: unknown): Error {
  if (error instanceof GeminiConfigurationError || error instanceof GeminiUpstreamError) {
    return error;
  }

  if (error instanceof ZodError) {
    return new GeminiUpstreamError(
      'Gemini returned an unexpected structured output shape. Please retry.',
      502
    );
  }

  if (error instanceof SyntaxError) {
    return new GeminiUpstreamError(
      'Gemini returned invalid JSON output. Please retry.',
      502
    );
  }

  const rawMessage = error instanceof Error ? error.message : 'Unexpected Gemini API error.';
  const statusMatch = rawMessage.match(/\b(400|401|403|404|429|500|502|503)\b/);
  const statusHint = statusMatch ? statusMatch[1] : '';

  if (/API_KEY_INVALID|API key not valid|PERMISSION_DENIED|403|401/i.test(rawMessage)) {
    return new GeminiUpstreamError(
      'Gemini API authentication failed. Verify GEMINI_API_KEY in Settings > Secrets.',
      502
    );
  }
  if (/RESOURCE_EXHAUSTED|429/i.test(rawMessage)) {
    return new GeminiUpstreamError(
      'Gemini API rate limit or quota exceeded. Wait a moment and try again.',
      429
    );
  }
  if (/NOT_FOUND|404|model.*not found|not supported/i.test(rawMessage)) {
    return new GeminiUpstreamError(
      `Configured Gemini model (${getServerConfig().geminiModel}) is unavailable or unsupported.`,
      502
    );
  }
  if (statusHint === '503' || /UNAVAILABLE|overloaded|high demand/i.test(rawMessage)) {
    console.error('[gemini upstream]', statusHint || '503', rawMessage.slice(0, 180));
    return new GeminiUpstreamError(
      'Gemini service is temporarily unavailable (HTTP 503). Please try again shortly.',
      503
    );
  }

  console.error('[gemini upstream]', statusHint || 'error', rawMessage.slice(0, 180));
  return new GeminiUpstreamError(
    statusHint
      ? `Gemini request failed (HTTP ${statusHint}). Please try again shortly.`
      : 'Gemini service request failed. Please try again shortly.',
    502
  );
}
