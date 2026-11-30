import { z } from 'zod';
import type { LmsConnectionCredentials } from '../../contracts/LmsProvider.ts';
import { LmsProviderError } from '../../contracts/LmsProvider.ts';
import {
  CanvasUrlValidationError,
  type DnsLookupFn,
  defaultDnsLookup,
  validateCanvasApiPaginationUrl,
  validateCanvasBaseUrl,
  validateCanvasFileDownloadUrl,
} from '../../security/canvasUrlValidator.ts';
import { parseCanvasNextLink } from './canvasUrls.ts';

export type FetchLike = (input: string, init?: RequestInit) => Promise<Response>;
export type SleepFn = (ms: number) => Promise<void>;

export interface CanvasHttpClientConfig {
  fetchFn?: FetchLike;
  dnsLookup?: DnsLookupFn;
  allowedHosts?: ReadonlyArray<string>;
  timeoutMs?: number;
  maxPages?: number;
  maxRecords?: number;
  maxJsonBytes?: number;
  maxFileBytes?: number;
  maxRetries?: number;
  maxRetryAfterSeconds?: number;
  sleepFn?: SleepFn;
}

const DEFAULT_TIMEOUT_MS = 7_000;
const DEFAULT_MAX_PAGES = 10;
const DEFAULT_MAX_RECORDS = 500;
const DEFAULT_MAX_JSON_BYTES = 5 * 1024 * 1024;
const DEFAULT_MAX_FILE_BYTES = 15 * 1024 * 1024;
const DEFAULT_MAX_RETRIES = 2;
const DEFAULT_MAX_RETRY_AFTER_SECONDS = 5;
const MAX_DOWNLOAD_REDIRECTS = 3;
const VALIDATED_ORIGIN_CACHE_TTL_MS = 30_000;

const defaultSleep: SleepFn = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

function parseRetryAfterSeconds(headerValue: string | null): number | null {
  if (!headerValue) return null;
  const trimmed = headerValue.trim();
  if (!trimmed) return null;

  if (/^\d+$/.test(trimmed)) {
    const seconds = Number(trimmed);
    return Number.isFinite(seconds) && seconds >= 0 ? seconds : null;
  }

  const targetMs = Date.parse(trimmed);
  if (!Number.isNaN(targetMs)) {
    const diffSeconds = Math.ceil((targetMs - Date.now()) / 1000);
    return diffSeconds >= 0 ? diffSeconds : 0;
  }

  return null;
}

async function readBoundedBytes(
  response: Response,
  maxBytes: number,
  tooLargeKind: 'invalid_response' | 'file_too_large',
  secretsToRedact: ReadonlyArray<string>
): Promise<Buffer> {
  const rawContentLength = response.headers.get('content-length');
  if (rawContentLength && /^\d+$/.test(rawContentLength.trim())) {
    const declared = Number(rawContentLength.trim());
    if (declared > maxBytes) {
      throw new LmsProviderError(
        tooLargeKind,
        tooLargeKind === 'file_too_large'
          ? 'Requested file exceeds the maximum allowed size.'
          : 'Canvas response exceeded the maximum allowed size.',
        { statusCode: response.status, secretsToRedact }
      );
    }
  }

  if (!response.body) {
    const buf = Buffer.from(await response.arrayBuffer());
    if (buf.byteLength > maxBytes) {
      throw new LmsProviderError(
        tooLargeKind,
        tooLargeKind === 'file_too_large'
          ? 'Requested file exceeds the maximum allowed size.'
          : 'Canvas response exceeded the maximum allowed size.',
        { statusCode: response.status, secretsToRedact }
      );
    }
    return buf;
  }

  const reader = response.body.getReader();
  const chunks: Buffer[] = [];
  let totalBytes = 0;

  while (true) {
    const { done, value } = await reader.read();
    if (done) break;
    if (!value) continue;

    totalBytes += value.byteLength;
    if (totalBytes > maxBytes) {
      try {
        await reader.cancel();
      } catch {
        // ignore cancel failure
      }
      throw new LmsProviderError(
        tooLargeKind,
        tooLargeKind === 'file_too_large'
          ? 'Requested file exceeds the maximum allowed size.'
          : 'Canvas response exceeded the maximum allowed size.',
        { statusCode: response.status, secretsToRedact }
      );
    }

    chunks.push(Buffer.from(value));
  }

  return Buffer.concat(chunks, totalBytes);
}

