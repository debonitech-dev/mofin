# Segurança

Este documento descreve como o app protege dados financeiros e o que fazer em caso de incidente. Os detalhes de implementação estão em `.omc/plans/autopilot-impl.md` (§4, §7).

## Chaves de API

As chaves de API autenticam o assistente de WhatsApp em `/api/v1`. Cada pessoa da carteira tem as próprias chaves.

### Como funciona

- A chave tem o formato `fin_live_` + 32 bytes aleatórios em base64url.
- O servidor guarda só `HMAC-SHA256(API_KEY_PEPPER, chave)` e um prefixo exibível. A chave em claro aparece uma única vez, na criação.
- A verificação compara o hash em tempo constante. Chave revogada ou expirada responde `401` genérico.
- `last_used_at` é atualizado no máximo uma vez por minuto. A tela de chaves mostra esse valor.

### Rotacionar uma chave

Não há ação de "rotacionar" no app. O procedimento é:

1. Em `/configuracoes/api`, crie uma nova chave com os mesmos escopos.
2. Configure a nova chave no assistente (cole no cofre seguro dele, nunca em chat).
3. Confirme pelo `last_used_at` que a nova chave está em uso.
4. Revogue a antiga.

A revogação é imediata. Requisições com a chave antiga passam a receber `401`.

### Revogar uma chave

- **Membro:** revoga as próprias chaves em `/configuracoes/api`.
- **Owner:** também revoga chaves de outros membros, pela mesma tela.

A ação `revokeApiKeyAction` aceita o ID da chave e valida o dono no DAL. Um membro não consegue revogar chave de outro membro.

### Revogação em massa (emergência)

Trocar `API_KEY_PEPPER` invalida **todas** as chaves, porque o HMAC deixa de bater. Use isso só em caso de vazamento amplo do pepper. Depois da troca, todos os membros precisam criar novas chaves. Atualize o valor com `vercel env rm` e `vercel env add`, e faça redeploy.

## Remover um membro da carteira

Só o owner pode remover, e não pode remover a si mesmo (`removeMember` em `src/server/dal/members.ts`). A operação roda numa transação e tem três efeitos:

1. Zera `users.wallet_id` do membro e volta o papel para `member`.
2. Apaga todas as linhas de `auth_sessions` do usuário. Ele é deslogado de todos os dispositivos na próxima requisição.
3. Revoga todas as chaves de API dele nesta carteira (`revoked_at` preenchido).

Depois da remoção, o usuário não passa no `signIn`, porque a allowlist exige `wallet_id` ou convite pendente. O login fica bloqueado até um novo convite.

Os dados financeiros lançados pelo membro continuam na carteira. Remover membro não apaga lançamentos.

## Política de segredos

Segredos são as variáveis `AUTH_SECRET`, `AUTH_GOOGLE_SECRET`, `SMTP_PASSWORD`, `API_KEY_PEPPER`, `CRON_SECRET`, `UPSTASH_REDIS_REST_TOKEN` e `DATABASE_URL` (que contém a senha do banco).

- **Nunca** cole segredos em chat, issue, PR, commit ou print de tela.
- **Nunca** coloque valores reais em `.env.example`, `README.md` ou em `docs/`. O arquivo de exemplo traz só nomes.
- **Gere segredos aleatórios no terminal, por pipe**, sem exibi-los. Exemplo: `openssl rand -base64 32 | vercel env add AUTH_SECRET production`.
- **Não abra nem envie `.env.local`.** Ele é ignorado pelo Git, mas contém tudo o que o projeto usa.
- **Logs não contêm segredos.** O logger (`src/server/security/logger.ts`) só emite campos de uma allowlist: `event`, `requestId`, `walletId`, `userId`, `apiKeyId`, `route`, `status`, `durationMs` e `count`. Qualquer outro campo é descartado. O logger não registra corpos, valores, e-mails, OTP, cabeçalhos `Authorization` ou `Cookie`, nem URLs de `/api/auth/*`.
- **Marque segredos como "Sensitive"** no painel da Vercel.
- **Use `CRON_SECRET` só em Production.** O cron usa comparação em tempo constante.

