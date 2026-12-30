import { describe, expect, it } from 'vitest';
import {
  assertSameOrigin,
  isDisallowedIpAddress,
  normalizeCanonicalSiteUrl,
  parseAndValidatePublicUrl,
  sanitizeInternalRedirectPath,
  validatePublicUrlWithDns,
} from '@/lib/security/url-guard';

describe('URL SSRF Guard & Same-Origin Policy', () => {
  it('allows valid public http and https URLs and normalizes canonical origin', () => {
    const result = normalizeCanonicalSiteUrl('https://Example.COM/some/page?a=1#top');
    expect(result.canonicalUrl).toBe('https://example.com');
    expect(result.canonicalOrigin).toBe('https://example.com');
    expect(result.hostname).toBe('example.com');
  });

  it('rejects unsupported protocols', () => {
    expect(() => parseAndValidatePublicUrl('file:///etc/passwd')).toThrow();
    expect(() => parseAndValidatePublicUrl('ftp://example.com/file')).toThrow();
    expect(() => parseAndValidatePublicUrl('javascript:alert(1)')).toThrow();
  });

  it('rejects localhost, internal, and metadata hosts', () => {
    expect(() => parseAndValidatePublicUrl('http://localhost/admin')).toThrow();
    expect(() => parseAndValidatePublicUrl('http://sub.localhost/')).toThrow();
    expect(() => parseAndValidatePublicUrl('http://metadata.google.internal/computeMetadata/v1/')).toThrow();
    expect(() => parseAndValidatePublicUrl('http://intranet/')).toThrow();
  });

  it('rejects embedded credentials and restricted ports', () => {
    expect(() => parseAndValidatePublicUrl('https://user:pass@example.com/')).toThrow();
    expect(() => parseAndValidatePublicUrl('https://example.com:8443/')).toThrow();
    expect(() => parseAndValidatePublicUrl('http://example.com:22/')).toThrow();
  });

  describe('parameterized IPv4 special-purpose & boundary matrix', () => {
    const disallowedIpv4: Array<[string, string]> = [
      ['0.0.0.0', 'unspecified'],
      ['0.255.255.255', 'this-network boundary'],
      ['10.0.0.0', 'RFC1918 10/8 start'],
      ['10.255.255.255', 'RFC1918 10/8 end'],
      ['100.64.0.0', 'CGNAT 100.64/10 start'],
      ['100.127.255.255', 'CGNAT 100.64/10 end'],
      ['127.0.0.1', 'loopback'],
      ['127.255.255.254', 'loopback end'],
      ['169.254.169.254', 'cloud metadata link-local'],
      ['172.16.0.0', 'RFC1918 172.16/12 start'],
      ['172.31.255.255', 'RFC1918 172.16/12 end'],
      ['192.0.0.1', 'IETF protocol assignments'],
      ['192.0.2.1', 'TEST-NET-1'],
      ['192.88.99.0', '6to4 relay anycast start (conservative deny)'],
      ['192.88.99.2', '6to4 relay anycast specific'],
      ['192.88.99.255', '6to4 relay anycast end'],
      ['192.168.1.1', 'RFC1918 192.168/16'],
      ['198.18.0.0', 'benchmarking start'],
      ['198.19.255.255', 'benchmarking end'],
      ['198.51.100.1', 'TEST-NET-2'],
      ['203.0.113.1', 'TEST-NET-3'],
      ['224.0.0.1', 'multicast start'],
      ['240.0.0.1', 'reserved future use'],
      ['255.255.255.255', 'limited broadcast'],
      ['0127.0.0.1', 'malformed leading zero'],
      ['999.1.1.1', 'malformed octet'],
      ['1.2.3', 'short IPv4'],
    ];

    const allowedIpv4: Array<[string, string]> = [
      ['1.1.1.1', 'Cloudflare public DNS'],
      ['8.8.8.8', 'Google public DNS'],
      ['93.184.216.34', 'example.com'],
      ['100.63.255.255', 'just below CGNAT'],
      ['100.128.0.0', 'just above CGNAT'],
      ['172.15.255.255', 'just below RFC1918 172.16/12'],
      ['172.32.0.0', 'just above RFC1918 172.16/12'],
      ['192.88.98.255', 'just below 192.88.99/24'],
      ['192.88.100.0', 'just above 192.88.99/24'],
      ['198.17.255.255', 'just below benchmarking'],
      ['198.20.0.0', 'just above benchmarking'],
    ];

    it.each(disallowedIpv4)('blocks IPv4 %s (%s)', (ip) => {
      expect(isDisallowedIpAddress(ip)).toBe(true);
    });

    it.each(allowedIpv4)('allows public IPv4 %s (%s)', (ip) => {
      expect(isDisallowedIpAddress(ip)).toBe(false);
    });
  });

  describe('parameterized IPv6 special-purpose, compressed/expanded & mapped matrix', () => {
    const disallowedIpv6: Array<[string, string]> = [
      ['::', 'unspecified compressed'],
      ['0000:0000:0000:0000:0000:0000:0000:0000', 'unspecified expanded'],
      ['::1', 'loopback compressed'],
      ['0:0:0:0:0:0:0:1', 'loopback expanded'],
      ['::127.0.0.1', 'IPv4-compatible deprecated ::/96'],
      ['::93.184.216.34', 'IPv4-compatible deprecated ::/96 public v4'],
      ['::ffff:127.0.0.1', 'IPv4-mapped loopback dotted'],
      ['::ffff:7f00:1', 'IPv4-mapped loopback hex'],
      ['0:0:0:0:0:ffff:10.0.0.1', 'IPv4-mapped private expanded'],
      ['::ffff:169.254.169.254', 'IPv4-mapped metadata'],
      ['::ffff:192.88.99.2', 'IPv4-mapped 192.88.99/24'],
      ['::ffff:0:127.0.0.1', 'IPv4-translated ::ffff:0:0:0/96'],
      ['64:ff9b::127.0.0.1', 'NAT64 well-known prefix 64:ff9b::/96'],
      ['64:ff9b::93.184.216.34', 'NAT64 well-known prefix public v4'],
      ['64:ff9b:1::1', 'NAT64 local-use 64:ff9b:1::/48'],
      ['100::', 'discard-only 100::/64 start'],
      ['100::1', 'discard-only 100::/64'],
      ['0100:0000:0000:0000:ffff:ffff:ffff:ffff', 'discard-only expanded end'],
      ['100:0:0:1::', 'dummy IPv6 prefix RFC 9780 start'],
      ['100:0:0:1::abcd', 'dummy IPv6 prefix RFC 9780'],
      ['2001::1', '2001::/23 Teredo/special conservative deny'],
      ['2001:01ff:ffff:ffff:ffff:ffff:ffff:ffff', '2001::/23 end'],
      ['2001:2::1', 'benchmarking 2001:2::/48'],
      ['2001:db8::1', 'documentation 2001:db8::/32'],
      ['2002:7f00:0001::1', '6to4 2002::/16'],
      ['3fff::', 'documentation RFC 9637 3fff::/20 start'],
      ['3fff:0fff:ffff:ffff:ffff:ffff:ffff:ffff', 'documentation RFC 9637 3fff::/20 end'],
      ['5f00::1', 'SRv6 SIDs RFC 9602 5f00::/16'],
      ['fc00::1', 'ULA fc00::/7 start'],
      ['fd12:3456:789a::1', 'ULA fd00::/8'],
      ['fe80::1', 'link-local fe80::/10'],
      ['fe80::1%eth0', 'zone identifier'],
      ['fec0::1', 'deprecated site-local fec0::/10'],
      ['ff02::1', 'multicast ff00::/8'],
      ['1fff:ffff:ffff:ffff:ffff:ffff:ffff:ffff', 'below 2000::/3 default-deny'],
      ['4000::1', 'above 2000::/3 default-deny'],
      ['2001::bad::1', 'double compression malformed'],
      ['2001:gggg::1', 'invalid hex'],
    ];

    const allowedIpv6: Array<[string, string]> = [
      ['2606:2800:220:1:248:1893:25c8:1946', 'example.com public IPv6'],
      ['2001:4860:4860::8888', 'Google public DNS (above 2001::/23)'],
      ['2606:4700:4700::1111', 'Cloudflare public DNS'],
      ['3ffe:ffff:ffff:ffff:ffff:ffff:ffff:ffff', 'just below 3fff::/20 (within 2000::/3)'],
      ['::ffff:93.184.216.34', 'IPv4-mapped globally reachable public IPv4'],
    ];

    it.each(disallowedIpv6)('blocks IPv6 %s (%s)', (ip) => {
      expect(isDisallowedIpAddress(ip)).toBe(true);
    });

    it.each(allowedIpv6)('allows public IPv6 %s (%s)', (ip) => {
      expect(isDisallowedIpAddress(ip)).toBe(false);
    });
  });

  it('rejects hostnames that resolve to ANY private address', async () => {
    await expect(
      validatePublicUrlWithDns('https://rebind.example.com/', async () => [
        { address: '93.184.216.34', family: 4 },
        { address: '169.254.169.254', family: 4 },
      ])
    ).rejects.toMatchObject({ code: 'BLOCKED_RESOLVED_IP' });

    const ok = await validatePublicUrlWithDns('https://public.example.com/about', async () => [
      { address: '93.184.216.34', family: 4 },
    ]);
    expect(ok.origin).toBe('https://public.example.com');
  });

  it('enforces exact same-origin scan policy', () => {
    expect(() => assertSameOrigin('https://example.com/about', 'https://example.com')).not.toThrow();
    expect(() => assertSameOrigin('https://example.com/products/123?x=1', 'https://example.com')).not.toThrow();
    expect(() => assertSameOrigin('http://example.com/', 'https://example.com')).toThrow();
    expect(() => assertSameOrigin('https://www.example.com/', 'https://example.com')).toThrow();
    expect(() => assertSameOrigin('https://evil.com/', 'https://example.com')).toThrow();
  });

  it('prevents open redirects', () => {
    expect(sanitizeInternalRedirectPath('/dashboard')).toBe('/dashboard');
    expect(sanitizeInternalRedirectPath('//evil.com')).toBe('/dashboard');
    expect(sanitizeInternalRedirectPath('https://evil.com')).toBe('/dashboard');
    expect(sanitizeInternalRedirectPath('/\\evil.com')).toBe('/dashboard');
  });
});
