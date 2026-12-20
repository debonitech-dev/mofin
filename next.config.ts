import type { NextConfig } from "next";
import { withSerwist } from "@serwist/turbopack";
import { getStaticSecurityHeaders } from "./src/server/security/headers";

const nextConfig: NextConfig = {
  /* config options here */
  cacheComponents: true,
  partialPrefetching: true,
  turbopack: {
    rules: {
      "*.css": {
        loaders: ["@tailwindcss/turbopack"],
        as: "*.css",
      },
    },
  },
  // Headers de segurança (ver .omc/plans/autopilot-impl.md §7.6). O
  // Content-Security-Policy (precisa de nonce por requisição) é aplicado em
  // src/proxy.ts, não aqui.
  async headers() {
    return [
      {
        source: "/(.*)",
        headers: getStaticSecurityHeaders(),
      },
    ];
  },
};

// SERWIST_WRAP_HERE
// O build desta app usa Turbopack (ver `turbopack` acima e os scripts em
// package.json) — por isso o wrapper é @serwist/turbopack, não
// @serwist/next (que depende do compilador webpack e não funciona aqui).
// A compilação do service worker (swSrc) acontece na rota
// src/app/serwist/[path]/route.ts; a estratégia de cache (só estáticos,
// nada autenticado) é definida inteiramente em src/app/sw.ts.
export default withSerwist(nextConfig);
