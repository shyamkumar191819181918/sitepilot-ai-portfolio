import dns from 'node:dns/promises';
import net from 'node:net';
import { AppError } from '@/lib/utils/errors';

const ALLOWED_PROTOCOLS = new Set(['http:', 'https:']);
const ALLOWED_PORTS = new Set(['', '80', '443']);

const BLOCKED_HOSTNAMES = new Set([
  'localhost',
  'localhost.localdomain',
  'metadata.google.internal',
  'metadata.internal',
  'metadata',
  'ip6-localhost',
  'ip6-loopback',
]);

export interface DnsLookupFn {
  (hostname: string): Promise<Array<{ address: string; family: number }>>;
}

const defaultLookup: DnsLookupFn = async (hostname: string) => {
  const results = await dns.lookup(hostname, { all: true, verbatim: true });
  return results;
};

function isPrivateOrReservedIPv4(ip: string): boolean {
  const parts = ip.split('.').map((p) => Number(p));
  if (parts.length !== 4 || parts.some((n) => !Number.isInteger(n) || n < 0 || n > 255)) {
    return true;
  }
  const [a, b, c] = parts as [number, number, number, number];

  // 0.0.0.0/8 (Current network)
  if (a === 0) return true;
  // 10.0.0.0/8 (Private)
  if (a === 10) return true;
  // 100.64.0.0/10 (Carrier-grade NAT)
  if (a === 100 && b >= 64 && b <= 127) return true;
  // 127.0.0.0/8 (Loopback)
  if (a === 127) return true;
  // 169.254.0.0/16 (Link-local & cloud metadata 169.254.169.254)
  if (a === 169 && b === 254) return true;
  // 172.16.0.0/12 (Private)
  if (a === 172 && b >= 16 && b <= 31) return true;
  // 192.0.0.0/24 (IETF Protocol Assignments)
  if (a === 192 && b === 0 && c === 0) return true;
  // 192.0.2.0/24 (TEST-NET-1)
  if (a === 192 && b === 0 && c === 2) return true;
  // 192.168.0.0/16 (Private)
  if (a === 192 && b === 168) return true;
  // 198.18.0.0/15 (Benchmarking)
  if (a === 198 && (b === 18 || b === 19)) return true;
  // 198.51.100.0/24 (TEST-NET-2)
  if (a === 198 && b === 51 && c === 100) return true;
  // 203.0.113.0/24 (TEST-NET-3)
  if (a === 203 && b === 0 && c === 113) return true;
  // 224.0.0.0/4 (Multicast) & 240.0.0.0/4 (Reserved/Broadcast)
  if (a >= 224) return true;

  return false;
}

function isPrivateOrReservedIPv6(ip: string): boolean {
  const normalized = ip.toLowerCase();

  // Unspecified or loopback
  if (normalized === '::' || normalized === '::1') return true;
  // IPv4-mapped IPv6 addresses (e.g. ::ffff:127.0.0.1 or ::ffff:7f00:1)
  if (normalized.startsWith('::ffff:')) {
    const tail = normalized.slice('::ffff:'.length);
    if (net.isIPv4(tail)) {
      return isPrivateOrReservedIPv4(tail);
    }
    const hexMatch = /^([0-9a-f]{1,4}):([0-9a-f]{1,4})$/.exec(tail);
    if (hexMatch) {
      const hi = parseInt(hexMatch[1]!, 16);
      const lo = parseInt(hexMatch[2]!, 16);
      const ipv4 = `${(hi >> 8) & 0xff}.${hi & 0xff}.${(lo >> 8) & 0xff}.${lo & 0xff}`;
      return isPrivateOrReservedIPv4(ipv4);
    }
    return true;
  }

  // Unique local fc00::/7 (fc.. or fd..)
  if (/^f[cd][0-9a-f]{2}:/.test(normalized) || normalized.startsWith('fc') || normalized.startsWith('fd')) {
    return true;
  }
  // Link-local fe80::/10 (fe80..febf)
  if (/^fe[89ab][0-9a-f]:/.test(normalized)) return true;
  // Multicast ff00::/8
  if (normalized.startsWith('ff')) return true;
  // Documentation 2001:db8::/32
  if (normalized.startsWith('2001:db8:')) return true;
  // NAT64 well-known prefix 64:ff9b::/96
  if (normalized.startsWith('64:ff9b:')) return true;

  return false;
}

export function isDisallowedIpAddress(ip: string): boolean {
  const cleaned = ip.trim().replace(/^\[|\]$/g, '');
  const family = net.isIP(cleaned);
  if (family === 4) return isPrivateOrReservedIPv4(cleaned);
  if (family === 6) return isPrivateOrReservedIPv6(cleaned);
  return true;
}

/**
 * Pure lexical URL validation (safe for synchronous checks).
 */
