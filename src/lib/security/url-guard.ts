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

// ---------------------------------------------------------------------------
// Numeric IPv4 (32-bit unsigned) CIDR classification
// Authoritative source: IANA IPv4 Special-Purpose Address Registry (RFC 6890 / 8190)
// ---------------------------------------------------------------------------

function parseIPv4ToUint32(ip: string): number | null {
  if (!/^\d{1,3}\.\d{1,3}\.\d{1,3}\.\d{1,3}$/.test(ip)) return null;
  const octets = ip.split('.');
  let result = 0;
  for (const part of octets) {
    // Reject leading zeros (e.g. 0177.0.0.1) to prevent octal parser ambiguity
    if (part.length > 1 && part.startsWith('0')) return null;
    const n = Number(part);
    if (!Number.isInteger(n) || n < 0 || n > 255) return null;
    result = ((result << 8) | n) >>> 0;
  }
  return result >>> 0;
}

interface IPv4Cidr {
  network: number;
  prefix: number;
  mask: number;
  reason: string;
}

function v4Cidr(cidr: string, reason: string): IPv4Cidr {
  const [ipStr, prefixStr] = cidr.split('/');
  const prefix = Number(prefixStr);
  const ip = parseIPv4ToUint32(ipStr ?? '');
  if (ip === null || !Number.isInteger(prefix) || prefix < 0 || prefix > 32) {
    throw new Error(`Invalid IPv4 CIDR definition: ${cidr}`);
  }
  const mask = prefix === 0 ? 0 : (0xffffffff << (32 - prefix)) >>> 0;
  return { network: (ip & mask) >>> 0, prefix, mask, reason };
}

/**
 * Conservative IPv4 deny list covering all non-globally-reachable special-purpose
 * blocks and deprecated 6to4 relay anycast space.
 */
const DISALLOWED_IPV4_CIDRS: readonly IPv4Cidr[] = [
  v4Cidr('0.0.0.0/8', 'This host/network (RFC 1122)'),
  v4Cidr('10.0.0.0/8', 'Private-Use (RFC 1918)'),
  v4Cidr('100.64.0.0/10', 'Shared Address Space / CGNAT (RFC 6598)'),
  v4Cidr('127.0.0.0/8', 'Loopback (RFC 1122)'),
  v4Cidr('169.254.0.0/16', 'Link-Local / Cloud Metadata (RFC 3927)'),
  v4Cidr('172.16.0.0/12', 'Private-Use (RFC 1918)'),
  v4Cidr('192.0.0.0/24', 'IETF Protocol Assignments (RFC 6890)'),
  v4Cidr('192.0.2.0/24', 'Documentation TEST-NET-1 (RFC 5737)'),
  v4Cidr('192.88.99.0/24', 'Deprecated 6to4 Relay Anycast (RFC 7526)'),
  v4Cidr('192.168.0.0/16', 'Private-Use (RFC 1918)'),
  v4Cidr('198.18.0.0/15', 'Benchmarking (RFC 2544)'),
  v4Cidr('198.51.100.0/24', 'Documentation TEST-NET-2 (RFC 5737)'),
  v4Cidr('203.0.113.0/24', 'Documentation TEST-NET-3 (RFC 5737)'),
  v4Cidr('224.0.0.0/4', 'Multicast (RFC 5771)'),
  v4Cidr('240.0.0.0/4', 'Reserved for Future Use / Broadcast (RFC 1112 / 919)'),
];

function isDisallowedIPv4Uint32(addr: number): boolean {
  const unsigned = addr >>> 0;
  for (const cidr of DISALLOWED_IPV4_CIDRS) {
    if (((unsigned & cidr.mask) >>> 0) === cidr.network) {
      return true;
    }
  }
  return false;
}

