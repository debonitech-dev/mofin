# Testes E2E (Playwright)

Specs em `tests/e2e/*.spec.ts`, cobrindo as acceptance criteria do §9 do plano
(`.omc/plans/autopilot-impl.md`):

| Spec | AC | Cobre |
|---|---|---|
| `auth.spec.ts` | AC1 | Login com código OTP de 6 dígitos → dashboard; 5 códigos errados passam, o 6º recebe 429. |
| `members.spec.ts` | AC2 | Dono convida um segundo membro; ambos veem a mesma carteira; autor correto nos lançamentos. |
| `import.spec.ts` | AC4 | Upload de CSV → prévia → confirmação → aparece no dashboard; reenviar o mesmo arquivo avisa duplicata. |
| `budgets.spec.ts` | AC6 | Criar orçamento por categoria; lançar acima do limite mostra o banner de estouro no dashboard. |
| `dashboard.spec.ts` | AC7 | Donut de categorias + barras de receita/despesa renderizam; sem overflow horizontal em 375px. |
| `faturas.spec.ts` | Fatura de cartão | Seção "Fatura do cartão" em `/contas/[id]`; diálogo de ativação mostra a prévia antes de confirmar (não confirma). |

Rodam contra `npm run build && npm run start` (ver `playwright.config.ts`,
`webServer`), não contra `npm run dev`.

## Pré-requisitos de ambiente

Estes testes **não rodam** sem um ambiente provisionado — algo que não existe
neste sandbox de desenvolvimento (sem `DATABASE_URL`/`AUTH_SECRET`/etc. em
`.env.local`). Para rodá-los de verdade, defina (local ou em CI):

1. Banco de dados: `DATABASE_URL` (Postgres compatível com o driver
   `@neondatabase/serverless` — Neon real, ou Neon local/proxy) com as
   migrações aplicadas (`npm run db:migrate`, se existir, ou o script
   equivalente do projeto).
2. Auth.js: `AUTH_SECRET`. As credenciais de Google OAuth
   (`AUTH_GOOGLE_ID`/`AUTH_GOOGLE_SECRET`) não são necessárias para estes
   specs (o login testado é só por e-mail/OTP).
3. **`AUTH_TEST_MAILBOX=1`** — habilita a mailbox de teste em memória
   (`/api/test-mailbox`, implementada em T2.1) para os specs lerem o código
   OTP sem precisar de SMTP de verdade. Sem isso, `/api/test-mailbox` responde
   404 e os testes falham ao tentar ler o código.
   - Esta rota nunca fica ativa em deploy da Vercel (`VERCEL`/`VERCEL_ENV`
     sempre a desligam), então não há risco de vazar para produção.
4. `API_KEY_PEPPER`, `BOOTSTRAP_OWNER_EMAIL`, `CRON_SECRET` e as variáveis do
   Upstash Redis (rate limit) — exigidas por `src/env.ts` para o app subir.
   Sem Redis configurado os limitadores ficam em modo `fail-open` (nunca
   bloqueiam), **exceto** o rate limit de login por OTP, que é testado
   explicitamente pelo `auth.spec.ts` (AC1) e precisa do Redis real para
   bloquear de verdade no 6º código errado.
5. Contas de teste já autorizadas a entrar (ver variáveis abaixo) — este
   projeto não expõe nenhuma rota de "criar usuário de teste"; a única forma
   de autorizar um e-mail é via onboarding (`BOOTSTRAP_OWNER_EMAIL`, 1ª
   carteira) ou convite de um membro existente.

## Variáveis dos specs

Cada spec que precisa de uma conta já autorizada faz `test.skip(...)` com uma
mensagem clara se a variável não estiver definida — rodar sem elas é seguro
(os testes aparecem como "skipped", não como falha).

| Variável | Usado em | O que precisa ser |
|---|---|---|
| `E2E_OWNER_EMAIL` | members, import, budgets, dashboard | E-mail do dono (`role: 'owner'`) de uma carteira já criada — por exemplo, o próprio `BOOTSTRAP_OWNER_EMAIL` depois de passar pelo onboarding uma vez. |
| `E2E_AUTHORIZED_EMAIL` | auth (login feliz) | Qualquer e-mail já membro de alguma carteira (pode ser o mesmo `E2E_OWNER_EMAIL`). |
| `E2E_CARD_ACCOUNT_ID` | faturas | Id (UUID) de um cartão de crédito da carteira do `E2E_OWNER_EMAIL`. |
| `E2E_RATE_LIMIT_EMAIL` | auth (429) | Um e-mail autorizado **dedicado só a este teste** — para não compartilhar o contador de rate limit (5 tentativas/15min por e-mail) com o teste de login feliz rodando em paralelo. |

`members.spec.ts` gera o e-mail do convidado dinamicamente a cada execução
(`uniqueEmail('membro')` em `helpers.ts`), então não precisa (nem deve) ser
pré-cadastrado.

## Rodando

```bash
# instala os browsers do Playwright (uma vez)
npx playwright install chromium

# define as variáveis de ambiente do servidor (.env.local) e dos specs, depois:
npm run test:e2e

# um spec só, com o browser visível:
npx playwright test tests/e2e/auth.spec.ts --headed

# relatório HTML da última execução:
npx playwright show-report
```

Os specs ficam em `fullyParallel: true` por padrão (`playwright.config.ts`).
`members.spec.ts`, `import.spec.ts` e `budgets.spec.ts` usam o mesmo
`E2E_OWNER_EMAIL` e tocam na mesma carteira — se isso te preocupar (ex.:
asserções de saldo/listagens sensíveis a dados de outros specs rodando ao
mesmo tempo), rode com `--workers=1` ou isole cada um em sua própria carteira
(crie owners diferentes por variável de ambiente por spec).

## Por que não rodou aqui

Neste ambiente de desenvolvimento não há `DATABASE_URL` nem as demais
variáveis acima configuradas, então os specs não puderam ser executados de
ponta a ponta nesta sessão. Eles foram verificados estaticamente:

- `npx playwright test --list` — todos os 7 testes em 5 arquivos são
  descobertos sem erro de sintaxe/import.
- `npm run typecheck` — compila limpo junto com o resto do projeto.
- `npm run lint` — sem erros/avisos.

Selectors e textos usados (`data-testid`s, labels de formulário, mensagens de
erro/sucesso) foram conferidos lendo o código-fonte real das páginas e
componentes envolvidos (login, verificação, onboarding, configurações,
lançamentos, importação, orçamentos, dashboard), não inventados.
