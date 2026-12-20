import { createSerwistRoute } from "@serwist/turbopack";

/**
 * Compila e serve o service worker (`src/app/sw.ts`) sob demanda — é
 * como o Serwist funciona com Turbopack (sem o plugin de webpack do
 * `@serwist/next`). Servido em `/serwist/sw.js` (ver `swUrl` no
 * `SerwistProvider` em `src/app/layout.tsx`).
 */
export const { dynamic, dynamicParams, revalidate, generateStaticParams, GET } =
  createSerwistRoute({
    swSrc: "src/app/sw.ts",
    // `esbuild` nativo já está disponível no projeto (transitivo de outra
    // dependência); evita puxar `esbuild-wasm` só para isso.
    useNativeEsbuild: true,
  });