// ---------------------------------------------------------------------------
// Numeric IPv6 (128-bit BigInt) CIDR classification
// Authoritative source: IANA IPv6 Special-Purpose Address Registry (updated 2025-10-09)
// Conservative policy:
//   - Only Global Unicast space 2000::/3 is eligible.
//   - All special-purpose non-globally-reachable, deprecated, transition,
//     documentation, SRv6, discard, dummy, and multicast prefixes are denied.
//   - Blocking all of 2001::/23 intentionally also blocks protocol-specific
//     anycast/hash exceptions (PCP 2001:1::1, TURN 2001:1::2, DNS-SD 2001:1::3,
//     AMT 2001:3::/32, AS112-v6 2001:4:112::/48, ORCHIDv2 2001:20::/28,
//     DETs 2001:30::/28) because they are not ordinary website destinations.
// ---------------------------------------------------------------------------

const MAX_IPV6 = (1n << 128n) - 1n;

function parseIPv6ToBigInt(rawIp: string): bigint | null {
  if (!rawIp || rawIp.includes('%')) return null; // Reject zone identifiers (e.g. fe80::1%eth0)
  const ip = rawIp.toLowerCase();
  if (!/^[0-9a-f:.]+$/.test(ip)) return null;

  // Reject triple colons or leading/trailing single colon
  if (ip.includes(':::')) return null;
  if ((ip.startsWith(':') && !ip.startsWith('::')) || (ip.endsWith(':') && !ip.endsWith('::'))) {
    return null;
  }

  const dblParts = ip.split('::');
  if (dblParts.length > 2) return null;

  const parseSide = (side: string, allowEmbeddedV4: boolean): number[] | null => {
    if (!side) return [];
    const tokens = side.split(':');
    const hextets: number[] = [];

    for (let i = 0; i < tokens.length; i += 1) {
      const tok = tokens[i]!;
      if (!tok) return null;
      if (tok.includes('.')) {
        if (!allowEmbeddedV4 || i !== tokens.length - 1) return null;
        const v4 = parseIPv4ToUint32(tok);
        if (v4 === null) return null;
        hextets.push((v4 >>> 16) & 0xffff, v4 & 0xffff);
      } else {
        if (!/^[0-9a-f]{1,4}$/.test(tok)) return null;
        hextets.push(parseInt(tok, 16));
      }
    }
    return hextets;
  };

  let fullHextets: number[];
  if (dblParts.length === 2) {
    const left = parseSide(dblParts[0]!, false);
    const right = parseSide(dblParts[1]!, true);
    if (!left || !right) return null;
    const missing = 8 - (left.length + right.length);
    if (missing < 1) return null;
    fullHextets = [...left, ...Array<number>(missing).fill(0), ...right];
  } else {
    const parsed = parseSide(dblParts[0]!, true);
    if (!parsed || parsed.length !== 8) return null;
    fullHextets = parsed;
  }

  let value = 0n;
  for (const h of fullHextets) {
    value = (value << 16n) | BigInt(h);
  }
  return value & MAX_IPV6;
}

interface IPv6Cidr {
  network: bigint;
  prefix: number;
  mask: bigint;
  reason: string;
}

function v6Cidr(cidr: string, reason: string): IPv6Cidr {
  const [ipStr, prefixStr] = cidr.split('/');
  const prefix = Number(prefixStr);
  const ip = parseIPv6ToBigInt(ipStr ?? '');
  if (ip === null || !Number.isInteger(prefix) || prefix < 0 || prefix > 128) {
    throw new Error(`Invalid IPv6 CIDR definition: ${cidr}`);
  }
  const mask = prefix === 0 ? 0n : (MAX_IPV6 << BigInt(128 - prefix)) & MAX_IPV6;
  return { network: ip & mask, prefix, mask, reason };
}

function isInIPv6Cidr(addr: bigint, cidr: IPv6Cidr): boolean {
  return (addr & cidr.mask) === cidr.network;
}

const IPV6_GLOBAL_UNICAST = v6Cidr('2000::/3', 'Global Unicast Address Space');
const IPV6_V4_MAPPED = v6Cidr('::ffff:0:0/96', 'IPv4-mapped IPv6 (RFC 4291)');
const IPV6_V4_TRANSLATED = v6Cidr('::ffff:0:0:0/96', 'IPv4-translated IPv6 (RFC 2765)');

