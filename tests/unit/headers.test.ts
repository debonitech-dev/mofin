import { describe, expect, it } from 'vitest';
import { buildCspHeaderValue, getStaticSecurityHeaders } from '@/server/security/headers';

describe('getStaticSecurityHeaders', () => {
  it('inclui todos os headers de segurança exigidos pelo plano (§7.6)', () => {
    const headers = getStaticSecurityHeaders();
    const byKey = Object.fromEntries(headers.map((h) => [h.key, h.value]));

    expect(byKey['X-Content-Type-Options']).toBe('nosniff');
    expect(byKey['Referrer-Policy']).toBe('strict-origin-when-cross-origin');
    expect(byKey['X-Frame-Options']).toBe('DENY');
    expect(byKey['Permissions-Policy']).toContain('camera=()');
    expect(byKey['Permissions-Policy']).toContain('geolocation=()');
  });

  it('não inclui Content-Security-Policy (fica a cargo do proxy, que tem o nonce)', () => {
    const headers = getStaticSecurityHeaders();
    expect(headers.some((h) => h.key === 'Content-Security-Policy')).toBe(false);
  });
});

describe('buildCspHeaderValue', () => {
  it('contém default-src self, frame-ancestors none e img-src do Google avatar', () => {
    const csp = buildCspHeaderValue('abc123', false);
    expect(csp).toContain("default-src 'self'");
    expect(csp).toContain("frame-ancestors 'none'");
    expect(csp).toContain('https://lh3.googleusercontent.com');
  });

  it('usa o nonce em script-src e style-src em produção', () => {
    const csp = buildCspHeaderValue('abc123', false);
    expect(csp).toContain("'nonce-abc123'");
    expect(csp).not.toContain("'unsafe-inline'");
    expect(csp).not.toContain("'unsafe-eval'");
  });

  it('em dev permite unsafe-eval (React) e não força nonce no style-src', () => {
    const csp = buildCspHeaderValue('xyz789', true);
    expect(csp).toContain("'unsafe-eval'");
    expect(csp).toContain("style-src 'self' 'unsafe-inline'");
  });

  it('não contém quebras de linha nem espaços duplicados', () => {
    const csp = buildCspHeaderValue('n0nc3', false);
    expect(csp).not.toMatch(/\n/);
    expect(csp).not.toMatch(/\s{2,}/);
  });
});