export function parseAndValidatePublicUrl(rawUrl: string): {
  parsed: URL;
  normalizedUrl: string;
  origin: string;
  hostname: string;
} {
  if (typeof rawUrl !== 'string') {
    throw new AppError(400, 'INVALID_URL', 'URL must be a string.');
  }

  const trimmed = rawUrl.trim();
  if (trimmed.length < 8 || trimmed.length > 2048) {
    throw new AppError(400, 'INVALID_URL', 'URL must be between 8 and 2048 characters.');
  }

  let parsed: URL;
  try {
    parsed = new URL(trimmed);
  } catch {
    throw new AppError(400, 'INVALID_URL', 'Please enter a valid http:// or https:// URL.');
  }

  if (!ALLOWED_PROTOCOLS.has(parsed.protocol)) {
    throw new AppError(400, 'UNSUPPORTED_PROTOCOL', 'Only http:// and https:// URLs are allowed.');
  }

  if (parsed.username || parsed.password) {
    throw new AppError(400, 'EMBEDDED_CREDENTIALS_NOT_ALLOWED', 'URLs with embedded credentials are not allowed.');
  }

  if (!ALLOWED_PORTS.has(parsed.port)) {
    throw new AppError(400, 'RESTRICTED_PORT', 'Only standard web ports (80 and 443) are allowed.');
  }

  const rawHost = parsed.hostname.toLowerCase().replace(/\.$/, '');
  const unbracketedHost = rawHost.replace(/^\[|\]$/g, '');

  if (!unbracketedHost || unbracketedHost.length > 253) {
    throw new AppError(400, 'INVALID_HOSTNAME', 'The URL hostname is invalid.');
  }

  if (
    BLOCKED_HOSTNAMES.has(unbracketedHost) ||
    unbracketedHost.endsWith('.localhost') ||
    unbracketedHost.endsWith('.local') ||
    unbracketedHost.endsWith('.internal')
  ) {
    throw new AppError(400, 'BLOCKED_HOST', 'Local, internal, and metadata hostnames are not allowed.');
  }

  if (net.isIP(unbracketedHost) !== 0) {
    if (isDisallowedIpAddress(unbracketedHost)) {
      throw new AppError(400, 'BLOCKED_IP', 'Private, loopback, link-local, and reserved IP addresses are not allowed.');
    }
  } else {
    // Reject single-label hostnames (e.g. "intranet", "db") and invalid chars
    if (!unbracketedHost.includes('.')) {
      throw new AppError(400, 'INVALID_HOSTNAME', 'A fully qualified public domain name is required.');
    }
    if (!/^[a-z0-9.-]+$/.test(unbracketedHost)) {
      throw new AppError(400, 'INVALID_HOSTNAME', 'Hostname contains invalid characters.');
    }
    const labels = unbracketedHost.split('.');
    if (labels.some((l) => l.length === 0 || l.length > 63 || l.startsWith('-') || l.endsWith('-'))) {
      throw new AppError(400, 'INVALID_HOSTNAME', 'Hostname contains invalid DNS labels.');
    }
  }

  // Strip fragment for canonical storage/scanning
  parsed.hash = '';

  return {
    parsed,
    normalizedUrl: parsed.toString(),
    origin: parsed.origin,
    hostname: unbracketedHost,
  };
}

/**
 * Normalizes a website URL to its canonical origin (e.g. https://example.com).
 */
export function normalizeCanonicalSiteUrl(rawUrl: string): {
  canonicalUrl: string;
  canonicalOrigin: string;
  hostname: string;
} {
  const { origin, hostname } = parseAndValidatePublicUrl(rawUrl);
  return {
    canonicalUrl: origin,
    canonicalOrigin: origin,
    hostname,
  };
}

/**
 * Full SSRF validation including DNS resolution checks across ALL resolved addresses.
 * Must be called OUTSIDE any database transaction.
 */
export async function validatePublicUrlWithDns(
  rawUrl: string,
  lookupFn: DnsLookupFn = defaultLookup
): Promise<{
  normalizedUrl: string;
  origin: string;
  hostname: string;
  resolvedAddresses: string[];
}> {
  const validated = parseAndValidatePublicUrl(rawUrl);

  if (net.isIP(validated.hostname) !== 0) {
    if (isDisallowedIpAddress(validated.hostname)) {
      throw new AppError(400, 'BLOCKED_IP', 'Target IP address is not publicly routable.');
    }
    return {
      normalizedUrl: validated.normalizedUrl,
      origin: validated.origin,
      hostname: validated.hostname,
      resolvedAddresses: [validated.hostname],
    };
  }

  let records: Array<{ address: string; family: number }>;
  try {
    records = await lookupFn(validated.hostname);
  } catch {
    throw new AppError(400, 'DNS_RESOLUTION_FAILED', 'Unable to resolve the website hostname.');
  }

  if (!records || records.length === 0) {
    throw new AppError(400, 'DNS_RESOLUTION_FAILED', 'The website hostname resolved to no addresses.');
  }

  for (const record of records) {
    if (isDisallowedIpAddress(record.address)) {
      throw new AppError(
        400,
        'BLOCKED_RESOLVED_IP',
        'The website hostname resolved to a non-public IP address and cannot be scanned.'
      );
    }
  }

  return {
    normalizedUrl: validated.normalizedUrl,
    origin: validated.origin,
    hostname: validated.hostname,
    resolvedAddresses: records.map((r) => r.address),
  };
}

/**
 * Enforces owner-approved same-origin scan policy:
 * exact match on scheme + hostname + port against current stored DB canonicalOrigin.
 */
export function assertSameOrigin(targetUrl: string, storedCanonicalOrigin: string): void {
  const target = parseAndValidatePublicUrl(targetUrl);
  const stored = new URL(storedCanonicalOrigin);

  if (target.origin !== stored.origin) {
    throw new AppError(
      400,
      'ORIGIN_MISMATCH',
      `Scanned page origin (${target.origin}) must exactly match the registered site origin (${stored.origin}).`
    );
  }
}

/**
 * Prevents open redirects by allowing only relative same-origin paths.
 */
export function sanitizeInternalRedirectPath(candidate: string | null | undefined, fallback = '/dashboard'): string {
  if (!candidate || typeof candidate !== 'string') return fallback;
  const trimmed = candidate.trim();
  if (!trimmed.startsWith('/') || trimmed.startsWith('//') || trimmed.includes('\\')) {
    return fallback;
  }
  return trimmed;
}
