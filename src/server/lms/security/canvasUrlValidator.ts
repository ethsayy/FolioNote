import { lookup as dnsLookupNative } from 'node:dns/promises';
import net from 'node:net';

export type CanvasUrlValidationErrorCode =
  | 'invalid_url'
  | 'insecure_protocol'
  | 'ssrf_blocked'
  | 'host_not_allowed'
  | 'invalid_path'
  | 'dns_failed';

export class CanvasUrlValidationError extends Error {
  readonly code: CanvasUrlValidationErrorCode;

  constructor(code: CanvasUrlValidationErrorCode, message: string) {
    super(message);
    this.name = 'CanvasUrlValidationError';
    this.code = code;
  }
}

export interface DnsResolvedAddress {
  address: string;
  family: 4 | 6;
}

export type DnsLookupFn = (hostname: string) => Promise<DnsResolvedAddress[]>;

export interface ValidateCanvasUrlOptions {
  allowedHosts?: ReadonlyArray<string>;
  resolveDns?: DnsLookupFn;
}

export interface ValidatedCanvasOrigin {
  institutionOrigin: string;
  hostname: string;
  resolvedIps: string[];
}

const DISALLOWED_HOST_SUFFIXES = [
  '.localhost',
  '.local',
  '.internal',
  '.arpa',
  '.home',
  '.lan',
  '.localdomain',
];

const DISALLOWED_HOSTNAMES = new Set([
  'localhost',
  'localhost.localdomain',
  'metadata',
  'metadata.google.internal',
  'metadata.goog',
]);

export async function defaultDnsLookup(hostname: string): Promise<DnsResolvedAddress[]> {
  const results = await dnsLookupNative(hostname, { all: true, verbatim: true });
  return results.map((entry) => ({
    address: entry.address,
    family: entry.family === 6 ? 6 : 4,
  }));
}

function parseIpv4Octets(ip: string): number[] | null {
  const parts = ip.split('.');
  if (parts.length !== 4) return null;
  const octets: number[] = [];
  for (const part of parts) {
    if (!/^\d{1,3}$/.test(part)) return null;
    const num = Number(part);
    if (!Number.isInteger(num) || num < 0 || num > 255) return null;
    octets.push(num);
  }
  return octets;
}

function isDisallowedIpv4Octets(octets: number[]): boolean {
  const [a, b, c] = octets;

  // 0.0.0.0/8 (This network / unspecified)
  if (a === 0) return true;
  // 10.0.0.0/8 (RFC 1918)
  if (a === 10) return true;
  // 100.64.0.0/10 (Carrier-grade NAT RFC 6598)
  if (a === 100 && b >= 64 && b <= 127) return true;
  // 127.0.0.0/8 (Loopback)
  if (a === 127) return true;
  // 169.254.0.0/16 (Link-local & cloud metadata 169.254.169.254)
  if (a === 169 && b === 254) return true;
  // 172.16.0.0/12 (RFC 1918)
  if (a === 172 && b >= 16 && b <= 31) return true;
  // 192.0.0.0/24 (IETF Protocol Assignments)
  if (a === 192 && b === 0 && c === 0) return true;
  // 192.0.2.0/24 (TEST-NET-1)
  if (a === 192 && b === 0 && c === 2) return true;
  // 192.88.99.0/24 (6to4 Relay Anycast deprecated)
  if (a === 192 && b === 88 && c === 99) return true;
  // 192.168.0.0/16 (RFC 1918)
  if (a === 192 && b === 168) return true;
  // 198.18.0.0/15 (Benchmarking)
  if (a === 198 && (b === 18 || b === 19)) return true;
  // 198.51.100.0/24 (TEST-NET-2)
  if (a === 198 && b === 51 && c === 100) return true;
  // 203.0.113.0/24 (TEST-NET-3)
  if (a === 203 && b === 0 && c === 113) return true;
  // 224.0.0.0/4 (Multicast) and 240.0.0.0/4 (Reserved / Broadcast 255.255.255.255)
  if (a >= 224) return true;

  return false;
}

