# Mofin

App de finanças pessoais e familiares, no estilo Mobills. Permite controlar contas, lançamentos, categorias, orçamentos, recorrências e contas a pagar, com importação de extratos CSV e OFX. Uma carteira é compartilhada por uma família, com membros e convites.

Um assistente externo de WhatsApp integra-se ao app pela API v1 (`/api/v1`), com chave de API pessoal por membro — veja o [quick start da API](docs/API.md#quick-start).

## Implantar / hospedar

Guia completo (gratuito, passo a passo) em [`docs/DEPLOY.md`](docs/DEPLOY.md): Vercel Hobby + Neon Postgres + Upstash Redis + Google OAuth + Gmail SMTP, sem custo para uma carteira familiar.

## Stack

| Área | Tecnologia |
|---|---|
| Framework | Next.js 16 (App Router), React 19, TypeScript |
| UI | Tailwind CSS 4, componentes estilo shadcn/ui, Recharts, Sonner |
| Banco | PostgreSQL (Neon) com Drizzle ORM |
| Autenticação | Auth.js v5 (Google OAuth e código OTP de 6 dígitos por e-mail) |
| E-mail | Nodemailer via SMTP (Gmail) |
| Rate limit | Upstash Redis (`@upstash/ratelimit`) |
| PWA | Serwist (service worker) |
| Testes | Vitest com PGlite (Postgres em WASM), Playwright para e2e |
| Hospedagem | Vercel (plano Hobby) |

## Pré-requisitos

- Node.js 20.9 ou superior (exigido pelo Next.js 16)
- npm
- Um banco Postgres para desenvolvimento. Use um banco Neon de desenvolvimento ou o seu próprio Postgres

## Rodando localmente

### 1. Instalar dependências

```bash
npm install
```

### 2. Configurar variáveis de ambiente

Copie o arquivo de exemplo e preencha os valores:

```bash
cp .env.example .env.local
```

O arquivo `.env.example` lista todas as variáveis e não contém valores. Principais grupos:

| Grupo | Variáveis |
|---|---|
| Banco | `DATABASE_URL`, `DATABASE_URL_UNPOOLED` |
| Auth.js | `AUTH_SECRET`, `AUTH_GOOGLE_ID`, `AUTH_GOOGLE_SECRET`, `AUTH_TRUST_HOST` |
| SMTP | `SMTP_HOST`, `SMTP_PORT`, `SMTP_USER`, `SMTP_PASSWORD`, `EMAIL_FROM` |
| Redis | `UPSTASH_REDIS_REST_URL`, `UPSTASH_REDIS_REST_TOKEN` (aceita também `KV_REST_API_URL` e `KV_REST_API_TOKEN`) |
| API | `API_KEY_PEPPER` |
| Cron | `CRON_SECRET` |
| App | `BOOTSTRAP_OWNER_EMAIL`, `APP_TIMEZONE` |
| Sentry (opcional) | `SENTRY_DSN`, `NEXT_PUBLIC_SENTRY_DSN` |

Gere segredos aleatórios com `openssl rand -base64 32` (ou o equivalente no Node) para `AUTH_SECRET`, `API_KEY_PEPPER` e `CRON_SECRET`.

Atenção: `.env.local` contém segredos e já está no `.gitignore`. Não o compartilhe nem o cole em chats.

O `src/env.ts` valida as variáveis na primeira utilização. Se alguma obrigatória faltar, a mensagem cita apenas o nome.

Para o login por código em desenvolvimento, sem SMTP real, use `AUTH_TEST_MAILBOX=1`. Essa mailbox em memória só funciona fora da Vercel. A rota `/api/test-mailbox` responde 404 quando ela está desligada.

### 3. Rodar as migrações

```bash
npm run db:migrate
```

As migrações ficam em `src/server/db/drizzle/`. O `drizzle.config.ts` usa `DATABASE_URL_UNPOOLED` e, se ela não existir, `DATABASE_URL`.

Para gerar uma nova migração depois de alterar o schema em `src/server/db/schema/`:

```bash
npm run db:generate
```

### 4. Iniciar o servidor de desenvolvimento

```bash
npm run dev
```

Acesse [http://localhost:3000](http://localhost:3000). O login Google local exige o redirect `http://localhost:3000/api/auth/callback/google` cadastrado no Google Cloud.

## Scripts

| Comando | Função |
|---|---|
| `npm run dev` | Servidor de desenvolvimento |
| `npm run build` | Build de produção |
| `npm run start` | Servidor de produção (após o build) |
| `npm run lint` | ESLint (inclui as regras de isolamento do DAL) |
| `npm run typecheck` | Checagem de tipos com `tsc --noEmit` |
| `npm run test` | Testes unitários e de integração (Vitest, sem banco externo) |
| `npm run test:e2e` | Testes end-to-end (Playwright) |
| `npm run db:generate` | Gera migração a partir do schema |
| `npm run db:migrate` | Aplica as migrações |
| `npm run format` | Prettier |

Os testes de `npm run test` rodam com PGlite e não precisam de `DATABASE_URL`.

## Estrutura de pastas

```
src/
  app/
    (public)/        login (Google e OTP), verificação, erro
    onboarding/      criação da primeira carteira ou aguardando convite
    (app)/           telas autenticadas: dashboard, lançamentos, contas, categorias,
                     orçamentos, recorrentes, importar, contas a pagar, configurações
    api/auth/        Auth.js, com rate limit no callback do OTP
    api/v1/          API Bearer para o assistente de WhatsApp
    api/cron/        rotinas diárias protegidas por CRON_SECRET
  components/        UI (ui/), formulários (forms/), gráficos (dashboard/)
  server/
    dal/             acesso a dados por carteira (único ponto que toca o banco)
    db/              cliente Drizzle, schema e migrações
    auth/            configuração do Auth.js, allowlist, OTP
    actions/         Server Actions (chamam o DAL)
    api/             autenticação Bearer, respostas, schemas da API v1
    import/          parsers CSV e OFX, deduplicação, categorização
    security/        rate limit, logger com allowlist, headers
  lib/               funções puras (dinheiro, datas, texto)
tests/               unit/, integration/, e2e/, fixtures/
docs/                DEPLOY.md, API.md, SECURITY.md
.omc/plans/          plano de implementação
```

Regra central: a tela, a Server Action ou a rota da API nunca acessa o banco diretamente. Passam sempre por `src/server/dal/*`, que recebe o contexto da carteira. O `walletId` vem só da sessão ou da chave de API.

## Documentação

- [`docs/DEPLOY.md`](docs/DEPLOY.md): deploy na Vercel com Neon, Upstash, Google OAuth e Gmail SMTP.
- [`docs/API.md`](docs/API.md): contrato da API v1 para integrações.
- [`docs/SECURITY.md`](docs/SECURITY.md): chaves de API, remoção de membros, segredos e isolamento.
- [`.omc/plans/autopilot-impl.md`](.omc/plans/autopilot-impl.md): plano de implementação e decisões de arquitetura.
