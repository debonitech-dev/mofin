# Deploy no Vercel (plano Hobby, gratuito)

Este guia coloca o app no ar usando só serviços gratuitos: Vercel Hobby, Neon Postgres e Upstash Redis (ambos pelo Marketplace da Vercel, sem cartão), Google OAuth e Gmail SMTP.

Convenção deste documento: os comandos usam **nomes** de variáveis. Nenhum valor real aparece aqui. Segredos são gerados ou digitados no próprio terminal, nunca colados em chat.

## TL;DR

1. Importe o repositório na Vercel (passo 1) e conecte Neon + Upstash pelo Marketplace (passos 2–3) — ambos no plano gratuito.
2. Crie o OAuth Client no Google Cloud e a senha de app no Gmail (passos 4–5).
3. Gere os segredos e cadastre as demais variáveis de ambiente (passos 6–7).
4. Dê o deploy e rode a migração do banco (passos 8–9).
5. Faça o primeiro login e convide os demais membros da carteira (passo 10).

Custo esperado para uma carteira familiar: **R$ 0** (Vercel Hobby + Neon Free + Upstash Free).

## Pré-requisitos

- Conta Google (dona do projeto Google Cloud e do Gmail remetente).
- Conta Vercel.
- Node.js 20.9 ou superior (exigido pelo Next.js 16), Git e Git Bash (no Windows, o Git Bash traz o `openssl`).
- Verificação em duas etapas ativa na conta Gmail remetente. Ela é necessária para criar senha de app.

## 1. Criar o projeto na Vercel

1. Painel Vercel → **Add New → Project** → importe o repositório Git do app.
2. Framework: Next.js (detectado automaticamente). Não altere o comando de build.
3. Antes de clicar em Deploy, pule o passo das variáveis. Elas serão adicionadas em seguida.

Alternativa pelo terminal:

```bash
npm i -g vercel@latest
vercel login
vercel link          # escolha o projeto criado acima
```

## 2. Conectar Neon Postgres (Marketplace)

1. Projeto na Vercel → **Storage** (ou **Marketplace**) → **Neon** → plano **Free**.
2. Conecte ao projeto e selecione Production, Preview e Development.
3. A integração injeta automaticamente `DATABASE_URL` (pooled) e `DATABASE_URL_UNPOOLED` (usada nas migrações).

## 3. Conectar Upstash Redis (Marketplace)

1. Projeto na Vercel → **Marketplace** → **Upstash Redis** → plano **Free**.
2. Conecte ao projeto.
3. A integração injeta `UPSTASH_REDIS_REST_URL` e `UPSTASH_REDIS_REST_TOKEN`. Também pode injetar `KV_REST_API_URL` e `KV_REST_API_TOKEN`. O código aceita os dois nomes.

## 4. Criar o OAuth Client no Google Cloud

1. Acesse o Google Cloud Console → crie (ou selecione) um projeto.
2. **APIs e serviços → Tela de consentimento OAuth**:
   - Tipo de usuário: **Externo**.
   - Escopos: apenas `openid`, `.../auth/userinfo.email` e `.../auth/userinfo.profile`. São escopos não sensíveis, então não exigem verificação.
   - Publique o app: **Publicar aplicativo** → **Produção**. Em modo "Teste", só os e-mails listados conseguem entrar.
3. **Credenciais → Criar credenciais → ID do cliente OAuth** → tipo **Aplicativo da Web**.
4. **URIs de redirecionamento autorizados**:
   - `https://<seu-app>.vercel.app/api/auth/callback/google`
   - `http://localhost:3000/api/auth/callback/google` (desenvolvimento local)
5. Copie o **ID do cliente** para `AUTH_GOOGLE_ID` e o **segredo do cliente** para `AUTH_GOOGLE_SECRET`. Você vai digitá-los no passo 7.

## 5. Criar a senha de app no Gmail remetente

1. Conta Google do remetente → **Segurança → Verificação em duas etapas** (precisa estar ativa).
2. **Senhas de app** → crie uma senha para o app "Mail".
3. Guarde a senha de 16 caracteres. Ela vai para `SMTP_PASSWORD`. A conta normal não é usada no SMTP.

