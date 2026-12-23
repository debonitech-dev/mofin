/**
 * Headers de segurança (ver .omc/plans/autopilot-impl.md §7.6).
 *
 * `getStaticSecurityHeaders` é consumido por `next.config.ts` (headers()
 * assíncrono, aplicados em toda rota) e cobre tudo que não depende de nonce
 * por requisição. O Content-Security-Policy, que precisa de um nonce novo a
 * cada requisição, é construído por `buildCspHeaderValue` e aplicado em
 * `src/proxy.ts` — nunca aqui, para não divergir dos dois lugares.
 */

export type HttpHeader = {
  key: string;
  value: string;
};

/**
 * Headers estáticos (iguais em toda requisição). Não inclui CSP: aquele é
 * dinâmico (nonce) e vive em `proxy.ts`.
 */
export function getStaticSecurityHeaders(): HttpHeader[] {
  return [
    { key: 'X-Content-Type-Options', value: 'nosniff' },
    { key: 'Referrer-Policy', value: 'strict-origin-when-cross-origin' },
    { key: 'X-Frame-Options', value: 'DENY' },
    {
      key: 'Permissions-Policy',
      value: [
        'accelerometer=()',
        'camera=()',
        'geolocation=()',
        'gyroscope=()',
        'magnetometer=()',
        'microphone=()',
        'payment=()',
        'usb=()',
        'interest-cohort=()',
      ].join(', '),
    },
  ];
}

/**
 * Monta o valor do header Content-Security-Policy para a requisição atual.
 * `nonce` deve ser gerado por requisição (ver `src/proxy.ts`); nunca reusado.
 *
 * - `default-src 'self'`
 * - `img-src 'self' data: https://lh3.googleusercontent.com` (avatar do Google)
 * - `frame-src https://connect.pluggy.ai` (widget de conexão bancária, `pluggy-connect-sdk`)
 * - `frame-ancestors 'none'`
 * - scripts liberados só com o nonce da requisição
 * - `style-src` usa `'unsafe-inline'`: o nonce de CSP não cobre o atributo
 *   `style="..."` (só `<style>`/`<link>`), que é como a UI (Base UI /
 *   Floating UI) posiciona popovers/diálogos dinamicamente. Dar nonce a
 *   `style-src` nunca teria funcionado para esse caso — manter o nonce lá
 *   só bloqueava esses estilos sem ganho real de segurança.
 */
export function buildCspHeaderValue(nonce: string, isDev: boolean): string {
  const header = `
    default-src 'self';
    script-src 'self' 'nonce-${nonce}' 'strict-dynamic'${isDev ? " 'unsafe-eval'" : ''};
    style-src 'self' 'unsafe-inline';
    img-src 'self' data: https://lh3.googleusercontent.com;
    font-src 'self';
    connect-src 'self';
    frame-src https://connect.pluggy.ai;
    object-src 'none';
    base-uri 'self';
    form-action 'self';
    frame-ancestors 'none';
    upgrade-insecure-requests;
  `;

  return header.replace(/\s{2,}/g, ' ').trim();
}