export class CanvasHttpClient {
  private readonly fetchFn: FetchLike;
  private readonly dnsLookup: DnsLookupFn;
  private readonly allowedHosts: ReadonlyArray<string>;
  private readonly timeoutMs: number;
  private readonly maxPages: number;
  private readonly maxRecords: number;
  private readonly maxJsonBytes: number;
  private readonly maxFileBytes: number;
  private readonly maxRetries: number;
  private readonly maxRetryAfterSeconds: number;
  private readonly sleepFn: SleepFn;
  private readonly validatedOriginCache = new Map<
    string,
    { origin: string; expiresAt: number }
  >();

  constructor(config: CanvasHttpClientConfig = {}) {
    this.fetchFn = config.fetchFn ?? ((input, init) => globalThis.fetch(input, init));
    this.dnsLookup = config.dnsLookup ?? defaultDnsLookup;
    this.allowedHosts = config.allowedHosts ?? [];
    this.timeoutMs = config.timeoutMs ?? DEFAULT_TIMEOUT_MS;
    this.maxPages = config.maxPages ?? DEFAULT_MAX_PAGES;
    this.maxRecords = config.maxRecords ?? DEFAULT_MAX_RECORDS;
    this.maxJsonBytes = config.maxJsonBytes ?? DEFAULT_MAX_JSON_BYTES;
    this.maxFileBytes = config.maxFileBytes ?? DEFAULT_MAX_FILE_BYTES;
    this.maxRetries = config.maxRetries ?? DEFAULT_MAX_RETRIES;
    this.maxRetryAfterSeconds = config.maxRetryAfterSeconds ?? DEFAULT_MAX_RETRY_AFTER_SECONDS;
    this.sleepFn = config.sleepFn ?? defaultSleep;
  }

  async assertValidOrigin(credentials: LmsConnectionCredentials): Promise<string> {
    if (!credentials.accessToken || !credentials.accessToken.trim()) {
      throw new LmsProviderError('unauthorized', 'Canvas credential is missing.');
    }

    const cacheKey = credentials.institutionOrigin.trim();
    const cached = this.validatedOriginCache.get(cacheKey);
    if (cached && Date.now() < cached.expiresAt) {
      return cached.origin;
    }

    try {
      const validated = await validateCanvasBaseUrl(credentials.institutionOrigin, {
        allowedHosts: this.allowedHosts,
        resolveDns: this.dnsLookup,
      });
      this.validatedOriginCache.set(cacheKey, {
        origin: validated.institutionOrigin,
        expiresAt: Date.now() + VALIDATED_ORIGIN_CACHE_TTL_MS,
      });
      return validated.institutionOrigin;
    } catch (err) {
      if (err instanceof CanvasUrlValidationError) {
        throw new LmsProviderError('ssrf_blocked', err.message, {
          secretsToRedact: [credentials.accessToken],
        });
      }
      throw new LmsProviderError('ssrf_blocked', 'Canvas URL failed validation.', {
        secretsToRedact: [credentials.accessToken],
      });
    }
  }

