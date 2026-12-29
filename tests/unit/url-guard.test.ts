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

  it('blocks private, loopback, link-local, metadata, and IPv4-mapped IPv6 addresses', () => {
    expect(isDisallowedIpAddress('127.0.0.1')).toBe(true);
    expect(isDisallowedIpAddress('10.0.0.5')).toBe(true);
    expect(isDisallowedIpAddress('172.16.0.1')).toBe(true);
    expect(isDisallowedIpAddress('192.168.1.1')).toBe(true);
    expect(isDisallowedIpAddress('169.254.169.254')).toBe(true);
    expect(isDisallowedIpAddress('::1')).toBe(true);
    expect(isDisallowedIpAddress('::ffff:127.0.0.1')).toBe(true);
    expect(isDisallowedIpAddress('::ffff:7f00:1')).toBe(true);
    expect(isDisallowedIpAddress('fe80::1')).toBe(true);
    expect(isDisallowedIpAddress('fd12:3456:789a::1')).toBe(true);
    expect(isDisallowedIpAddress('93.184.216.34')).toBe(false);
    expect(isDisallowedIpAddress('2606:2800:220:1:248:1893:25c8:1946')).toBe(false);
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