function expandIpv6ToHextets(rawIp: string): number[] | null {
  // Reject zone IDs like fe80::1%eth0
  if (rawIp.includes('%')) return null;

  let ip = rawIp.toLowerCase();
  // Strip wrapping brackets if passed from URL.hostname
  if (ip.startsWith('[') && ip.endsWith(']')) {
    ip = ip.slice(1, -1);
  }

  if (net.isIP(ip) !== 6) return null;

  // Handle embedded IPv4 suffix (e.g., ::ffff:127.0.0.1)
  const lastColon = ip.lastIndexOf(':');
  if (lastColon !== -1 && ip.slice(lastColon + 1).includes('.')) {
    const ipv4Part = ip.slice(lastColon + 1);
    const octets = parseIpv4Octets(ipv4Part);
    if (!octets) return null;
    const high = ((octets[0] << 8) | octets[1]).toString(16);
    const low = ((octets[2] << 8) | octets[3]).toString(16);
    ip = `${ip.slice(0, lastColon)}:${high}:${low}`;
  }

  const doubleColonParts = ip.split('::');
  if (doubleColonParts.length > 2) return null;

  const parseSegment = (segment: string): number[] | null => {
    if (!segment) return [];
    const groups = segment.split(':');
    const out: number[] = [];
    for (const g of groups) {
      if (!/^[0-9a-f]{1,4}$/.test(g)) return null;
      out.push(parseInt(g, 16));
    }
    return out;
  };

  const left = parseSegment(doubleColonParts[0]);
  if (!left) return null;

  if (doubleColonParts.length === 1) {
    return left.length === 8 ? left : null;
  }

  const right = parseSegment(doubleColonParts[1]);
  if (!right) return null;

  const missing = 8 - (left.length + right.length);
  if (missing < 1) return null;

  return [...left, ...Array<number>(missing).fill(0), ...right];
}

function isDisallowedIpv6Hextets(hextets: number[]): boolean {
  const isAllZeroPrefix =
    hextets[0] === 0 &&
    hextets[1] === 0 &&
    hextets[2] === 0 &&
    hextets[3] === 0 &&
    hextets[4] === 0;

  // :: (unspecified) and ::1 (loopback)
  if (isAllZeroPrefix && hextets[5] === 0 && hextets[6] === 0 && (hextets[7] === 0 || hextets[7] === 1)) {
    return true;
  }

  // ::ffff:0:0/96 (IPv4-mapped IPv6) -> check embedded IPv4
  if (isAllZeroPrefix && hextets[5] === 0xffff) {
    const embeddedOctets = [
      (hextets[6] >> 8) & 0xff,
      hextets[6] & 0xff,
      (hextets[7] >> 8) & 0xff,
      hextets[7] & 0xff,
    ];
    return isDisallowedIpv4Octets(embeddedOctets);
  }

  // ::/96 (deprecated IPv4-compatible IPv6)
  if (isAllZeroPrefix && hextets[5] === 0) {
    return true;
  }

  // 100::/64 (Discard-only)
  if (hextets[0] === 0x0100 && hextets[1] === 0 && hextets[2] === 0 && hextets[3] === 0) {
    return true;
  }

  // 64:ff9b::/96 and 64:ff9b:1::/48 (NAT64)
  if (hextets[0] === 0x0064 && hextets[1] === 0xff9b) {
    return true;
  }

  // 2001:db8::/32 (Documentation)
  if (hextets[0] === 0x2001 && hextets[1] === 0x0db8) {
    return true;
  }

  // fc00::/7 (Unique Local Addresses)
  if ((hextets[0] & 0xfe00) === 0xfc00) {
    return true;
  }

  // fe80::/10 (Link-local) and fec0::/10 (Site-local)
  if ((hextets[0] & 0xffc0) === 0xfe80 || (hextets[0] & 0xffc0) === 0xfec0) {
    return true;
  }

  // ff00::/8 (Multicast)
  if ((hextets[0] & 0xff00) === 0xff00) {
    return true;
  }

  return false;
}

export function isDisallowedIpAddress(rawIp: string): boolean {
  const cleaned = rawIp.trim().replace(/^\[|\]$/g, '');
  const version = net.isIP(cleaned);
  if (version === 4) {
    const octets = parseIpv4Octets(cleaned);
    return !octets || isDisallowedIpv4Octets(octets);
  }
  if (version === 6) {
    const hextets = expandIpv6ToHextets(cleaned);
    return !hextets || isDisallowedIpv6Hextets(hextets);
  }
  return true;
}