  private async fetchResponseWithRetries(
    url: string,
    options: {
      accessToken?: string;
      expectedOrigin?: string;
      acceptHeader: string;
      secretsToRedact: string[];
    }
  ): Promise<Response> {
    const targetUrl = new URL(url);
    const sendAuth = Boolean(
      options.accessToken &&
        options.expectedOrigin &&
        targetUrl.origin === options.expectedOrigin
    );

    let attempt = 0;
    while (true) {
      const controller = new AbortController();
      const timeoutHandle = setTimeout(() => controller.abort(), this.timeoutMs);

      let response: Response;
      try {
        const headers: Record<string, string> = {
          Accept: options.acceptHeader,
        };
        if (sendAuth && options.accessToken) {
          headers.Authorization = `Bearer ${options.accessToken}`;
        }

        response = await this.fetchFn(url, {
          method: 'GET',
          headers,
          redirect: 'manual',
          signal: controller.signal,
        });
      } catch (err) {
        clearTimeout(timeoutHandle);
        const isAbort =
          err instanceof Error &&
          (err.name === 'AbortError' || err.message.toLowerCase().includes('abort'));
        if (!isAbort && attempt < this.maxRetries) {
          attempt += 1;
          await this.sleepFn(200 * attempt);
          continue;
        }
        throw new LmsProviderError(
          isAbort ? 'timeout' : 'network_error',
          isAbort
            ? 'Canvas did not respond before the request timeout.'
            : 'Unable to reach the Canvas server.',
          { secretsToRedact: options.secretsToRedact }
        );
      } finally {
        clearTimeout(timeoutHandle);
      }

      if (response.status === 401) {
        throw new LmsProviderError(
          'unauthorized',
          'Canvas rejected the access token. Please reconnect your Canvas account.',
          { statusCode: 401, secretsToRedact: options.secretsToRedact }
        );
      }

      if (response.status === 403) {
        throw new LmsProviderError(
          'forbidden',
          'Canvas denied permission to read this resource.',
          { statusCode: 403, secretsToRedact: options.secretsToRedact }
        );
      }

      if (response.status === 404) {
        throw new LmsProviderError(
          'not_found',
          'The requested Canvas resource was not found or is hidden.',
          { statusCode: 404, secretsToRedact: options.secretsToRedact }
        );
      }

      if (response.status === 429) {
        const retryAfterSeconds = parseRetryAfterSeconds(response.headers.get('retry-after'));
        if (
          attempt < this.maxRetries &&
          retryAfterSeconds !== null &&
          retryAfterSeconds <= this.maxRetryAfterSeconds
        ) {
          attempt += 1;
          await this.sleepFn(Math.max(100, retryAfterSeconds * 1000));
          continue;
        }
        throw new LmsProviderError(
          'rate_limited',
          'Canvas rate limit reached. Wait a moment and try refreshing again.',
          {
            statusCode: 429,
            retryAfterSeconds,
            secretsToRedact: options.secretsToRedact,
          }
        );
      }

      if (response.status >= 500 && response.status < 600) {
        if (attempt < this.maxRetries) {
          attempt += 1;
          await this.sleepFn(250 * attempt);
          continue;
        }
        throw new LmsProviderError(
          'upstream_error',
          'Canvas encountered a temporary server error.',
          { statusCode: response.status, secretsToRedact: options.secretsToRedact }
        );
      }

      return response;
    }
  }

  async getJson<T>(
    credentials: LmsConnectionCredentials,
    url: string,
    schema: z.ZodType<T>
  ): Promise<{ data: T; nextUrl: string | null }> {
    const validatedOrigin = await this.assertValidOrigin(credentials);

    let verifiedUrl: string;
    try {
      verifiedUrl = validateCanvasApiPaginationUrl(url, validatedOrigin);
    } catch (err) {
      throw new LmsProviderError(
        'ssrf_blocked',
        err instanceof Error ? err.message : 'Canvas endpoint URL failed validation.',
        { secretsToRedact: [credentials.accessToken] }
      );
    }

    const response = await this.fetchResponseWithRetries(verifiedUrl, {
      accessToken: credentials.accessToken,
      expectedOrigin: validatedOrigin,
      acceptHeader: 'application/json',
      secretsToRedact: [credentials.accessToken],
    });

    if (response.status >= 300 && response.status < 400) {
      throw new LmsProviderError(
        'ssrf_blocked',
        'Canvas API endpoint returned a redirect, which is blocked for security.',
        { statusCode: response.status, secretsToRedact: [credentials.accessToken] }
      );
    }

    if (!response.ok) {
      throw new LmsProviderError(
        'upstream_error',
        `Canvas returned unexpected HTTP status ${response.status}.`,
        { statusCode: response.status, secretsToRedact: [credentials.accessToken] }
      );
    }

    const bodyBuffer = await readBoundedBytes(
      response,
      this.maxJsonBytes,
      'invalid_response',
      [credentials.accessToken]
    );

    let parsedJson: unknown;
    try {
      parsedJson = JSON.parse(bodyBuffer.toString('utf8'));
    } catch {
      throw new LmsProviderError(
        'invalid_response',
        'Canvas returned malformed JSON.',
        { statusCode: response.status, secretsToRedact: [credentials.accessToken] }
      );
    }

    const validated = schema.safeParse(parsedJson);
    if (!validated.success) {
      throw new LmsProviderError(
        'invalid_response',
        'Canvas response did not match the expected schema.',
        { statusCode: response.status, secretsToRedact: [credentials.accessToken] }
      );
    }

    const rawNext = parseCanvasNextLink(response.headers.get('link'));
    let nextUrl: string | null = null;
    if (rawNext) {
      try {
        nextUrl = validateCanvasApiPaginationUrl(rawNext, validatedOrigin);
      } catch (err) {
        throw new LmsProviderError(
          'ssrf_blocked',
          err instanceof Error ? err.message : 'Canvas pagination link failed security validation.',
          { secretsToRedact: [credentials.accessToken] }
        );
      }
    }

    return {
      data: validated.data,
      nextUrl,
    };
  }

