import type { Metadata } from "next";
import { connection } from "next/server";

export const metadata: Metadata = { title: "Política de Privacidade" };

// Permite que a rota bloqueie a navegação (não é prerenderizável: precisa
// do nonce do CSP por requisição — ver nota abaixo).
export const instant = false;

/**
 * Página pública exigida pelo Google OAuth para publicar a tela de
 * consentimento em produção (fora do modo "Teste"). O Mofin é uso
 * pessoal/familiar, sem cadastro público — esta página descreve o
 * tratamento de dados real do app.
 */
export default async function PrivacyPolicyPage() {
  // Ver nota em `(public)/login/page.tsx`: precisa ser dinâmica para o nonce
  // do CSP (gerado por requisição em proxy.ts) bater com o HTML servido.
  await connection();

  return (
    <div className="mx-auto max-w-2xl px-4 py-12">
      <article className="space-y-6 text-sm leading-relaxed">
        <h1 className="text-2xl font-semibold">Política de Privacidade — Mofin</h1>
        <p className="text-muted-foreground">Última atualização: dezembro de 2026.</p>

        <p>
          O Mofin é um aplicativo de controle financeiro de uso pessoal e familiar. Não há
          cadastro público: o acesso é restrito a pessoas convidadas explicitamente pelo
          proprietário da carteira (owner).
        </p>

        <section className="space-y-2">
          <h2 className="text-lg font-semibold">Quais dados coletamos</h2>
          <ul className="list-disc space-y-1 pl-5">
            <li>E-mail e nome (via login com Google ou código por e-mail).</li>
            <li>
              Lançamentos financeiros inseridos manualmente, por importação de extratos (CSV/OFX)
              ou via assistente de WhatsApp integrado por API própria do usuário.
            </li>
            <li>
              Metadados de uso necessários ao funcionamento do app (ex.: data de criação de
              registros, preferências de carteira).
            </li>
          </ul>
        </section>

        <section className="space-y-2">
          <h2 className="text-lg font-semibold">Como usamos os dados</h2>
          <p>
            Os dados são usados exclusivamente para operar as funcionalidades do app: lançamentos,
            categorização, orçamentos, relatórios e lembretes de contas a pagar, dentro da
            carteira à qual a pessoa pertence. Não compartilhamos, vendemos ou usamos esses dados
            para publicidade.
          </p>
        </section>

        <section className="space-y-2">
          <h2 className="text-lg font-semibold">Autenticação via Google</h2>
          <p>
            Ao entrar com o Google, solicitamos apenas os escopos <code>openid</code>,{" "}
            <code>email</code> e <code>profile</code> — usados somente para identificar a pessoa
            usuária e autorizar o acesso à carteira correspondente. Nenhum outro dado da conta
            Google é acessado.
          </p>
        </section>

        <section className="space-y-2">
          <h2 className="text-lg font-semibold">Armazenamento e segurança</h2>
          <p>
            Os dados ficam em um banco de dados Postgres gerenciado (Neon), com conexão
            criptografada (TLS) e isolamento por carteira a nível de banco de dados. Chaves de API
            usadas pela integração com o assistente de WhatsApp são armazenadas apenas como hash,
            nunca em texto puro.
          </p>
        </section>

        <section className="space-y-2">
          <h2 className="text-lg font-semibold">Exclusão de dados</h2>
          <p>
            A pessoa usuária pode solicitar a exclusão da própria conta e dos dados associados a
            qualquer momento, diretamente ao proprietário da carteira.
          </p>
        </section>

        <section className="space-y-2">
          <h2 className="text-lg font-semibold">Contato</h2>
          <p>Dúvidas sobre esta política podem ser enviadas ao e-mail de contato do app.</p>
        </section>
      </article>
    </div>
  );
}