## Isolamento multi-tenant

Cada carteira é um espaço isolado de dados. O isolamento é imposto em quatro camadas:

1. **Origem do `walletId`.** O valor vem só da sessão (`requireWalletContext()`) ou da chave de API (`bearer.ts`). Nunca vem de corpo, query ou formulário.
2. **DAL único.** Todo acesso ao banco passa por `src/server/dal/*`. Uma regra do ESLint (`no-restricted-imports`, em `eslint.config.mjs`) proíbe importar `@/server/db/client`, `drizzle-orm` ou o driver do Neon fora do DAL e de `src/server/db`.
3. **Filtro por carteira em toda query.** Buscas por ID usam `WHERE id = ? AND wallet_id = ?`. Quando o registro não pertence à carteira, a resposta é `404`, não `403`, para não revelar que o ID existe.
4. **FKs compostas.** Tabelas como `bills`, `categories`, `budgets`, `import_rows`, `import_batches` e `recurring_rules` referenciam `wallet_id` em conjunto com a chave estrangeira, o que impede referência cruzada mesmo com bug no código.

Há testes de integração para o DAL, membros/autenticação e a API v1 em `tests/integration/*`. Não há pipeline de CI neste repositório (sem `.github/`), então rode `npm run lint` e `npm run test` manualmente antes de cada deploy. Não afirme isolamento entre carteiras sem conferir esses testes.

## Limites e proteções

| Alvo | Limite | Comportamento |
|---|---|---|
| Envio de OTP | 3 a cada 15 min por e-mail, 10 por IP | 429 |
| Verificação de OTP | 5 a cada 15 min por e-mail, 20 por IP | 429 |
| API v1, chave válida | 60 por minuto, 2.000 por dia | 429 com `Retry-After` |
| API v1, Bearer inválido | 10 a cada 15 min por IP | 429 com `Retry-After` |
| Criação de chave | 20 por hora por usuário | mensagem de erro |

- Chaves de rate limit usam HMAC do e-mail normalizado. O e-mail nunca aparece em claro no Redis.
- Com Redis indisponível: fail-closed para OTP e Bearer inválido; fail-open para usuários já autenticados.
- O login é fechado por allowlist: só entra quem já é membro, tem convite pendente ou é o `BOOTSTRAP_OWNER_EMAIL` numa carteira ainda inexistente.
- Google exige `email_verified === true`.
- Cookies de sessão são `httpOnly`, `secure` e `SameSite=Lax`, no padrão do Auth.js.
- `/api/v1` ignora cookies e não habilita CORS.

## Suspeita de vazamento de chave

Aja nesta ordem:

1. **Revogue a chave agora** em `/configuracoes/api`. Não espere confirmar o vazamento.
2. **Crie uma chave nova** e configure no assistente pelo cofre dele.
3. **Consulte a última atividade.** Em `/configuracoes/api`, veja o `last_used_at` da chave suspeita. Se houve uso que você não reconhece, avise o owner da carteira.
4. **Revise os lançamentos recentes.** Use `GET /api/v1/lancamentos` com a chave nova, ou a tela de lançamentos, e procure entradas que você não fez. Se houver, apague ou ajuste pela interface do app.
5. **Verifique os logs de runtime da Vercel** do período. Eles mostram o `requestId`, a rota e o status, mas não os corpos. Logs do plano Hobby têm retenção curta.
6. **Se o vazamento for amplo** (pepper, segredo de sessão ou acesso ao painel da Vercel), troque o segredo afetado. No caso do pepper, todas as chaves são invalidadas e precisam ser recriadas. Depois troque também `AUTH_SECRET`, que derruba as sessões, e faça redeploy.
7. **Se suspeitar de acesso indevido à conta Google do owner**, revogue as sessões no painel da conta Google e troque a senha. Depois remova e reconvide os membros afetados.

Não cole a chave suspeita em chat ou em issue para pedir ajuda. Diga apenas o prefixo exibido na tela (`fin_live_xxxx`).

## Reportar uma vulnerabilidade

Não abra issue pública. Envie o relato diretamente ao mantenedor do projeto, com passos para reproduzir e o impacto esperado.