  async getPaginated<T>(
    credentials: LmsConnectionCredentials,
    initialUrl: string,
    pageSchema: z.ZodType<T[]>
  ): Promise<T[]> {
    const items: T[] = [];
    const visitedUrls = new Set<string>();
    let currentUrl: string | null = initialUrl;
    let pageCount = 0;

    while (currentUrl && pageCount < this.maxPages && items.length < this.maxRecords) {
      if (visitedUrls.has(currentUrl)) {
        break;
      }
      visitedUrls.add(currentUrl);
      pageCount += 1;

      const pageResult: { data: T[]; nextUrl: string | null } = await this.getJson(
        credentials,
        currentUrl,
        pageSchema
      );
      for (const item of pageResult.data) {
        if (items.length >= this.maxRecords) break;
        items.push(item);
      }

      currentUrl = pageResult.nextUrl;
    }

    return items;
  }

  /**
   * Downloads a single explicitly requested Canvas file.
   * Sends the Canvas Bearer token ONLY when the hop origin matches credentials.institutionOrigin,
   * validates every redirect target against SSRF defenses, and bounds total downloaded bytes.
   */
  async downloadFile(
    credentials: LmsConnectionCredentials,
    initialDownloadUrl: string
  ): Promise<{ data: Buffer; contentType: string }> {
    const validatedOrigin = await this.assertValidOrigin(credentials);
    const secrets = [credentials.accessToken];

    let currentUrl: string;
    try {
      currentUrl = await validateCanvasFileDownloadUrl(initialDownloadUrl, {
        resolveDns: this.dnsLookup,
      });
    } catch (err) {
      throw new LmsProviderError(
        'ssrf_blocked',
        err instanceof Error ? err.message : 'File download URL failed validation.',
        { secretsToRedact: secrets }
      );
    }

    for (let redirectCount = 0; redirectCount <= MAX_DOWNLOAD_REDIRECTS; redirectCount += 1) {
      const hopOrigin = new URL(currentUrl).origin;
      const response = await this.fetchResponseWithRetries(currentUrl, {
        accessToken: hopOrigin === validatedOrigin ? credentials.accessToken : undefined,
        expectedOrigin: validatedOrigin,
        acceptHeader: '*/*',
        secretsToRedact: secrets,
      });

      if (response.status >= 300 && response.status < 400) {
        if (redirectCount === MAX_DOWNLOAD_REDIRECTS) {
          throw new LmsProviderError(
            'ssrf_blocked',
            'File download exceeded the maximum number of redirects.',
            { statusCode: response.status, secretsToRedact: secrets }
          );
        }

        const location = response.headers.get('location');
        if (!location) {
          throw new LmsProviderError(
            'invalid_response',
            'Canvas file download returned a redirect without a target location.',
            { statusCode: response.status, secretsToRedact: secrets }
          );
        }

        let resolvedTarget: string;
        try {
          resolvedTarget = new URL(location, currentUrl).toString();
          currentUrl = await validateCanvasFileDownloadUrl(resolvedTarget, {
            resolveDns: this.dnsLookup,
          });
        } catch (err) {
          throw new LmsProviderError(
            'ssrf_blocked',
            err instanceof Error ? err.message : 'Redirected file download target blocked by security policy.',
            { secretsToRedact: secrets }
          );
        }
        continue;
      }

      if (!response.ok) {
        throw new LmsProviderError(
          'upstream_error',
          `File download failed with HTTP status ${response.status}.`,
          { statusCode: response.status, secretsToRedact: secrets }
        );
      }

      const data = await readBoundedBytes(
        response,
        this.maxFileBytes,
        'file_too_large',
        secrets
      );

      const contentType =
        response.headers.get('content-type')?.split(';')[0]?.trim() || 'application/octet-stream';

      return { data, contentType };
    }

    throw new LmsProviderError('file_unavailable', 'Unable to complete file download.');
  }
}
