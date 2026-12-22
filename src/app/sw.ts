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

// ---------------------------------------------------------------------------
// Web Push — payload enviado por `src/server/notifications/push.ts`:
// `{ title, body, url }`. Só exibe e navega; nada é cacheado aqui.
// ---------------------------------------------------------------------------

interface PushPayload {
  title?: unknown;
  body?: unknown;
  url?: unknown;
}

/** Aceita só caminhos internos do app (nunca uma URL externa vinda do payload). */
function safeAppPath(url: unknown): string {
  return typeof url === "string" && url.startsWith("/") && !url.startsWith("//") ? url : "/dashboard";
}

self.addEventListener("push", (event) => {
  let payload: PushPayload = {};
  try {
    payload = (event.data?.json() ?? {}) as PushPayload;
  } catch {
    payload = { body: event.data?.text() };
  }
  const title = typeof payload.title === "string" && payload.title ? payload.title : "Mofin";
  const body = typeof payload.body === "string" ? payload.body : "";
  event.waitUntil(
    self.registration.showNotification(title, {
      body,
      // Ícone grande (colorido) exibido no corpo da notificação.
      icon: "/brand/icon-512.png",
      // Android desenha o "badge" da barra de status usando só o canal alfa
      // da imagem (vira silhueta monocromática) — por isso não reaproveitamos
      // o ícone colorido aqui: sem badge próprio, o navegador cai no ícone
      // pequeno padrão em vez de um quadrado sólido feio.
      data: { url: safeAppPath(payload.url) },
    }),
  );
});

self.addEventListener("notificationclick", (event) => {
  event.notification.close();
  const path = safeAppPath((event.notification.data as { url?: unknown } | null)?.url);
  const target = new URL(path, self.location.origin).href;

  event.waitUntil(
    (async () => {
      const windows = await self.clients.matchAll({ type: "window", includeUncontrolled: true });
      // Janela já aberta exatamente nessa tela: só foca.
      const exact = windows.find((c) => c.url === target);
      if (exact) {
        await exact.focus();
        return;
      }
      // Outra janela do app aberta: navega até a tela e foca (evita abrir abas duplicadas).
      const sameOrigin = windows.find((c) => new URL(c.url).origin === self.location.origin);
      if (sameOrigin) {
        const navigated = await sameOrigin.navigate(target).catch(() => null);
        await (navigated ?? sameOrigin).focus();
        return;
      }
      await self.clients.openWindow(target);
    })(),
  );
});