Dados SMTP do Gmail:

- Host: `smtp.gmail.com`
- Porta: `465`
- Usuário: o endereço Gmail remetente (`SMTP_USER`)

## 6. Gerar os segredos aleatórios

Gere os segredos por pipe, sem exibi-los na tela:

```bash
openssl rand -base64 32 | vercel env add AUTH_SECRET production
openssl rand -base64 32 | vercel env add AUTH_SECRET preview
openssl rand -base64 32 | vercel env add AUTH_SECRET development
openssl rand -base64 32 | vercel env add API_KEY_PEPPER production
openssl rand -base64 32 | vercel env add API_KEY_PEPPER preview
openssl rand -base64 32 | vercel env add CRON_SECRET production
```

Sem `openssl` (Windows fora do Git Bash):

```bash
node -e "process.stdout.write(require('crypto').randomBytes(32).toString('base64'))" | vercel env add NOME_DA_VARIAVEL production
```

Não reutilize o mesmo valor entre `AUTH_SECRET`, `API_KEY_PEPPER` e `CRON_SECRET`.

## 7. Cadastrar as demais variáveis

Os comandos abaixo pedem o valor num prompt interativo. Digite o valor no terminal. Ele não aparece no histórico do chat.

```bash
vercel env add AUTH_GOOGLE_ID production
vercel env add AUTH_GOOGLE_SECRET production
vercel env add SMTP_HOST production           # smtp.gmail.com
vercel env add SMTP_PORT production           # 465
vercel env add SMTP_USER production           # e-mail Gmail remetente
vercel env add SMTP_PASSWORD production       # senha de app do passo 5
vercel env add EMAIL_FROM production          # "Nome <e-mail remetente>"
vercel env add BOOTSTRAP_OWNER_EMAIL production   # seu e-mail (dono da primeira carteira)
vercel env add AUTH_TRUST_HOST production     # true
vercel env add APP_TIMEZONE production        # America/Sao_Paulo
```

Repita para `preview` e `development` conforme necessário. Para preview, repita pelo menos as variáveis de autenticação e SMTP.

Lista completa de variáveis lidas por `src/env.ts`:

| Variável | Obrigatória | Origem |
|---|---|---|
| `DATABASE_URL` | sim | Neon (passo 2) |
| `DATABASE_URL_UNPOOLED` | sim em produção | Neon (passo 2) |
| `AUTH_SECRET` | sim | Gerada (passo 6) |
| `AUTH_GOOGLE_ID` | sim | Google (passo 4) |
| `AUTH_GOOGLE_SECRET` | sim | Google (passo 4) |
| `AUTH_TRUST_HOST` | não | `true` |
| `SMTP_HOST`, `SMTP_PORT` | sim | Gmail (passo 5) |
| `SMTP_USER`, `SMTP_PASSWORD`, `EMAIL_FROM` | sim | Gmail (passo 5) |
| `UPSTASH_REDIS_REST_URL` e `UPSTASH_REDIS_REST_TOKEN` (ou `KV_REST_API_URL` e `KV_REST_API_TOKEN`) | sim | Upstash (passo 3) |
| `API_KEY_PEPPER` | sim | Gerada (passo 6) |
| `CRON_SECRET` | sim em produção | Gerada (passo 6) |
| `BOOTSTRAP_OWNER_EMAIL` | sim | Seu e-mail |
| `APP_TIMEZONE` | não | Padrão `America/Sao_Paulo` |
| `SENTRY_DSN`, `NEXT_PUBLIC_SENTRY_DSN` | não | Opcionais |
| `PLUGGY_CRED_KEY` | não (por enquanto) | Gerada como no passo 6 (`openssl rand -base64 32`). Cifra as credenciais Pluggy (Open Finance) dos usuários. Marque como **Sensitive**. Trocar o valor torna ilegíveis as credenciais já gravadas |

Marque `AUTH_SECRET`, `AUTH_GOOGLE_SECRET`, `SMTP_PASSWORD`, `API_KEY_PEPPER`, `CRON_SECRET` e os tokens do Upstash como **Sensitive** no painel da Vercel.

