import { readFile } from "node:fs/promises";
import path from "node:path";
import { BookOpen } from "lucide-react";
import { marked } from "marked";
import type { Metadata } from "next";
import { connection } from "next/server";

export const metadata: Metadata = { title: "Documentação da API" };

// Precisa ser dinâmica para o nonce do CSP (gerado por requisição em
// proxy.ts) bater com o HTML servido — ver nota em `(public)/login/page.tsx`.
export const instant = false;

const proseClass =
  "space-y-4 text-sm leading-relaxed " +
  "[&_h1]:mt-6 [&_h1]:text-xl [&_h1]:font-semibold [&_h1]:first:mt-0 " +
  "[&_h2]:mt-8 [&_h2]:text-lg [&_h2]:font-semibold [&_h2]:border-t [&_h2]:border-border [&_h2]:pt-6 " +
  "[&_h3]:mt-6 [&_h3]:text-base [&_h3]:font-semibold " +
  "[&_p]:text-muted-foreground [&_li]:text-muted-foreground " +
  "[&_a]:text-primary [&_a]:underline [&_a]:underline-offset-2 " +
  "[&_ul]:list-disc [&_ul]:pl-5 [&_ol]:list-decimal [&_ol]:pl-5 " +
  "[&_code]:rounded [&_code]:bg-muted [&_code]:px-1 [&_code]:py-0.5 [&_code]:text-xs " +
  "[&_pre]:overflow-x-auto [&_pre]:rounded-lg [&_pre]:bg-muted [&_pre]:p-3 [&_pre]:text-xs [&_pre_code]:bg-transparent [&_pre_code]:p-0 " +
  "[&_table]:w-full [&_table]:border-collapse [&_table]:text-xs " +
  "[&_th]:border-b [&_th]:border-border [&_th]:px-2 [&_th]:py-1.5 [&_th]:text-left [&_th]:font-medium " +
  "[&_td]:border-b [&_td]:border-border [&_td]:px-2 [&_td]:py-1.5 [&_td]:align-top [&_td]:text-muted-foreground " +
  "[&_hr]:my-6 [&_hr]:border-border";

/**
 * Documentação pública da API v1 (link divulgável sem login — quem já tem
 * uma chave, como o assistente de WhatsApp, não precisa entrar no app para
 * consultar). Risco: baixo (o próprio `docs/API.md` já não traz segredos,
 * só o formato dos endpoints; a chave em si continua exigida em cada
 * chamada).
 */
export default async function ApiDocsPage() {
  await connection();
  const raw = await readFile(path.join(process.cwd(), "docs", "API.md"), "utf-8");
  const html = await marked.parse(raw);

  return (
    <div className="mx-auto max-w-2xl space-y-6 px-4 py-12">
      <header className="flex items-start gap-3">
        <span className="flex size-10 shrink-0 items-center justify-center rounded-full bg-accent text-accent-foreground">
          <BookOpen className="size-5" aria-hidden="true" />
        </span>
        <div className="min-w-0 space-y-1">
          <h1 className="text-lg font-semibold">Documentação da API — Mofin</h1>
          <p className="text-sm text-muted-foreground">
            Referência completa para quem tem uma chave de API (ex.: o assistente de WhatsApp): autenticação,
            escopos, erros e todos os endpoints.
          </p>
        </div>
      </header>

      <article className={proseClass} dangerouslySetInnerHTML={{ __html: html }} />
    </div>
  );
}
