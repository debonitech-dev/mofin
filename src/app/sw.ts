/// <reference lib="esnext" />
/// <reference lib="webworker" />
/**
 * Service worker do PWA — cacheia **somente estáticos** (JS/CSS com hash
 * do Next, fontes, imagens e os ícones/manifest do app). Nunca cacheia
 * navegação de página, `/api/**` ou qualquer resposta que possa conter
 * dados autenticados da carteira: essas rotas simplesmente não têm
 * handler aqui, então seguem direto para a rede (comportamento padrão
 * sem service worker). Por isso não usamos o `defaultCache` do Serwist
 * (que inclui páginas/RSC) — a lista de rotas abaixo é escrita à mão.
 *
 * Compilado sob demanda pela rota `src/app/serwist/[path]/route.ts`
 * (Turbopack não roda o plugin de webpack do `@serwist/next`).
 */
import type { PrecacheEntry, RuntimeCaching, SerwistGlobalConfig } from "serwist";
import { CacheFirst, ExpirationPlugin, Serwist } from "serwist";

declare global {
  interface WorkerGlobalScope extends SerwistGlobalConfig {
    __SW_MANIFEST: (PrecacheEntry | string)[] | undefined;
  }
}

declare const self: ServiceWorkerGlobalScope;

const staticAssetsOnly: RuntimeCaching[] = [
  {
    // JS/CSS versionados por hash pelo Next — seguros para cache longo.
    matcher: /\/_next\/static\/.*/i,
    handler: new CacheFirst({
      cacheName: "static-js-css",
      plugins: [new ExpirationPlugin({ maxEntries: 128, maxAgeSeconds: 60 * 60 * 24 * 30 })],
    }),
  },
  {
    matcher: ({ request }) => request.destination === "font",
    handler: new CacheFirst({
      cacheName: "static-fonts",
      plugins: [new ExpirationPlugin({ maxEntries: 32, maxAgeSeconds: 60 * 60 * 24 * 365 })],
    }),
  },
  {
    matcher: ({ request, url }) =>
      request.destination === "image" || /^\/icon(\/.*)?$|^\/apple-icon$|^\/favicon\.ico$/i.test(url.pathname),
    handler: new CacheFirst({
      cacheName: "static-images",
      plugins: [new ExpirationPlugin({ maxEntries: 64, maxAgeSeconds: 60 * 60 * 24 * 30 })],
    }),
  },
  {
    matcher: /^\/manifest\.webmanifest$/i,
    handler: new CacheFirst({
      cacheName: "static-manifest",
      plugins: [new ExpirationPlugin({ maxEntries: 1, maxAgeSeconds: 60 * 60 * 24 * 7 })],
    }),
  },
];

const serwist = new Serwist({
  precacheEntries: self.__SW_MANIFEST,
  skipWaiting: true,
  clientsClaim: true,
  navigationPreload: false,
  runtimeCaching: staticAssetsOnly,
});

serwist.addEventListeners();