Se uma variável obrigatória faltar, o app falha com mensagem que cita apenas o **nome** da variável.

## 8. Fazer o deploy pelo Git

1. Faça push para a branch de produção. A integração Git da Vercel cria o deploy automaticamente.
2. Acompanhe em **Deployments**. Pull requests geram previews.

Para deploy manual a partir da linha de comando: `vercel --prod`.

Observação sobre cron: o `vercel.json` agenda `/api/cron/recorrentes` diariamente às 09:00 UTC (06:00 em Brasília). O app também materializa recorrências ao abrir a tela, então um atraso do cron não perde lançamentos.

## 9. Rodar a migração do banco

As migrações ficam em `src/server/db/drizzle/`. O `drizzle.config.ts` usa `DATABASE_URL_UNPOOLED` e, se ela não existir, `DATABASE_URL`.

Rode a migração apontando para o banco de produção. Traga as variáveis para o seu terminal sem exibi-las:

```bash
vercel env pull .env.local --environment=production
npm install
npm run db:migrate
```

Migrações com `ALTER TYPE ... ADD VALUE` (ex.: `0012` adicionou valores a `financial_account_type`; `0019_pluggy_open_finance` adiciona `pluggy` a `transaction_source`): o Postgres não deixa usar o valor novo dentro da mesma transação em que ele foi criado. Por isso essas migrações não usam o valor novo em nenhum outro comando. Se alguma migração futura precisar usar o valor (ex.: um `UPDATE ... SET source = 'pluggy'`), coloque esse comando numa migração separada, posterior.

Depois da migração, apague o arquivo puxado, porque ele contém segredos:

```bash
rm .env.local       # Git Bash / Linux / macOS
```

No PowerShell: `Remove-Item .env.local`.

Não abra, cole ou envie `.env.local` para ninguém nem para nenhum chat.

## 10. Primeiro login

1. Acesse `https://<seu-app>.vercel.app/login`.
2. Entre com o Google usando o e-mail definido em `BOOTSTRAP_OWNER_EMAIL`, ou peça o código por e-mail.
3. Na primeira vez, sem nenhuma carteira no sistema, o app redireciona para `/onboarding`. Crie a carteira. Você vira o owner.
4. Convide outros membros em `/configuracoes`. O convite vale por 7 dias.
5. Cada pessoa cria as próprias chaves de API em `/configuracoes/api`. A chave é exibida uma única vez.

Se o login do e-mail de bootstrap for negado, confira se `BOOTSTRAP_OWNER_EMAIL` está idêntico ao e-mail usado (sem diferença de maiúsculas, que é normalizada) e se nenhuma carteira já existe.

## Verificação pós-deploy

- `GET https://<seu-app>.vercel.app/api/v1/health` com uma chave de API válida responde `200`.
- O login pelo Google e pelo código por e-mail funciona.
- O e-mail com o código chega à caixa de entrada (confira também o spam).

## Problemas comuns

| Sintoma | Causa provável |
|---|---|
| `Variável de ambiente ausente: NOME` no build ou no boot | Variável não cadastrada no ambiente certo. Confira o passo 7 |
| `redirect_uri_mismatch` no login Google | URI de redirecionamento diferente da lista do passo 4 |
| Login Google negado com "Acesso não autorizado" | Usuário não é membro nem tem convite, ou o app Google ainda está em "Teste" |
| Código por e-mail não chega | Senha de app errada ou verificação em duas etapas desligada no Gmail |
| `Muitas tentativas` | Rate limit de OTP (3 envios por 15 min). Aguarde |
| Erro de conexão com o banco | Use `DATABASE_URL` (pooled) no runtime. Migrações usam `DATABASE_URL_UNPOOLED` |

## Dados e custos

- O plano Hobby da Vercel e os planos gratuitos de Neon e Upstash têm limites de uso. Para uma carteira familiar, em geral são suficientes.
- Os dados do banco ficam criptografados em repouso e exigem TLS (`sslmode=require`). Confirme isso no painel do Neon.
