import { SerwistProvider } from "@serwist/turbopack/react";
import type { Metadata, Viewport } from "next";
import { JetBrains_Mono, Manrope } from "next/font/google";
import { headers } from "next/headers";
import { InstallPrompt } from "@/components/install-prompt";
import "./globals.css";

const manrope = Manrope({
  variable: "--font-sans",
  subsets: ["latin"],
  weight: ["400", "500", "600", "700", "800"],
});

const jetbrainsMono = JetBrains_Mono({
  variable: "--font-geist-mono",
  subsets: ["latin"],
  weight: ["400", "500", "600", "700"],
});

export const metadata: Metadata = {
  title: {
    default: "Mofin",
    template: "%s · Mofin",
  },
  description:
    "Finanças pessoais e familiares: contas, lançamentos, orçamentos e recorrentes em um só lugar.",
  manifest: "/manifest.webmanifest",
  appleWebApp: {
    capable: true,
    statusBarStyle: "default",
    title: "Mofin",
  },
};

export const viewport: Viewport = {
  width: "device-width",
  initialScale: 1,
  viewportFit: "cover",
  interactiveWidget: "resizes-content",
  themeColor: [
    { media: "(prefers-color-scheme: light)", color: "#1b2340" },
    { media: "(prefers-color-scheme: dark)", color: "#10152b" },
  ],
};

/**
 * Aplica o tema salvo (ou a preferência do sistema) antes da primeira
 * pintura, para evitar flash de tema errado (FOUC). Não depende de
 * nenhuma dependência externa (sem next-themes): lê/grava apenas
 * `localStorage["theme"]` com valores "light" | "dark" | "system".
 */
const THEME_INIT_SCRIPT = `
(function () {
  try {
    var stored = localStorage.getItem("theme");
    var dark =
      stored === "dark" ||
      (stored !== "light" &&
        window.matchMedia("(prefers-color-scheme: dark)").matches);
    document.documentElement.classList.toggle("dark", dark);
  } catch (_) {}
})();
`;

/**
 * Aplica, antes da primeira pintura, se os valores monetários devem nascer
 * ocultos (botão "olho" — ver `hide-values-toggle.tsx`), para evitar um
 * flash do saldo visível antes do JS hidratar. Mesmo padrão do tema: só
 * `localStorage["hideValues"]`, sem dependência externa.
 */
const HIDE_VALUES_INIT_SCRIPT = `
(function () {
  try {
    if (localStorage.getItem("hideValues") === "true") {
      document.documentElement.classList.add("hide-values");
    }
  } catch (_) {}
})();
`;

export default async function RootLayout({ children }: LayoutProps<"/">) {
  // O nonce do CSP é gerado por requisição em `proxy.ts` e propagado via o
  // header `x-nonce` (ver nota lá). Sem ele aqui, este script inline nunca
  // teria nonce e o CSP (`strict-dynamic`) o bloquearia sempre — isso também
  // força esta árvore inteira a ser renderizada por requisição, o que é
  // necessário: o nonce muda a cada request (ver docs do Next.js sobre CSP).
  const nonce = (await headers()).get("x-nonce") ?? undefined;

  return (
    <html
      lang="pt-BR"
      className={`${manrope.variable} ${jetbrainsMono.variable} h-full antialiased`}
      suppressHydrationWarning
    >
      <head>
        <script nonce={nonce} dangerouslySetInnerHTML={{ __html: THEME_INIT_SCRIPT }} />
        <script nonce={nonce} dangerouslySetInnerHTML={{ __html: HIDE_VALUES_INIT_SCRIPT }} />
      </head>
      <body className="min-h-full flex flex-col bg-background text-foreground" suppressHydrationWarning>
        <SerwistProvider swUrl="/serwist/sw.js" disable={process.env.NODE_ENV !== "production"}>
          {children}
        </SerwistProvider>
        <InstallPrompt />
      </body>
    </html>
  );
}