function isDisallowedHostname(hostname: string): boolean {
  const lower = hostname.toLowerCase();
  if (!lower || lower.length > 253) return true;
  if (lower.endsWith('.')) return true;

  // Reject any IP literals directly
  const unbracketed = lower.replace(/^\[|\]$/g, '');
  if (net.isIP(unbracketed) !== 0) return true;

  if (DISALLOWED_HOSTNAMES.has(lower)) return true;
  if (DISALLOWED_HOST_SUFFIXES.some((suffix) => lower.endsWith(suffix))) return true;

  // Require at least a domain + TLD label (blocks single-label internal names like "canvas" or "redis")
  const labels = lower.split('.');
  if (labels.length < 2) return true;

  for (const label of labels) {
    if (!/^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/.test(label)) {
      return true;
    }
  }

  // TLD cannot be purely numeric
  const tld = labels[labels.length - 1];
  if (/^\d+$/.test(tld)) return true;

  return false;
}

async function assertPublicDnsResolution(
  hostname: string,
  resolveDns: DnsLookupFn
): Promise<string[]> {
  let records: DnsResolvedAddress[];
  try {
    records = await resolveDns(hostname);
  } catch {
    throw new CanvasUrlValidationError(
      'dns_failed',
      'Unable to resolve the Canvas hostname.'
    );
  }

  if (!Array.isArray(records) || records.length === 0) {
    throw new CanvasUrlValidationError(
      'dns_failed',
      'Canvas hostname did not resolve to any network address.'
    );
  }

  const ips: string[] = [];
  for (const record of records) {
    if (!record || typeof record.address !== 'string' || isDisallowedIpAddress(record.address)) {
      throw new CanvasUrlValidationError(
        'ssrf_blocked',
        'Canvas hostname resolved to a restricted or non-public network address.'
      );
    }
    ips.push(record.address);
  }

  return ips;
}

/**
 * Validates and normalizes a Canvas institution base URL.
 * Enforces HTTPS, standard port 443 only, no userinfo/query/fragment/path,
 * public DNS resolution (anti-SSRF), and optional host allowlist.
 */
export async function validateCanvasBaseUrl(
  rawUrl: string,
  options: ValidateCanvasUrlOptions = {}
): Promise<ValidatedCanvasOrigin> {
  if (typeof rawUrl !== 'string') {
    throw new CanvasUrlValidationError('invalid_url', 'Canvas URL must be a string.');
  }

  const trimmed = rawUrl.trim();
  if (!trimmed || trimmed.length > 512) {
    throw new CanvasUrlValidationError('invalid_url', 'Enter a valid Canvas instance URL.');
  }

  if (/[\s\u0000-\u001f\u007f]/.test(trimmed)) {
    throw new CanvasUrlValidationError('invalid_url', 'Canvas URL contains invalid whitespace or control characters.');
  }

  let parsed: URL;
  try {
    parsed = new URL(trimmed);
  } catch {
    throw new CanvasUrlValidationError('invalid_url', 'Enter a valid Canvas instance URL.');
  }

  if (parsed.protocol !== 'https:') {
    throw new CanvasUrlValidationError(
      'insecure_protocol',
      'Canvas URL must use HTTPS.'
    );
  }

  if (parsed.username || parsed.password) {
    throw new CanvasUrlValidationError(
      'invalid_url',
      'Canvas URL must not include embedded credentials.'
    );
  }

  if (parsed.port && parsed.port !== '443') {
    throw new CanvasUrlValidationError(
      'ssrf_blocked',
      'Canvas URL must use the standard HTTPS port (443).'
    );
  }

  if (parsed.search || parsed.hash) {
    throw new CanvasUrlValidationError(
      'invalid_path',
      'Canvas URL must not contain query parameters or fragments.'
    );
  }

  if (parsed.pathname !== '' && parsed.pathname !== '/') {
    throw new CanvasUrlValidationError(
      'invalid_path',
      'Enter only the base Canvas school origin (for example, https://school.instructure.com).'
    );
  }

  const hostname = parsed.hostname.toLowerCase();
  if (isDisallowedHostname(hostname)) {
    throw new CanvasUrlValidationError(
      'ssrf_blocked',
      'That Canvas hostname is not permitted.'
    );
  }

  const allowedHosts = (options.allowedHosts ?? [])
    .map((host) => host.trim().toLowerCase())
    .filter((host) => host.length > 0);
  if (allowedHosts.length > 0 && !allowedHosts.includes(hostname)) {
    throw new CanvasUrlValidationError(
      'host_not_allowed',
      'That Canvas host is not enabled for this FolioNote environment.'
    );
  }

  const resolveDns = options.resolveDns ?? defaultDnsLookup;
  const resolvedIps = await assertPublicDnsResolution(hostname, resolveDns);

  return {
    institutionOrigin: `https://${hostname}`,
    hostname,
    resolvedIps,
  };
}