const DISALLOWED_IPV6_CIDRS: readonly IPv6Cidr[] = [
  v6Cidr('::/128', 'Unspecified (RFC 4291)'),
  v6Cidr('::1/128', 'Loopback (RFC 4291)'),
  v6Cidr('::/96', 'Deprecated IPv4-compatible (RFC 4291)'),
  IPV6_V4_TRANSLATED,
  v6Cidr('64:ff9b::/96', 'NAT64 Well-Known Prefix (RFC 6052)'),
  v6Cidr('64:ff9b:1::/48', 'NAT64 Local-Use (RFC 8215)'),
  v6Cidr('100::/64', 'Discard-Only (RFC 6666)'),
  v6Cidr('100:0:0:1::/64', 'Dummy IPv6 Prefix (RFC 9780)'),
  // Blocks 2001::/32 (Teredo), 2001:2::/48 (Benchmarking), 2001:10::/28 (Deprecated ORCHID),
  // and special-purpose protocol/hash exceptions (not general website destinations).
  v6Cidr('2001::/23', 'IETF Protocol Assignments (RFC 2928 / Teredo / Benchmarking / ORCHID)'),
  v6Cidr('2001:2::/48', 'Benchmarking (RFC 5180)'),
  v6Cidr('2001:db8::/32', 'Documentation (RFC 3849)'),
  v6Cidr('2002::/16', '6to4 Transition (RFC 3056)'),
  v6Cidr('3fff::/20', 'Documentation (RFC 9637)'),
  v6Cidr('5f00::/16', 'Segment Routing SRv6 SIDs (RFC 9602)'),
  v6Cidr('fc00::/7', 'Unique-Local Address (RFC 4193 / 8190)'),
  v6Cidr('fe80::/10', 'Link-Local Unicast (RFC 4291)'),
  v6Cidr('fec0::/10', 'Deprecated Site-Local (RFC 3879)'),
  v6Cidr('ff00::/8', 'Multicast (RFC 4291)'),
];

function isDisallowedIPv6BigInt(addr: bigint): boolean {
  // Handle IPv4-mapped IPv6 strictly by validating the embedded IPv4 address.
  if (isInIPv6Cidr(addr, IPV6_V4_MAPPED)) {
    const embeddedV4 = Number(addr & 0xffffffffn) >>> 0;
    return isDisallowedIPv4Uint32(embeddedV4);
  }

  for (const cidr of DISALLOWED_IPV6_CIDRS) {
    if (isInIPv6Cidr(addr, cidr)) {
      return true;
    }
  }

  // Default-deny anything outside allocated Global Unicast space 2000::/3.
  if (!isInIPv6Cidr(addr, IPV6_GLOBAL_UNICAST)) {
    return true;
  }

  return false;
}

export function isDisallowedIpAddress(ip: string): boolean {
  const cleaned = ip.trim().replace(/^\[|\]$/g, '');
  if (!cleaned || cleaned.includes('%')) return true;

  const v4 = parseIPv4ToUint32(cleaned);
  if (v4 !== null) {
    return isDisallowedIPv4Uint32(v4);
  }

  const v6 = parseIPv6ToBigInt(cleaned);
  if (v6 !== null) {
    return isDisallowedIPv6BigInt(v6);
  }

  // Fail closed on any malformed or unrecognized address format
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

  if (net.isIP(unbracketedHost) !== 0 || unbracketedHost.includes(':')) {
    if (isDisallowedIpAddress(unbracketedHost)) {
      throw new AppError(
        400,
        'BLOCKED_IP',
        'Private, loopback, link-local, special-purpose, and reserved IP addresses are not allowed.'
      );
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

  if (net.isIP(validated.hostname) !== 0 || validated.hostname.includes(':')) {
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
  if (
    !trimmed.startsWith('/') ||
    trimmed.startsWith('//') ||
    trimmed.includes('\\') ||
    trimmed.includes('://') ||
    /[\u0000-\u001f\u007f]/.test(trimmed)
  ) {
    return fallback;
  }
  return trimmed;
}