/**
 * Validates an opaque Canvas Link rel="next" pagination URL.
 * Must share the exact validated institutionOrigin and stay inside /api/v1/.
 */
export function validateCanvasApiPaginationUrl(
  nextUrl: string,
  expectedOrigin: string
): string {
  if (typeof nextUrl !== 'string' || !nextUrl.trim() || nextUrl.length > 4096) {
    throw new CanvasUrlValidationError('invalid_url', 'Canvas pagination link is invalid.');
  }

  let parsed: URL;
  let expected: URL;
  try {
    parsed = new URL(nextUrl.trim());
    expected = new URL(expectedOrigin);
  } catch {
    throw new CanvasUrlValidationError('invalid_url', 'Canvas pagination link is malformed.');
  }

  if (parsed.protocol !== 'https:' || parsed.username || parsed.password) {
    throw new CanvasUrlValidationError('ssrf_blocked', 'Canvas pagination link failed security validation.');
  }

  if (parsed.port && parsed.port !== '443') {
    throw new CanvasUrlValidationError('ssrf_blocked', 'Canvas pagination link uses a non-standard port.');
  }

  if (parsed.origin !== expected.origin) {
    throw new CanvasUrlValidationError(
      'ssrf_blocked',
      'Canvas pagination link points to a different origin.'
    );
  }

  const lowerPath = parsed.pathname.toLowerCase();
  if (
    !lowerPath.startsWith('/api/v1/') ||
    lowerPath.includes('..') ||
    lowerPath.includes('%2f') ||
    lowerPath.includes('%5c') ||
    lowerPath.includes('\\')
  ) {
    throw new CanvasUrlValidationError(
      'invalid_path',
      'Canvas pagination link must remain within /api/v1/.'
    );
  }

  return parsed.toString();
}

/**
 * Validates a Canvas or CDN file download URL immediately before an explicit user-requested file download.
 * Never persists or exposes this URL; verifies HTTPS, standard port, public hostname, and public DNS IPs.
 */
export async function validateCanvasFileDownloadUrl(
  rawUrl: string,
  options: { resolveDns?: DnsLookupFn } = {}
): Promise<string> {
  if (typeof rawUrl !== 'string' || !rawUrl.trim() || rawUrl.length > 4096) {
    throw new CanvasUrlValidationError('invalid_url', 'File download URL is invalid.');
  }

  let parsed: URL;
  try {
    parsed = new URL(rawUrl.trim());
  } catch {
    throw new CanvasUrlValidationError('invalid_url', 'File download URL is malformed.');
  }

  if (parsed.protocol !== 'https:' || parsed.username || parsed.password) {
    throw new CanvasUrlValidationError('ssrf_blocked', 'File download URL must use HTTPS without credentials.');
  }

  if (parsed.port && parsed.port !== '443') {
    throw new CanvasUrlValidationError('ssrf_blocked', 'File download URL must use port 443.');
  }

  const hostname = parsed.hostname.toLowerCase();
  if (isDisallowedHostname(hostname)) {
    throw new CanvasUrlValidationError('ssrf_blocked', 'File download host is not permitted.');
  }

  const resolveDns = options.resolveDns ?? defaultDnsLookup;
  await assertPublicDnsResolution(hostname, resolveDns);

  return parsed.toString();
}

/**
 * Validates external HTTP/HTTPS URLs intended for browser navigation (Open in Canvas / External Links).
 * Rejects javascript:/data:/vbscript:/file: schemes, credentials, localhost, and private/metadata IPs.
 */
export function sanitizeExternalHttpUrl(rawUrl: unknown): string | null {
  if (typeof rawUrl !== 'string') return null;
  const trimmed = rawUrl.trim();
  if (!trimmed || trimmed.length > 4096) return null;
  if (/[\u0000-\u001f\u007f]/.test(trimmed)) return null;

  let parsed: URL;
  try {
    parsed = new URL(trimmed);
  } catch {
    return null;
  }

  if (parsed.protocol !== 'https:' && parsed.protocol !== 'http:') {
    return null;
  }

  if (parsed.username || parsed.password) {
    return null;
  }

  const hostname = parsed.hostname.toLowerCase();
  if (isDisallowedHostname(hostname)) {
    return null;
  }

  return parsed.toString();
}
