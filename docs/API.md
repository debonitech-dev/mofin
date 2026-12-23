# API v1 — contrato para o assistente de WhatsApp

Esta é a única API externa do app. Ela é consumida por servidor-a-servidor (o assistente externo) com uma chave de API pessoal. Não há CORS e cookies de sessão são ignorados.

- **Base:** `https://<app>.vercel.app/api/v1`
- **Autenticação:** `Authorization: Bearer <chave>`
- **Formato:** JSON UTF-8
- **Chave:** formato `fin_live_` + 43 caracteres. Gerada em `/configuracoes/api` e exibida uma única vez.

Nos exemplos, `$FIN_API_KEY` é um placeholder. Nunca use uma chave real em documentação, chat ou log.

Para o padrão de relatórios periódicos (diário/semanal/mensal) que o assistente envia ao usuário a partir desta API, ver [/api/relatorios-assistente](/api/relatorios-assistente) (página pública, sem login).

```bash
export FIN_API_KEY="<sua-chave>"   # valor fictício no exemplo
```

## Quick start

Gere uma chave em `/configuracoes/api` (marque ao menos `transactions:write` e `transactions:read`) e teste em dois passos:

```bash
# 1. Confirma que a chave é válida
curl -s https://<app>.vercel.app/api/v1/health \
  -H "Authorization: Bearer $FIN_API_KEY"

# 2. Lança uma despesa
curl -s -X POST https://<app>.vercel.app/api/v1/lancamentos \
  -H "Authorization: Bearer $FIN_API_KEY" \
  -H "Content-Type: application/json" \
  -H "Idempotency-Key: $(uuidgen)" \
  -d '{ "type": "expense", "amount": "45.00", "description": "Almoço", "occurred_on": "2026-12-22", "category": "Restaurantes" }'
```

Resposta esperada do segundo comando: `201` com o lançamento criado, incluindo `id`, `amount_cents` e a categoria resolvida. A partir daqui, a tabela de **Escopos** abaixo mostra o que cada rota exige, e **Endpoints** traz o contrato completo de cada uma.

## Convenções

### Erros

Todo erro segue o formato abaixo, sem stack trace nem detalhes internos:

```json
{ "error": { "code": "invalid_request", "message": "amount: Informe exatamente um entre amount e amount_cents." } }
```

| HTTP | `code` | Quando |
|---|---|---|
| 400 | `invalid_json` | Corpo não é JSON válido |
| 400 | `invalid_request` | Falha de validação (campo desconhecido, tipo errado, enum inválido) |
| 400 | `invalid_amount` | Valor ≤ 0 ou acima de 10.000.000,00 |
| 400 | `invalid_date` | Data fora de hoje−3 anos … hoje+1 ano |
| 400 | `invalid_range` | `resumo`: `from > to` ou período maior que 400 dias |
| 400 | `invalid_idempotency_key` | `Idempotency-Key` com mais de 128 caracteres ou caracteres inválidos |
| 400 | `idempotency_key_required` | `POST /lancamentos` sem header nem `idempotency_key` no corpo |
| 400 | `idempotency_key_conflict` | Header e corpo com chaves diferentes |
| 401 | `unauthorized` | Chave ausente, inexistente, revogada ou expirada (mensagem genérica, de propósito) |
| 403 | `forbidden` | Chave válida, mas sem o escopo exigido pela rota (ou, em `/contatos`, chave de quem não é dono da carteira) |
| 404 | `not_found` | ID inexistente ou de outra carteira (a API não revela a diferença) |
| 409 | `invalid_transition` | `PATCH /bills/{id}` com transição inválida (ex.: pagar conta cancelada) |
| 409 | `phone_already_registered` | `POST/PATCH /contatos`: telefone já cadastrado nesta carteira |
| 409 | `managed_by_invoice` | Conta a pagar ou transferência de pagamento gerenciada por uma fatura de cartão (editar valor/vencimento, cancelar, excluir) |
| 409 | `invoice_paid` | Lançamento de fatura já paga: valor, data ou conta não podem mudar, nem excluir |
| 409 | `invoice_open` / `invoice_not_due_to_close` / `next_invoice_exists` / `closed_invoice_pending` / `card_cycle_active` | Ver seção "Faturas de cartão" |
| 422 | `card_cycle_not_configured` / `card_cycle_not_active` / `not_a_credit_card` / `account_required` | Ver seção "Faturas de cartão" |
| 422 | `invalid_source_account` / `partial_payment_unsupported` / `no_closable_invoice` / `no_payable_invoice` / `no_reopenable_invoice` | Ver seção "Faturas de cartão" |
| 413 | `payload_too_large` | Corpo acima de 8 KB |
| 422 | `category_not_found` | `category_id` inexistente para o tipo |
| 422 | `author_not_found` | `author_user_id` não pertence à carteira |
| 422 | `account_not_found` | Conta informada não existe (ver nota abaixo) |
| 422 | `invalid_phone` | `/contatos`: telefone fora do formato E.164 |
| 422 | `user_not_found` | `/contatos`: `user_id` não é membro da carteira |
| 422 | `author_not_found` | `/notificacoes`: `author_user_id`/`user_id` não é membro da carteira |
| 429 | `rate_limited` | Limite excedido. Lê o header `Retry-After` (segundos) |
| 500 | `internal_error` | Erro inesperado. Informe o `X-Request-Id` ao suporte |

Nota: em `POST /lancamentos`, o erro `account_not_found` responde HTTP 422 com o corpo `{ "error": {...}, "available_accounts": ["Nubank", ...] }`. Use `available_accounts` para orientar o usuário.

### Headers de resposta

- `X-Request-Id`: identificador da requisição (útil para suporte).
- `Cache-Control: no-store`.
- `Retry-After`: somente em 429.

### Valores e datas

- **Entrada de valor:** envie `amount` (string decimal, com ponto ou vírgula, ex.: `"45.00"` ou `"45,00"`) **ou** `amount_cents` (inteiro, ex.: `4500`). Exatamente um dos dois.
- **Saída de valor:** toda entidade monetária traz `amount_cents` (inteiro) e `amount` (string `"45.00"`).
- **Limite:** valor positivo até `10000000.00` (`1000000000` centavos).
- **Datas:** `YYYY-MM-DD`, no fuso `America/Sao_Paulo`. Datas de competência aceitas: de hoje−3 anos até hoje+1 ano.
- **Tamanho do corpo:** máximo 8 KB.

### Escopos

| Escopo | Libera |
|---|---|
| `transactions:read` | `GET /lancamentos` |
| `transactions:write` | `POST /lancamentos`, `PATCH /lancamentos/{id}`, `DELETE /lancamentos/{id}` |
| `reports:read` | `GET /resumo` |
| `bills:read` | `GET /pendencias`, `GET /bills` |
| `bills:write` | `POST /bills`, `PATCH /bills/{id}` |
| `accounts:read` | `GET /contas`, `GET /contas/{id}` |
| `accounts:write` | `POST /contas`, `PATCH /contas/{id}`, `DELETE /contas/{id}` |
| `categories:read` | `GET /categorias` |
| `categories:write` | `POST /categorias`, `PATCH /categorias/{id}`, `DELETE /categorias/{id}` |
| `budgets:read` | `GET /orcamentos`, `GET /orcamentos/base-zero`, `GET /orcamentos/base-zero/movimentacoes` |
| `budgets:write` | `POST /orcamentos`, `PATCH /orcamentos/{id}`, `DELETE /orcamentos/{id}`, `POST /orcamentos/base-zero/{ativar,desativar,alocacoes,movimentacoes,distribuir-metas}` (ativar/desativar: só o dono), `DELETE /orcamentos/base-zero/movimentacoes/{group_id}` |
| `recurring:read` | `GET /recorrentes` |
| `recurring:write` | `POST /recorrentes`, `PATCH /recorrentes/{id}` |
| `goals:read` | `GET /metas`, `GET /metas/{id}` |
| `goals:write` | `POST /metas`, `PATCH /metas/{id}`, `DELETE /metas/{id}` |
| `debts:read` | `GET /dividas`, `GET /dividas/{id}`, `GET /dividas/{id}/cronograma` |
| `debts:write` | `POST /dividas`, `PATCH /dividas/{id}`, `DELETE /dividas/{id}`, `POST /dividas/{id}/pagamentos` |
| `contacts:read` | `GET /contatos` (lista) e `GET /contatos?phone=` (consulta) |
| `contacts:write` | `POST /contatos`, `PATCH /contatos/{id}`, `DELETE /contatos/{id}` (e só funciona com chave do dono da carteira) |

`GET /contatos?phone=` também aceita uma chave com `transactions:write`. Assim o assistente consulta o remetente com a mesma chave com que lança, sem editar chaves antigas.

| `notifications:write` | `GET/PATCH /notificacoes` (liga/desliga notificações push de um membro) |
| `invoices:read` | `GET /faturas`, `GET /faturas/atual`, `GET /faturas/{id}` |
| `invoices:write` | `POST /faturas/fechar`, `POST /faturas/reabrir`, `POST /faturas/pagar` (+ `transactions:write`), `POST /faturas/ativar` (+ `accounts:write`) |
| `sync:write` | `POST /sync` (importa o extrato das contas conectadas via Open Finance — ver [Open Finance (Pluggy)](#open-finance-pluggy)) |

**Chave do Muse já existente:** `sync:write` não foi adicionado automaticamente a nenhuma chave. Antes de o Muse chamar `POST /sync`, o dono da carteira precisa editar a chave atual do Muse em Configurações → Chaves de API e marcar "Sincronizar contas conectadas via Open Finance" (atualização de escopos — `updateApiKeyScopes` —, sem trocar a chave). Sem isso, `POST /sync` responde `403 forbidden`.

Toda chave ativa com `bills:read`/`bills:write` ganhou `invoices:read`/`invoices:write` na migração 0017.

Chaves criadas antes de dívidas existirem já têm acesso: toda chave ativa com `goals:read`/`goals:write` ganhou `debts:read`/`debts:write` automaticamente na migração — nenhuma chave em uso quebrou quando o recurso foi publicado. Para uma chave nova, marque os escopos de dívidas explicitamente.

`GET /health` aceita qualquer chave válida. Chaves criadas antes de um escopo novo não ganham esse escopo automaticamente. O usuário precisa marcá-lo ao criar ou editar a chave. Por padrão, a UI marca `transactions:write`, `transactions:read` e `reports:read`; os demais escopos começam desmarcados. Membros, convites e chaves não são acessíveis pela API. Não há importação de extrato (CSV/OFX) no app: lance as transações pela API.

### Paginação

`limit` restringe o número de itens:

| Rota | `limit` padrão | Máximo | Cursor |
|---|---|---|---|
| `GET /lancamentos` | 20 | 100 | sim (`cursor` / `next_cursor`) |
| `GET /pendencias` e `GET /bills` | 50 | 100 | não |

`GET /lancamentos` devolve `next_cursor` (string opaca). Para a próxima página, repita a mesma consulta com `cursor=<next_cursor>`, sem mudar os outros filtros. `next_cursor: null` = acabou. A ordem é estável (data, momento de criação e id, decrescentes), então nenhum item se repete ou some entre páginas.

### Rate limit

| Alvo | Limite | Ao exceder |
|---|---|---|
| Chave válida, por minuto | 60 | 429 |
| Chave válida, por dia | 2.000 | 429 |
| Bearer inválido, por IP | 10 a cada 15 min | 429 |

Se o Redis estiver indisponível, requisições com Bearer inválido são bloqueadas (fail-closed). Requisições com chave válida passam (fail-open).

---

## Endpoints

### GET /api/v1/health

Ping autenticado, sem escopo específico. Útil para testar a chave e aquecer o banco.

```bash
curl -s https://<app>.vercel.app/api/v1/health \
  -H "Authorization: Bearer $FIN_API_KEY"
```

Resposta `200`:

```json
{ "status": "ok", "scopes": ["transactions:write", "transactions:read", "reports:read"] }
```

### GET /api/v1/lancamentos

Escopo: `transactions:read`. Lista os lançamentos mais recentes primeiro.

| Query | Tipo | Descrição |
|---|---|---|
| `from`, `to` | `YYYY-MM-DD` | Período (opcional) |
| `limit` | 1–100 | Padrão 20 |
| `type` | `expense` \| `income` \| `transfer` | Filtra por tipo |
| `category` | string | Nome da categoria (sem diferenciar maiúsculas) |
| `category_id` | UUID | Não combine com `category` |
| `account_id` | UUID | Filtra por conta |
| `source` | `manual` \| `whatsapp` \| `import_csv` \| `import_ofx` \| `recurring` \| `pluggy` | Filtra pela origem. `pluggy` = importado do banco via Open Finance |
| `needs_review` | `true` \| `false` | `true`: só lançamentos importados do banco ainda sem categoria (`source=pluggy` e sem categoria). `false`: todo o resto |
| `cursor` | string | `next_cursor` da página anterior (ver [Paginação](#paginação)). Cursor inválido ⇒ `400 invalid_cursor` |

```bash
curl -s "https://<app>.vercel.app/api/v1/lancamentos?from=2026-12-01&to=2026-12-20&limit=10" \
  -H "Authorization: Bearer $FIN_API_KEY"
```

Resposta `200`:

```json
{
  "data": [
    {
      "id": "0b8f0c7e-6a3e-4c1a-9d2e-1f2a3b4c5d6e",
      "type": "expense",
      "amount_cents": 4500,
      "amount": "45.00",
      "description": "mercado",
      "notes": null,
      "occurred_on": "2026-12-20",
      "source": "whatsapp",
      "category": { "id": "…", "name": "Mercado" },
      "account": { "id": "…", "name": "Nubank" },
      "account_inferred": false,
      "author_user_id": "…",
      "created_at": "2026-12-20T14:03:11.000Z"
    }
  ],
  "count": 1,
  "next_cursor": null
}
```

`count` é o número de itens desta página.

### POST /api/v1/lancamentos

Escopo: `transactions:write`. Cria uma despesa ou receita.

**Idempotência obrigatória.** Envie o header `Idempotency-Key` (1 a 128 caracteres ASCII sem espaço). O assistente deve usar o ID da mensagem do WhatsApp. Se o corpo trouxer `idempotency_key`, ele é aceito como alternativa, mas o valor precisa ser igual ao do header quando ambos vierem.

Repetir a mesma chave não duplica nada: a API responde `200` com o lançamento original e `idempotent_replay: true`.

**Corpo:**

| Campo | Obrigatório | Descrição |
|---|---|---|
| `type` | sim | `expense` ou `income` |
| `amount` ou `amount_cents` | sim (um dos dois) | Valor |
| `description` | sim | Até 200 caracteres |
| `category` ou `category_id` | **sim para `type: "income"`**, não para `expense` | Nome (sem diferenciar maiúsculas) ou UUID. Não combine os dois |
| `account` ou `account_id` | não | Nome ou UUID. Sem informar, usa a conta padrão com `account_inferred: true` |
| `occurred_on` | não | `YYYY-MM-DD`. Padrão: hoje |
| `author_user_id` | não | Deve ser membro da carteira. Padrão: dono da chave. Resolva o remetente com `GET /contatos?phone=` (ver abaixo) |
| `notes` | não | Até 500 caracteres |
| `idempotency_key` | alternativa ao header | Ver acima |

```bash
curl -s -X POST https://<app>.vercel.app/api/v1/lancamentos \
  -H "Authorization: Bearer $FIN_API_KEY" \
  -H "Idempotency-Key: wamid.EXEMPLO123" \
  -H "Content-Type: application/json" \
  -d '{
    "type": "expense",
    "amount": "45.00",
    "description": "mercado",
    "category": "Mercado",
    "account": "Nubank",
    "occurred_on": "2026-12-20"
  }'
```

Resposta `201`:

```json
{
  "transaction": {
    "id": "0b8f0c7e-6a3e-4c1a-9d2e-1f2a3b4c5d6e",
    "type": "expense",
    "amount_cents": 4500,
    "amount": "45.00",
    "description": "mercado",
    "notes": null,
    "occurred_on": "2026-12-20",
    "source": "whatsapp",
    "category": { "id": "…", "name": "Mercado" },
    "account": { "id": "…", "name": "Nubank" },
    "account_inferred": false,
    "author_user_id": "…",
    "created_at": "2026-12-20T14:03:11.000Z"
  },
  "idempotent_replay": false,
  "category_status": "matched",
  "category_suggestions": [],
  "budget": {
    "category": { "id": "…", "name": "Mercado" },
    "spent_cents": 81200,
    "spent": "812.00",
    "limit_cents": 90000,
    "limit": "900.00",
    "status": "ok"
  },
  "possible_duplicate_of": null
}
```

Campos de decisão para o assistente:

- `category_status`: `matched` ou `needs_review`. Com `needs_review`, o lançamento fica **sem categoria** (`category: null`) e `category_suggestions` traz até 3 sugestões `{ id, name }` por similaridade. O assistente deve perguntar ao usuário e, depois, o app ainda não tem rota para recategorizar via API.
- **Receita sempre precisa de categoria** (`type: "income"` ⇒ `category` ou `category_id` obrigatório). Faltando os dois ⇒ `400 invalid_request` (categoria não informada); nome que não casa com nenhuma categoria existente ⇒ `needs_review` normalmente (não bloqueia), já que o campo foi informado — o assistente deve então usar `GET /categorias?kind=income` ou as sugestões de `category_suggestions` para resolver com o usuário **antes** de tentar de novo, nunca lançar receita sem perguntar a origem (salário, freelance, aluguel recebido, etc.). Despesa continua opcional (fica `needs_review`/"A revisar" quando omitida).
- `budget`: `null` para receitas ou lançamentos sem categoria. `status` é `ok`, `warning` ou `exceeded`.
- `possible_duplicate_of`: não bloqueia a gravação. Se não for `null`, o assistente deve avisar o usuário.
- `idempotent_replay: true` com status `200`: o lançamento já existia.

Exemplo de erro (categoria inexistente por ID):

```json
{ "error": { "code": "category_not_found", "message": "category_id não encontrada para este tipo." } }
```

### GET /api/v1/resumo

Escopo: `reports:read`. Gastos e receitas agregados, com status de orçamento e contas a pagar. Transferências não entram nos totais.

| Query | Padrão | Descrição |
|---|---|---|
| `from`, `to` | mês corrente | `YYYY-MM-DD`. `from` ≤ `to`, máximo 400 dias |
| `group_by` | `category` | `category` ou `month` |

```bash
curl -s "https://<app>.vercel.app/api/v1/resumo?from=2026-12-01&to=2026-12-31&group_by=category" \
  -H "Authorization: Bearer $FIN_API_KEY"
```

Resposta `200` (campos principais):

```json
{
  "period": { "from": "2026-12-01", "to": "2026-12-31" },
  "group_by": "category",
  "income_cents": 500000, "income": "5000.00",
  "expense_cents": 281200, "expense": "2812.00",
  "net_cents": 218800, "net": "2188.00",
  "transaction_count": 42,
  "by_category": [
    {
      "category": { "id": "…", "name": "Mercado" },
      "type": "expense",
      "amount_cents": 81200,
      "amount": "812.00",
      "count": 9
    }
  ],
  "budgets": { "month": "2026-12", "items": [ { "category": { "id": "…", "name": "Mercado" }, "spent_cents": 81200, "spent": "812.00", "limit_cents": 90000, "limit": "900.00", "status": "ok" } ] },
  "pending_bills_cents": 35000, "pending_bills": "350.00", "pending_bills_count": 2,
  "overdue_bills_cents": 0, "overdue_bills_count": 0,
  "projected_bills_cents": 80000, "projected_bills": "800.00", "projected_bills_count": 1,
  "combined_pending_bills_cents": 115000, "combined_pending_bills": "1150.00"
}
```

Com `group_by=month`, a chave `by_month` aparece no lugar de `by_category`: `[{ "month", "income_cents", "expense_cents", "net_cents" }]`.

`pending_bills_cents`/`overdue_bills_cents` contam só contas a pagar reais (`bills`) no período. `projected_bills_cents` soma as parcelas futuras de dívidas ainda não materializadas como conta (mesma projeção de `GET /api/v1/pendencias`, uma por mês, nunca a parcela já acionável) que caem dentro de `from`..`to`. `combined_pending_bills_cents` é `pending_bills_cents + projected_bills_cents`, para quem só quer um número de "quanto falta pagar no período" sem somar os dois campos manualmente.

### GET /api/v1/pendencias e GET /api/v1/bills

Escopo: `bills:read`. As duas rotas têm o mesmo contrato. `/bills` é o nome em inglês; `/pendencias` é o nome em português.

É o endpoint que o assistente deve consultar periodicamente, porque o app não envia webhooks.

| Query | Padrão | Descrição |
|---|---|---|
| `status` | `pending` | `pending`, `paid`, `overdue`, `canceled` ou `all`. `overdue` é calculado: pendente com vencimento anterior a hoje |
| `due_within_days` | sem filtro | 0 a 366. Inclui contas que vencem até hoje + N dias |
| `limit` | 50 | 1 a 100 |

```bash
curl -s "https://<app>.vercel.app/api/v1/bills?status=pending&due_within_days=3" \
  -H "Authorization: Bearer $FIN_API_KEY"
```

Resposta `200`:

```json
{
  "today": "2026-12-20",
  "data": [
    {
      "id": "7c1e…",
      "description": "Energia",
      "amount_cents": 18900,
      "amount": "189.00",
      "due_date": "2026-12-22",
      "status": "pending",
      "is_overdue": false,
      "days_until_due": 2,
      "category": { "id": "…", "name": "Contas da casa" },
      "account_id": null,
      "paid_transaction_id": null,
      "paid_at": null
    }
  ],
  "count": 1,
  "total_cents": 18900
}
```

`days_until_due` é negativo para contas vencidas.

Com `status=pending` ou `all`, **`/pendencias`** (não `/bills`) também inclui as parcelas **futuras** de cada dívida ativa ainda não materializadas em `bills` — a parcela pendente atual já é um item normal; as seguintes (até `due_within_days`, ou até 24 parcelas sem esse filtro) vêm projetadas no servidor a partir do saldo restante, aporte mensal, `due_day` e meses reforçados, com `"id": null`, `"projected": true` e `"debt_id"`:

```json
{ "id": null, "description": "Parcela: Financiamento do carro", "amount_cents": 80000, "amount": "800.00", "due_date": "2027-02-10", "status": "pending", "is_overdue": false, "projected": true, "debt_id": "…", "category": { "id": "…", "name": "Financiamento do carro" }, "account_id": null }
```

Nunca viram uma conta a pagar de verdade: pagar mais ou menos que o planejado recalcula a projeção sozinha na próxima consulta. Para dar baixa, pague a parcela **não** projetada (a atual) em `/api/v1/bills/{id}` ou registre em `POST /api/v1/dividas/{id}/pagamentos`.

### POST /api/v1/bills

Escopo: `bills:write`. Cria uma conta a pagar com `status: "pending"`.

Não exige `Idempotency-Key`. Para evitar duplicidade, o assistente deve consultar `GET /bills` antes de criar.

| Campo | Obrigatório | Descrição |
|---|---|---|
| `description` | sim | Até 200 caracteres |
| `amount` ou `amount_cents` | sim (um dos dois) | Valor |
| `due_date` | sim | `YYYY-MM-DD` |
| `category` ou `category_id` | não | Só categorias de despesa |
| `account_id` | não | UUID de conta |
| `recurrence` | não | Ver abaixo |
| `auto_pay` | não | Débito automático ("pix automático"): exige `account_id` informado. Ver abaixo. |

```bash
curl -s -X POST https://<app>.vercel.app/api/v1/bills \
  -H "Authorization: Bearer $FIN_API_KEY" \
  -H "Content-Type: application/json" \
  -d '{ "description": "Energia", "amount": "189.00", "due_date": "2026-12-22", "category": "Contas da casa" }'
```

Resposta `201`:

```json
{
  "bill": { "id": "7c1e…", "description": "Energia", "amount_cents": 18900, "amount": "189.00", "due_date": "2026-12-22", "status": "pending", "is_overdue": false, "days_until_due": 2, "category": { "id": "…", "name": "Contas da casa" }, "account_id": null, "paid_transaction_id": null, "paid_at": null, "recurrence_id": null, "auto_pay": false },
  "category_status": "matched",
  "category_suggestions": []
}
```

Categoria não encontrada por nome não bloqueia a criação. A conta fica sem categoria, com `category_status: "needs_review"` e sugestões.

**Débito automático (`auto_pay`, opcional):** com `auto_pay: true` e `account_id` informado, a conta é paga sozinha (cria o lançamento normal) assim que o vencimento chega — no cron diário ou na próxima vez que alguém abrir o app (fallback, no máximo 1x/hora por carteira), sem exigir ação manual. Sem `account_id` ⇒ `400 invalid_request`. `PATCH` para alterar o campo depois de criada não está exposto na API (só na tela de "Contas a pagar").

**Recorrência (`recurrence`, opcional):**

```json
{ "frequency": "monthly", "occurrences": 12 }
```

- `frequency`: só `monthly` por enquanto (futuro: `weekly`, `yearly`).
- `occurrences`: número de parcelas (1–120). Se omitido, a série não tem fim: a próxima conta é gerada automaticamente ao pagar a atual.
- Cada ocorrência é uma `bill` normal, ligada pelo mesmo `recurrence_id`; editável (`PATCH`) ou cancelável individualmente, sem afetar as demais.
- Com `occurrences`, a resposta cria todas as contas da série de uma vez (vencimentos mensais sucessivos a partir de `due_date`) e retorna a **primeira**:

```json
{
  "bill": { "id": "7c1e…", "description": "Ag Prestação Habitação", "due_date": "2026-12-21", "recurrence_id": "9a2f…", "…": "…" },
  "category_status": "matched",
  "category_suggestions": [],
  "recurrence_id": "9a2f…",
  "occurrences_created": 12
}
```

### PATCH /api/v1/bills/{id}

Escopo: `bills:write`. Muda o status de uma conta.

**Marcar como paga** (`{"status":"paid", ...}`) exige também o escopo `transactions:write`, pois cria o lançamento real correspondente — `403 forbidden` sem ele. Cancelar (`{"status":"canceled"}`) exige só `bills:write`.

```json
{ "status": "paid", "paid_date": "2026-12-20", "account_id": "…" }
```

- `paid_date` é opcional (padrão: hoje). `account_id` é opcional.
- Cria um lançamento de despesa de verdade (com `source: "whatsapp"`) e grava o ID em `paid_transaction_id`.
- Repetir a chamada numa conta já paga responde `200` com `changed: false`. Nenhum lançamento novo é criado.

**Cancelar:**

```json
{ "status": "canceled" }
```

Transições inválidas (pagar conta cancelada, cancelar conta paga) respondem `409 invalid_transition`.

```bash
curl -s -X PATCH https://<app>.vercel.app/api/v1/bills/7c1e0000-0000-4000-8000-000000000000 \
  -H "Authorization: Bearer $FIN_API_KEY" \
  -H "Content-Type: application/json" \
  -d '{ "status": "paid", "paid_date": "2026-12-20" }'
```

**Editar o valor de uma conta pendente** (`{"status":"pending","amount_cents"}`), exige só `bills:write`:

```json
{ "status": "pending", "amount_cents": 25000 }
```

- Só funciona em contas com `status: "pending"` (outro status ⇒ `409 invalid_transition`).
- Se a conta é parcela de uma dívida (`debt_id`), edita a política mensal da dívida inteira: recalcula o prazo (data prevista de quitação) a partir do saldo devedor atual e ajusta esta parcela com o valor novo — mesmo efeito de editar o aporte mensal na tela de Dívidas. Numa conta avulsa, edita só o valor dela.
- Não cria lançamento nenhum (diferente de `"status":"paid"`).

Resposta `200`: `{ "bill": { … status "paid", "paid_transaction_id": "…" }, "changed": true }`.

Um ID inválido ou de outra carteira responde `404 not_found`.

### DELETE /api/v1/bills/{id}

Escopo: `bills:write`.

- Sem `?force=true`: cancela (mesmo efeito de `PATCH {"status":"canceled"}`). Transição inválida (já paga/cancelada) ⇒ `409 invalid_transition`.
- Com `?force=true`: **exclusão definitiva** — remove a linha do banco. Uma conta **paga** tem lançamento vinculado e a exclusão é recusada:

```bash
curl -s -X DELETE "https://<app>.vercel.app/api/v1/bills/7c1e0000-0000-4000-8000-000000000000?force=true" \
  -H "Authorization: Bearer $FIN_API_KEY"
```

```json
{ "error": { "code": "has_linked_records", "message": "Conta paga tem 1 lançamento vinculado. Apague-o antes." } }
```
→ `409`. Apague o lançamento (`DELETE /api/v1/lancamentos/{id}`) antes de tentar de novo. Uma conta pendente ou cancelada é excluída direto: `200 { "deleted": true }`.

### PATCH /api/v1/lancamentos/{id}

Escopo: `transactions:write`. Edita um lançamento manual ou de importação (transferências não podem ser editadas por aqui — respondem `409 not_editable`). Todos os campos são opcionais; envie só o que quer mudar.

```json
{ "amount": "60.00", "description": "Mercado (editado)", "category_id": "…", "account_id": "…", "occurred_on": "2026-12-20", "notes": "…" }
```

Resposta `200`: `{ "transaction": { … } }`. ID inválido/de outra carteira ⇒ `404 not_found`.

### DELETE /api/v1/lancamentos/{id}

Escopo: `transactions:write`. Soft delete — some das listagens e do saldo, mas não é removido do banco. Se o lançamento for uma perna de transferência, apaga as duas. Resposta `200`: `{ "deleted": true }`. ID inválido/de outra carteira ⇒ `404 not_found`.

### GET /api/v1/contas

Escopo: `accounts:read`. Lista contas/cartões da carteira com saldo calculado.

Resposta `200`: `{ "data": [ { "id", "name", "type", "currency", "balance_cents", "balance", "initial_balance_cents", "credit_limit_cents", "closing_day", "due_day", "is_default", "color", "icon", "archived_at" } ], "count": 1 }`.

### POST /api/v1/contas

Escopo: `accounts:write`. Cria uma conta ou cartão.

```json
{ "name": "Nubank", "type": "credit_card", "credit_limit": "2000.00", "closing_day": 5, "due_day": 15 }
```

`type` ∈ `checking`, `savings`, `cash`, `credit_card`, `investment`, `voucher` (vale-alimentação/refeição), `voucher_fuel` (vale-combustível), `other`. `initial_balance`/`initial_balance_cents` (um dos dois, aceita negativo) e `credit_limit`/`credit_limit_cents` seguem a convenção de `amount`/`amount_cents` de `/lancamentos`. Resposta `201`: `{ "account": { … } }`.

### GET /api/v1/contas/{id}

Escopo: `accounts:read`. Resposta `200`: `{ "account": { … } }`. ID inválido/de outra carteira ⇒ `404 not_found`.

### PATCH /api/v1/contas/{id}

Escopo: `accounts:write`. Mesmos campos de criação, todos opcionais (exceto `currency` que usa 3 letras). Resposta `200`: `{ "account": { … } }`.

### DELETE /api/v1/contas/{id}

Escopo: `accounts:write`. Arquivamento soft — mantém o histórico de lançamentos. Resposta `200`: `{ "archived": true }`. Já arquivada ⇒ `409 already_archived`.

### GET /api/v1/categorias

Escopo: `categories:read`. Query opcional `?kind=expense|income`. Resposta `200`: `{ "data": [ { "id", "name", "kind", "parent_id", "color", "icon", "is_system", "archived_at" } ], "count": 1 }`.

### POST /api/v1/categorias

Escopo: `categories:write`.

```json
{ "name": "Pets", "kind": "expense", "parent_id": "…", "color": "…", "icon": "…" }
```

`parent_id`, se informado, precisa ser uma categoria de primeiro nível do mesmo `kind` (só 1 nível de subcategoria). Resposta `201`: `{ "category": { … } }`.

### PATCH /api/v1/categorias/{id}

Escopo: `categories:write`. Categorias do sistema (`is_system: true`, ex.: "Outros") não podem ter nome/hierarquia alterados ⇒ `422 invalid_category`.

### DELETE /api/v1/categorias/{id}

Escopo: `categories:write`. Arquivamento soft — nunca exclusão (preserva lançamentos que apontam pra categoria). Categorias do sistema não podem ser arquivadas ⇒ `409 not_archivable`.

### GET /api/v1/orcamentos

Escopo: `budgets:read`. Lista orçamentos padrão (mensais) e overrides de mês específico. Resposta `200`: `{ "data": [ { "id", "category": { "id", "name" }, "amount_cents", "amount", "month", "warn_threshold_pct" } ], "count": 1 }`. `month: null` ⇒ orçamento padrão de todo mês.

### POST /api/v1/orcamentos

Escopo: `budgets:write`.

```json
{ "category_id": "…", "limit": "800.00", "month": "2026-12-01", "warn_threshold_pct": 80 }
```

`category_id` precisa ser uma categoria de despesa. `month` é opcional (1º dia do mês; omitido = orçamento padrão). Só um orçamento por categoria/mês ⇒ duplicata responde `422 invalid_budget`. Resposta `201`: `{ "budget": { … } }`.

### PATCH /api/v1/orcamentos/{id}

Escopo: `budgets:write`. Só `limit`/`limit_cents` e `warn_threshold_pct` — categoria e mês não mudam (crie outro orçamento em vez disso).

### DELETE /api/v1/orcamentos/{id}

Escopo: `budgets:write`. Remove de verdade (sem soft delete). Resposta `200`: `{ "deleted": true }`.

### GET /api/v1/recorrentes

Escopo: `recurring:read`. Lista regras de lançamento recorrente (ativas por padrão; `?include_inactive=true` traz todas). Resposta `200`: `{ "data": [ { "id", "account": { "id", "name" }, "category": { "id", "name" } | null, "type", "amount_cents", "amount", "description", "frequency", "interval", "day_of_month", "start_date", "end_date", "next_occurrence", "active" } ], "count": 1 }`.

### POST /api/v1/recorrentes

Escopo: `recurring:write`.

```json
{ "account_id": "…", "category_id": "…", "type": "expense", "amount": "120.00", "description": "Assinatura", "frequency": "monthly", "day_of_month": 10, "start_date": "2026-12-10", "end_date": null }
```

`frequency` ∈ `weekly`, `monthly`, `yearly`. `interval` (padrão 1, ex.: a cada 2 meses) e `day_of_month` (só relevante para `monthly`) são opcionais. A primeira ocorrência é sempre `start_date`; a materialização das ocorrências seguintes roda num cron diário, fora desta API. Resposta `201`: `{ "recurring_rule": { … } }`.

### PATCH /api/v1/recorrentes/{id}

Escopo: `recurring:write`. Edita qualquer campo da regra e/ou ativa/desativa com `{ "active": false }` / `{ "active": true }` — uma regra desativada para de gerar novas ocorrências, mas nunca é excluída. `start_date`/`next_occurrence` nunca mudam por aqui.

### GET /api/v1/metas

Escopo: `goals:read`. Lista metas ativas (viagem, poupança, outras) com progresso calculado. O progresso nunca é um saldo de conta: é sempre a soma dos lançamentos (receita e despesa) feitos em `/lancamentos` na categoria dedicada da meta — criar a meta não aloca nada automaticamente. Resposta `200`: `{ "data": [ { "id", "name", "kind", "target": { "amount_cents", "amount" }, "current": { "amount_cents", "amount" }, "progress_pct", "target_date", "category": { "id", "name" }, "monthly_contribution": { "amount_cents", "amount" } | null, "archived_at" } ], "count": 1 }`. `kind` ∈ `saving`, `travel`, `other` (`debt` existe só em dados antigos; não é mais aceito na criação). `monthly_contribution` é o valor da próxima parcela em `/api/v1/bills`, quando a meta tem `target_date`.

Para quitar uma dívida (financiamento, empréstimo), use o módulo de **Dívidas** (`/dividas`) em vez de uma meta — ele tem saldo devedor derivado, parcela que se recalcula sozinha e suporte a mês com parcela reforçada. Ainda não tem endpoints de API v1 dedicados.

### POST /api/v1/metas

Escopo: `goals:write`.

```json
{ "name": "Viagem para a praia", "kind": "travel", "target": "5000.00", "target_date": "2027-01-15" }
```

Cria a meta e uma categoria de despesa dedicada a ela (visível em `/lancamentos` normalmente). `target_date` é opcional; quando informado, também cria uma conta a pagar mensal (ver `/api/v1/bills`) com o aporte necessário para cumprir o prazo — pagar essa conta lança o valor na categoria da meta. Resposta `201`: `{ "goal": { … } }`.

### GET /api/v1/metas/{id}

Escopo: `goals:read`. Resposta `200`: `{ "goal": { … } }`. ID inválido/de outra carteira ⇒ `404 not_found`.

### PATCH /api/v1/metas/{id}

Escopo: `goals:write`. Edita `name`, `kind`, `target`/`target_cents` e `target_date` — a categoria dedicada não muda. Mudar o valor-alvo ou o prazo recalcula o aporte mensal da conta a pagar (cria, atualiza ou cancela a série, conforme o caso).

### DELETE /api/v1/metas/{id}

Escopo: `goals:write`.

- Sem `?force=true`: arquivamento soft — a categoria e o histórico de lançamentos continuam intactos; a conta a pagar pendente da série é cancelada. Já arquivada ⇒ `409 already_archived`.
- Com `?force=true`: **exclusão definitiva** — remove a meta (e sua série de conta a pagar) do banco; a categoria dedicada é arquivada (nunca fica órfã). Tem aporte lançado ⇒ `409 has_linked_records`:

```bash
curl -s -X DELETE "https://<app>.vercel.app/api/v1/metas/7c1e0000-0000-4000-8000-000000000000?force=true" \
  -H "Authorization: Bearer $FIN_API_KEY"
```

```json
{ "error": { "code": "has_linked_records", "message": "Meta tem 2 lançamento(s) vinculado(s). Apague-os antes." } }
```
→ `409`. Apague os lançamentos da categoria da meta (`DELETE /api/v1/lancamentos/{id}`, um a um — nunca em cascata) antes de tentar de novo. Sem nenhum aporte, exclui direto: `200 { "deleted": true }`; um `GET` depois responde `404`.

### GET /api/v1/dividas

Escopo: `debts:read`. Lista dívidas ativas (financiamento, empréstimo) com saldo devedor calculado. O saldo nunca é armazenado: é sempre `total − soma dos lançamentos de despesa` (menos receita) na categoria dedicada da dívida — pagar a parcela gerada aqui, ou lançar manualmente na categoria, têm o mesmo efeito.

Resposta `200`:

```json
{
  "data": [
    {
      "id": "…",
      "name": "Financiamento do carro",
      "status": "active",
      "target": { "amount_cents": 3250000, "amount": "32500.00" },
      "paid": { "amount_cents": 80000, "amount": "800.00" },
      "remaining": { "amount_cents": 3170000, "amount": "31700.00" },
      "percent_paid": 2,
      "monthly_amount": { "amount_cents": 80000, "amount": "800.00" },
      "target_date": null,
      "due_day": 10,
      "first_due_date": null,
      "boost_months": [],
      "boost_amount": null,
      "amortization_mode": "reduce_term",
      "category": { "id": "…", "name": "Financiamento do carro" },
      "account_id": null,
      "next_installment": { "due_date": "2027-01-10", "amount_cents": 80000, "amount": "800.00" },
      "projected_payoff_date": "2030-05-10",
      "archived_at": null
    }
  ],
  "count": 1
}
```

- `status`: `active` ou `paid_off` (vira `paid_off` sozinho quando o saldo zera).
- `target_date` só é preenchido no modo "por prazo" — no modo "por parcela fixa" fica `null` e `projected_payoff_date` é só uma projeção simulando o plano mês a mês (considerando os meses reforçados).
- `next_installment`: a parcela pendente gerada em `/api/v1/bills` — ou, enquanto `first_due_date` ainda não chegou e nada foi pago, a data/valor previstos daquela primeira parcela, mesmo sem existir conta a pagar de verdade ainda (ver `first_due_date` abaixo). `null` quando a dívida está quitada.
- `first_due_date`: `null` por padrão (primeira parcela no próximo `due_day`, comportamento de sempre). Preenchido quando a dívida tem início no futuro — ver `POST /api/v1/dividas`.
- `amortization_mode`: hoje só `reduce_term` (pagar a mais abate a última parcela e encurta o prazo sozinho; `reduce_installment` existe no enum mas ainda não é oferecido).

### POST /api/v1/dividas

Escopo: `debts:write`. Cria a dívida, uma categoria de despesa dedicada a ela (visível em `/lancamentos` normalmente) e já gera a primeira parcela em `/api/v1/bills`.

**Corpo:**

| Campo | Obrigatório | Descrição |
|---|---|---|
| `name` | sim | Até 60 caracteres |
| `target` ou `target_cents` | sim (um dos dois) | Valor total da dívida |
| `due_day` | sim | Dia de vencimento, 1–31 (clampado ao último dia do mês quando ele é mais curto) |
| `target_date` | um dos dois com `monthly_amount(_cents)` | Modo "por prazo": calculamos a parcela mensal para zerar o saldo até essa data |
| `monthly_amount` ou `monthly_amount_cents` | um dos dois com `target_date` | Modo "por parcela fixa": calculamos a previsão de quitação |
| `boost_months` | não | Array de meses (1–12) com parcela reforçada, ex.: `[12]` para o 13º salário |
| `boost_amount` ou `boost_amount_cents` | obrigatório se `boost_months` não for vazio | Valor da parcela nesses meses |
| `account_id` | não | UUID da conta sugerida ao pagar a parcela |
| `first_due_date` | não | Dívida com início no futuro — ver abaixo |

```bash
curl -s -X POST https://<app>.vercel.app/api/v1/dividas \
  -H "Authorization: Bearer $FIN_API_KEY" \
  -H "Content-Type: application/json" \
  -d '{
    "name": "Financiamento do carro",
    "target": "32500.00",
    "monthly_amount": "800.00",
    "due_day": 10,
    "boost_months": [12],
    "boost_amount": "1600.00"
  }'
```

Resposta `201`: `{ "debt": { … } }` (mesmo formato de `GET /dividas`).

Erro de plano (nenhum ou os dois informados):

```json
{ "error": { "code": "invalid_request", "message": "target_date: Informe exatamente um entre target_date e monthly_amount(_cents)." } }
```

**Dívida com início no futuro (`first_due_date`):** por padrão a primeira parcela vence no próximo `due_day`. Quando a dívida só começa a ser paga daqui a alguns meses (ex.: um parcelamento combinado para começar em outra data), informe `first_due_date` (`YYYY-MM-DD`) — o dia precisa bater com `due_day` (aceita o clamp de fim de mês, ex.: `due_day: 30` com `first_due_date: "2027-02-28"`). Regras:

- Nenhuma conta a pagar real nasce em `/api/v1/bills` até `first_due_date` chegar — `next_installment` mostra a data/valor previstos mesmo assim. A conta é criada automaticamente (na próxima leitura da dívida) quando a data chega.
- `GET /pendencias` e `GET /resumo` (`projected_bills_*`/`combined_pending_bills_*`) só contam as parcelas dessa dívida a partir de `first_due_date` — meses anteriores não somam nada dela.
- No modo "por prazo" (`target_date`), a parcela mensal é calculada entre `first_due_date` e `target_date`; `first_due_date >= target_date` ⇒ `400 invalid_request`.
- `first_due_date` no passado ⇒ `400 invalid_date`. Dia que não bate com `due_day` ⇒ `400 invalid_request`.
- `PATCH /dividas/{id}` permite alterá-lo enquanto nenhum pagamento foi lançado; com pagamento já lançado ⇒ `409 invalid_transition`.

```bash
curl -s -X POST https://<app>.vercel.app/api/v1/dividas \
  -H "Authorization: Bearer $FIN_API_KEY" \
  -H "Content-Type: application/json" \
  -d '{
    "name": "Devolução Cassiline",
    "target": "5300.00",
    "monthly_amount": "700.00",
    "due_day": 15,
    "first_due_date": "2027-07-15"
  }'
```

### GET /api/v1/dividas/{id}

Escopo: `debts:read`. Resposta `200`: `{ "debt": { … } }`. ID inválido/de outra carteira ⇒ `404 not_found`.

### PATCH /api/v1/dividas/{id}

Escopo: `debts:write`. Edita qualquer campo; todos opcionais. A categoria dedicada não muda. `target_date` e `monthly_amount(_cents)` são mutuamente exclusivos — escolher um explicitamente recalcula o outro lado do plano **a partir do saldo devedor atual** (o que já foi pago nunca muda). `boost_months: []` remove o reforço. A parcela pendente (se houver) é recalculada com o plano novo. `first_due_date` só pode ser alterado enquanto nenhum pagamento foi lançado (ver acima) — depois do primeiro pagamento, `409 invalid_transition`.

```bash
curl -s -X PATCH https://<app>.vercel.app/api/v1/dividas/7c1e0000-0000-4000-8000-000000000000 \
  -H "Authorization: Bearer $FIN_API_KEY" \
  -H "Content-Type: application/json" \
  -d '{ "monthly_amount": "1000.00" }'
```

Resposta `200`: `{ "debt": { … } }`. ID inválido/de outra carteira ⇒ `404 not_found`.

### DELETE /api/v1/dividas/{id}

Escopo: `debts:write`.

- Sem `?force=true`: arquivamento soft — a categoria e o histórico de lançamentos continuam intactos; a parcela pendente é cancelada. Já arquivada ⇒ `409 already_archived`.
- Com `?force=true`: **exclusão definitiva** — remove a dívida (e suas parcelas em `/api/v1/bills`) do banco; a categoria dedicada é arquivada (nunca fica órfã). Tem pagamento lançado ⇒ `409 has_linked_records`:

```bash
curl -s -X DELETE "https://<app>.vercel.app/api/v1/dividas/7c1e0000-0000-4000-8000-000000000000?force=true" \
  -H "Authorization: Bearer $FIN_API_KEY"
```

```json
{ "error": { "code": "has_linked_records", "message": "Dívida tem 1 pagamento(s) vinculado(s). Apague-os antes." } }
```
→ `409`. Apague os lançamentos da categoria da dívida (`DELETE /api/v1/lancamentos/{id}`, um a um — nunca em cascata) antes de tentar de novo. Sem nenhum pagamento, exclui direto: `200 { "deleted": true }`; um `GET` depois responde `404`, e a dívida some de `GET /dividas` e de `/pendencias`.

### POST /api/v1/dividas/{id}/pagamentos

Escopo: `debts:write` + `transactions:write` (sempre cria ou paga um lançamento real — `403 forbidden` sem `transactions:write`). Registra um pagamento. Quando há parcela pendente, paga ESSA parcela — se o valor informado for diferente do previsto, a parcela é ajustada antes, o que já recalcula a próxima automaticamente (pagar mais encurta o prazo; pagar menos não quita a parcela, então pague o valor cheio para marcá-la como paga). Sem parcela pendente, lança direto na categoria da dívida e verifica se quitou.

```bash
curl -s -X POST https://<app>.vercel.app/api/v1/dividas/7c1e0000-0000-4000-8000-000000000000/pagamentos \
  -H "Authorization: Bearer $FIN_API_KEY" \
  -H "Content-Type: application/json" \
  -d '{ "amount": "1000.00" }'
```

Resposta `201`: `{ "payment": { "transaction_id", "amount_cents", "paid_on" }, "debt": { … } }` (o mesmo formato de `GET /dividas/{id}`, já com saldo e próxima parcela recalculados). Dívida já quitada ⇒ `409 already_paid_off`.

Editar ou excluir um pagamento é editar/excluir o lançamento em `PATCH`/`DELETE /api/v1/lancamentos/{id}` (ele é um lançamento normal na categoria da dívida) — o saldo é sempre recalculado ao vivo. A única ressalva: isso não reajusta sozinho o valor da parcela pendente já gerada; para isso, registre outro pagamento ou edite a dívida via `PATCH /dividas/{id}`.

### GET /api/v1/dividas/{id}/cronograma

Escopo: `debts:read`. Projeção mês a mês da parcela pendente até a quitação (considerando meses reforçados). Dívida quitada ou sem parcela gerada ⇒ lista vazia.

Resposta `200`:

```json
{
  "installments": [
    { "due_date": "2027-01-10", "amount_cents": 80000, "amount": "800.00" },
    { "due_date": "2027-02-10", "amount_cents": 80000, "amount": "800.00" }
  ],
  "payoff_date": "2027-02-10",
  "installments_remaining": 2
}
```

---

### GET /api/v1/contatos

Telefones do WhatsApp cadastrados na carteira, cada um ligado a um membro. Serve para o lançamento ficar no nome de quem mandou a mensagem.

**Por que existe:** sem `author_user_id`, todo lançamento fica no nome do **dono da chave**. Isso é errado quando uma pessoa cria a chave para outra carteira (ex.: o owner que criou a carteira vinculada dos pais) ou quando várias pessoas falam com o mesmo assistente.

**Consulta pelo telefone** (escopo `contacts:read` **ou** `transactions:write`):

```bash
curl -s "https://<app>.vercel.app/api/v1/contatos?phone=%2B5511999998888" \
  -H "Authorization: Bearer $FIN_API_KEY"
```

`phone` aceita E.164 (`+5511999998888`), só dígitos com DDI (`5511999998888`) ou o JID do WhatsApp (`5511999998888@s.whatsapp.net`). Codifique o `+` como `%2B` na query. Para celulares brasileiros, a busca também tenta a forma com/sem o 9º dígito, porque o WhatsApp às vezes entrega números antigos sem ele. O cadastro exato tem prioridade.

Resposta `200`:

```json
{
  "contact": {
    "id": "…",
    "phone_number": "+5511999998888",
    "user_id": "…",
    "user_name": "Débora",
    "created_at": "2026-12-22T12:00:00.000Z"
  }
}
```

Sem cadastro para o telefone (ou o membro saiu da carteira): `404` com `code: "not_found"`.

**Lista** (sem `phone`, escopo `contacts:read`): `{ "data": [contact, …], "count": N }`.

#### Fluxo recomendado para o assistente ("Muse")

1. **Peça os escopos certos na chave.** Para o fluxo completo abaixo, a chave usada pelo Muse em cada carteira precisa de `contacts:read` (ou `transactions:write`, que já basta para a consulta), `contacts:write` (só se o próprio Muse for cadastrar o telefone, ao invés do dono fazer isso pela UI em `/configuracoes/whatsapp`) e `notifications:write` (para ligar/desligar notificações a pedido de quem está no WhatsApp). Sem `contacts:write` nem `notifications:write`, o Muse ainda funciona — só não consegue se auto-cadastrar nem atender "desativa minhas notificações" — e deve avisar o usuário que falta conceder esses escopos na chave (tela `/configuracoes/api`).
2. Ao receber a mensagem, pegue o telefone do remetente (o JID serve).
3. Chame `GET /contatos?phone=<remetente>` com a chave da carteira de destino.
4. Se vier `200`, envie `author_user_id: contact.user_id` no `POST /lancamentos`, e também em `POST /bills` e `POST /dividas`, se usar.
5. Se vier `404` e a chave tiver `contacts:write`, o Muse pode se auto-cadastrar nessa conversa: pergunte "você é [nome de algum membro]?" (liste `GET /contatos` para ver quem já tem telefone e infira quem falta) e, confirmado, chame `POST /contatos` com o telefone do remetente e o `user_id` da pessoa. Sem `contacts:write`, apenas avise que o telefone não está cadastrado e que o dono da carteira pode cadastrá-lo em `/configuracoes/whatsapp`.
6. Se vier `404` e não quiser/puder se auto-cadastrar nesta mensagem, **não** envie `author_user_id`. O lançamento cai no dono da chave, como antes.
7. Pode guardar o resultado em cache por alguns minutos, por carteira e telefone. Erros `5xx`/`429` seguem o passo 6.
8. **Ligar/desligar notificações:** quando o usuário pedir algo como "desativa minhas notificações" ou "quero voltar a receber avisos", resolva o `user_id` dele como no passo 3 e chame `PATCH /notificacoes` com `{ "push_enabled": false|true, "author_user_id": contact.user_id }` (requer escopo `notifications:write`). Confirme de volta no WhatsApp o novo estado.

### POST /api/v1/contatos

Escopo `contacts:write`. Só funciona com a chave do **dono** da carteira (ou a chave gerenciada pelo owner que criou a carteira vinculada). A chave de um membro comum recebe `403`.

```json
{ "phone_number": "+55 11 99999-8888", "user_id": "…" }
```

| Campo | Obrigatório | Regras |
|---|---|---|
| `phone_number` | sim | Normalizado para E.164 (`+` + DDI + número, 8 a 15 dígitos). Pontuação e espaços são ignorados |
| `user_id` | sim | Deve ser membro da carteira |

Respostas: `201` com `{ "contact": {...} }`, `409 phone_already_registered` (o número já existe nesta carteira, em qualquer formato), `422 invalid_phone` ou `422 user_not_found`. O mesmo número pode estar em carteiras diferentes.

Também dá para cadastrar pela UI, em `/configuracoes/whatsapp` (só o dono). A tela mostra a carteira do dono e as carteiras vinculadas que ele criou.

### PATCH /api/v1/contatos/{id}

Escopo `contacts:write`, só dono. Corpo com `phone_number` e/ou `user_id` (mesmas regras do POST). Responde `200` com `{ "contact": {...} }`, ou `404` se o id não existir nesta carteira.

### DELETE /api/v1/contatos/{id}

Escopo `contacts:write`, só dono. Responde `200` com `{ "deleted": true }`, ou `404`.

---

### GET /api/v1/notificacoes

Consulta o interruptor "Receber notificações" (`users.push_enabled`) de um membro. Escopo `notifications:write`.

```bash
curl -s "https://<app>.vercel.app/api/v1/notificacoes?user_id=<uuid>" \
  -H "Authorization: Bearer $FIN_API_KEY"
```

Sem `user_id`, responde sobre o dono da chave. Resposta `200`: `{ "user_id": "…", "push_enabled": true }`. `user_id` que não pertence à carteira: `422 author_not_found`.

### PATCH /api/v1/notificacoes

Liga/desliga notificações push de um membro. Escopo `notifications:write`.

```json
{ "push_enabled": false, "author_user_id": "…" }
```

| Campo | Obrigatório | Regras |
|---|---|---|
| `push_enabled` | sim | `true`/`false` |
| `author_user_id` | não | Deve ser membro da carteira. Sem este campo, afeta o dono da chave — resolva o remetente com `GET /contatos?phone=` primeiro (ver "Fluxo recomendado" acima) |

Resposta `200`: `{ "user_id": "…", "push_enabled": false }`. `author_user_id` que não pertence à carteira: `422 author_not_found`.

---

### Faturas de cartão (`/api/v1/faturas*`)

Ciclo de fatura por cartão de crédito. Regras que o assistente deve saber:

- **Compra no cartão continua sendo despesa** (conta no orçamento na data da compra). **Pagar a fatura é uma transferência** (conta de origem → cartão), nunca despesa — não lance o pagamento da fatura como despesa nem crie regra recorrente "fatura".
- **Ativação é opt-in por cartão.** Cartão precisa de `closing_day`/`due_day` (`PATCH /contas/{id}`) e de `POST /faturas/ativar` com `confirm: true`. Antes disso as rotas respondem `422 card_cycle_not_configured` / `card_cycle_not_active`.
- Período da fatura: `[period_start, closing_date)` — `closing_date` é **exclusivo** (compra no dia do fechamento cai na fatura seguinte). `last_purchase_date` é o último dia que ainda entra.
- Compra com data num período já fechado cai na **próxima fatura aberta**. A resposta de `POST /lancamentos` traz `card_invoice` dizendo em qual fatura a compra entrou.
- A fatura fecha sozinha no dia do fechamento (cron diário) e vira uma conta a pagar (aparece em `/pendencias` com `card_invoice_id`). Os membros recebem um push "Fatura fechada".
- v1: só pagamento **integral**.
- Todas aceitam `account` (nome) ou `account_id`. Sem nenhum dos dois, usam o único cartão com ciclo ativo; com mais de um, `422 account_required` + `available_cards`.
- `warnings[]` com `code: "recurring_rule_overlap"`: há uma regra recorrente que parece simular a fatura (contaria o gasto 2x) — sugira desativá-la.

Objeto `invoice`:

```json
{
  "id": "…", "account": { "id": "…", "name": "Nubank" },
  "reference_month": "2027-02", "period_start": "2027-01-05", "closing_date": "2027-02-05",
  "last_purchase_date": "2027-02-04", "due_date": "2027-02-12", "days_until_due": 20,
  "status": "open", "total_cents": 15000, "total": "150.00",
  "expense_cents": 15000, "income_cents": 0, "carried_balance_cents": 0, "transaction_count": 1,
  "closed_total_cents": null, "closed_at": null, "closed_automatically": null, "paid_at": null,
  "bill": null
}
```

`status`: `open` (recebendo compras) → `closed` (fechada, com `bill` pendente) → `paid`. Fatura que fecha com total ≤ 0 (estornos ≥ compras) vai direto para `paid` e o crédito entra em `carried_balance_cents` da seguinte. `bill` (quando fechada): `{ id, status, amount_cents, amount, suggested_source_account_id, paid_transaction_id }`.

#### POST /api/v1/faturas/ativar

Escopos `invoices:write` + `accounts:write`. Corpo: `{ "account": "Nubank", "confirm": true }`.

Sem `confirm: true` responde só a **prévia** (`preview: true`, nada gravado) — mostre ao usuário e peça confirmação. Com `confirm: true`: cria a fatura aberta do ciclo corrente, liga os lançamentos com data dentro desse ciclo (nada antes nem depois) e **reconcilia o saldo** do cartão (`balance_adjustment_cents` em `initial_balance_cents`) para que saldo = −(fatura aberta). Compras de ciclos anteriores são tratadas como já pagas; lançamentos anteriores ao início do ciclo nunca entram em fatura.

Resposta: `{ activated, already_active, preview, account, first_invoice: { reference_month, period_start, closing_date, due_date }, linked_transaction_count, open_total_cents, previous_balance_cents, balance_adjustment_cents, new_balance_cents, invoice, warnings }`. Erros: `422 not_a_credit_card`, `422 card_cycle_not_configured`.

#### GET /api/v1/faturas/atual

Escopo `invoices:read`. Query: `account` ou `account_id`. Resposta: `{ today, invoice, pending_payment: [invoice…], warnings }` — `invoice` é a fatura aberta corrente com o total parcial; `pending_payment` são as fechadas aguardando pagamento.

#### GET /api/v1/faturas

Escopo `invoices:read`. Query: `account`/`account_id` (opcional), `status` (`open`|`closed`|`paid`|`all`, padrão `all`), `limit` (1–100, padrão 12). Resposta: `{ today, data: [invoice…], count }`, mais recentes primeiro.

#### GET /api/v1/faturas/{id}

Escopo `invoices:read`. Resposta: `{ invoice, transactions: [{ id, type, amount_cents, amount, description, occurred_on, category }] }`.

#### POST /api/v1/faturas/fechar

Escopo `invoices:write`. Corpo: `{ "account": "Nubank", "invoice_id"?: "…", "force"?: true, "expected_total"?: "150.00" }`.

Fecha a fatura aberta mais antiga (ou `invoice_id`). Idempotente: já fechada ⇒ `200` com `changed: false`. Antes do dia de fechamento ⇒ `409 invoice_not_due_to_close`; `force: true` antecipa (a fatura passa a terminar hoje; recusado com `409 next_invoice_exists` se a seguinte já existe). `expected_total` (o valor do app do banco) só compara: `difference_cents = expected − total`, sem ajustar nada. Resposta: `{ changed, invoice, difference_cents, warnings }`. Sem fatura aberta: `422 no_closable_invoice`.

#### POST /api/v1/faturas/pagar

Escopos `invoices:write` + `transactions:write`. Corpo: `{ "account": "Nubank", "source_account"?: "Itaú", "source_account_id"?: "…", "invoice_id"?: "…", "amount"?: "150.00", "paid_date"?: "YYYY-MM-DD" }`.

Paga integralmente a fatura fechada mais antiga (ou `invoice_id`) com uma transferência da conta de origem para o cartão. Sem `source_account`, usa a sugerida (`bill.suggested_source_account_id`, a conta padrão). Idempotente (`changed: false` se já paga). Resposta: `{ changed, invoice, bill }`. Erros: `409 invoice_open` (feche antes), `422 no_payable_invoice`, `422 partial_payment_unsupported` (`amount` diferente do total), `422 invalid_source_account` (origem inexistente, cartão ou vale). O mesmo pagamento pode ser feito por `PATCH /bills/{id}` com `status: "paid"`.

#### POST /api/v1/faturas/reabrir

Escopo `invoices:write`. Corpo: `{ "account": "Nubank", "invoice_id"?: "…" }`. Reabre a fatura fechada mais recente ainda não paga (apaga a conta a pagar dela) para corrigir lançamentos e fechar de novo. Erros: `409 invoice_open`, `409 invoice_paid`, `422 no_reopenable_invoice`.

#### Interações com outras rotas

- `PATCH/DELETE /bills/{id}` numa conta de fatura: editar valor/vencimento, cancelar ou excluir ⇒ `409 managed_by_invoice` (reabra a fatura). `account_id` (origem sugerida) e descrição podem mudar.
- `PATCH/DELETE /lancamentos/{id}` na transferência de pagamento de fatura ⇒ `409 managed_by_invoice`; num lançamento de fatura paga (valor/data/conta ou excluir) ⇒ `409 invoice_paid`. Editar/excluir lançamento de fatura fechada recalcula a conta a pagar dela.
- `PATCH /contas/{id}` mudando `closing_day`/`due_day`/`type` de cartão ativo: vale só para a **próxima** fatura; recusado com `409 closed_invoice_pending` se há fatura fechada sem pagamento, e `409 card_cycle_active` ao tentar apagar os dias.

---

### Orçamento base zero (`/api/v1/orcamentos/base-zero*`)

Modo opcional, por carteira (estilo YNAB): todo dinheiro que entra precisa ganhar uma função. O assistente gerencia tudo por aqui. Escopos: `budgets:read` (leitura) e `budgets:write` (escritas) — sem escopo novo. Ativar/desativar exige também ser o **dono** da carteira.

Conceitos (o assistente deve explicar assim ao usuário):

- **A distribuir (RTA, `ready_to_assign_cents`)**: dinheiro das contas *dentro do orçamento* ainda sem categoria. Sobe com receitas; desce ao alocar.
- **Disponível (`available_cents`) por categoria**: `carry + alocado − gasto`. Saldo **positivo rola** para o mês seguinte; saldo **negativo NÃO rola** — o excesso é descontado do RTA no mês seguinte.
- Contas **dentro do orçamento**: corrente, poupança, dinheiro, cartão de crédito, outros. **Fora**: investimento, vale-refeição, vale-combustível (gasto nelas não mexe em nada).
- Compra no cartão consome a categoria **na data da compra**. **Pagar a fatura é transferência entre contas do orçamento ⇒ não muda RTA nem disponíveis.**
- Transferência/recarga de uma conta do orçamento **para** investimento ou vale **reduz o RTA** (o dinheiro saiu do orçamento). O inverso aumenta.
- Despesa **sem categoria** (ou em categoria arquivada) reduz o RTA **já no mês corrente**. Receita sem categoria ou em categoria de receita soma ao RTA. Receita com categoria de despesa é recusada.
- Só se aloca em **categoria principal de despesa**; o gasto das subcategorias soma no pai.
- As metas mensais cadastradas em `/orcamentos` viram a **meta** (`target_cents`) de cada categoria, usada por `distribuir-metas`.

Categoria: `category` (nome, casado sem acento/maiúsculas) **ou** `category_id`. Nome não encontrado ⇒ `422 category_not_found` + `category_suggestions`. Valores: `amount` (string decimal) **ou** `amount_cents`. Mês: `month` `YYYY-MM` (padrão: mês atual; até 12 meses à frente; nunca antes do início ⇒ `422 month_before_start` / `month_out_of_range`).

Fluxo recomendado para o Muse:

1. `GET /orcamentos/base-zero` → se `mode: "classic"`, pergunte se o dono quer ativar.
2. `POST /orcamentos/base-zero/ativar` (dono). Se vier `409 card_reconciliation_pending`, mostre `pending_cards` (prévia do ajuste de saldo de cada cartão), confirme com o usuário e rode `POST /faturas/ativar` com `confirm: true` para cada cartão; depois repita a ativação. A resposta traz `unbudgeted_spent_cents` (gastos do mês já lançados que aparecem como excesso até serem cobertos).
3. "Recebi o salário" → lançar a receita normalmente (`POST /lancamentos`) e mostrar o novo RTA.
4. "Coloca 600 no mercado" → `POST /orcamentos/base-zero/alocacoes` (`assign`). "Tira 50 do lazer" → `unassign`. "Mercado fica com 800 este mês" → `set`.
5. "Passa 100 do lazer pro mercado" → `POST /orcamentos/base-zero/movimentacoes`.
6. "Distribui pelas metas" → `POST /orcamentos/base-zero/distribuir-metas`.
7. Depois de lançar uma despesa, use `envelope` da resposta de `POST /lancamentos` para dizer quanto sobrou na categoria.
8. "Desfaz" → `DELETE /orcamentos/base-zero/movimentacoes/{group_id}` (o `group_id` vem na resposta de cada escrita e no histórico).

Sempre gere uma `Idempotency-Key` nova por intenção do usuário (ex.: ID da mensagem do WhatsApp) e reenvie a MESMA chave só em retentativas. Mesma chave com corpo diferente ⇒ `409 idempotency_key_conflict`.

#### GET /api/v1/orcamentos/base-zero

Escopo `budgets:read`. Query: `month` (`YYYY-MM`). Modo clássico ⇒ `200 { "mode": "classic", "start_month": null, "message" }`. No modo base zero:

```json
{
  "mode": "zero_based", "start_month": "2027-01", "month": "2027-03", "current_month": "2027-03",
  "is_historical": false,
  "ready_to_assign_cents": 120000, "ready_to_assign": "1200.00", "over_assigned": false,
  "breakdown": { "opening_cents": 50000, "income_cents": 900000, "net_off_budget_cents": -10000,
                 "allocated_cents": 800000, "overspent_prior_cents": 15000, "uncategorized_cents": 5000 },
  "totals": { "carry_cents": 0, "assigned_cents": 300000, "spent_cents": 180000, "available_cents": 140000 },
  "categories": [
    { "category": { "id": "…", "name": "Mercado" }, "carry_cents": 2000, "assigned_cents": 60000,
      "spent_cents": 45000, "available_cents": 17000, "available": "170.00",
      "target_cents": 60000, "status": "funded", "archived": false }
  ]
}
```

`status`: `overspent` (disponível < 0), `funded`/`underfunded` (alocado ≥/< meta), `ok` (sem meta). `RTA = opening + receitas + net_off_budget − alocado − excesso dos meses anteriores − sem categoria do mês`. `opening` = saldo das contas do orçamento antes do mês de início (sempre recalculado: conta nova entra com o saldo inicial). Mês passado (`is_historical: true`) mostra o estado "como era" naquele mês (só alocações até ele). `over_assigned: true` ⇒ alocou mais do que tinha (RTA negativo): sugira retirar de alguma categoria.

#### POST /api/v1/orcamentos/base-zero/ativar

Escopo `budgets:write` + dono. Corpo: `{ "start_month"?: "YYYY-MM" }` (padrão: mês atual; até 36 meses atrás). Idempotente (já ativo ⇒ `already_active: true`, início não muda — desative antes para trocar). Resposta: `{ activated, already_active, reused_allocation_count, unbudgeted_spent_cents, state }` (`state` = mesmo objeto do GET). Erros: `403 owner_required`, `409 card_reconciliation_pending` (com `pending_cards: [{ account: { id, name }, previous_balance_cents, balance_adjustment_cents, new_balance_cents, open_total_cents }]`), `422 month_out_of_range`.

#### POST /api/v1/orcamentos/base-zero/desativar

Escopo `budgets:write` + dono. Volta ao modo clássico; as alocações ficam no histórico (reativar com início igual/anterior volta a contá-las). Resposta: `{ deactivated, mode: "classic" }`.

#### POST /api/v1/orcamentos/base-zero/alocacoes

Escopo `budgets:write`. **`Idempotency-Key` obrigatória em `assign`/`unassign`** (header ou `idempotency_key`). Corpo:

```json
{ "operation": "assign", "category": "Mercado", "amount": "600.00", "month"?: "2027-03", "note"?: "…" }
```

`assign` soma; `unassign` retira (recusa se a categoria ficaria negativa em algum mês daí em diante); `set` define o alocado do mês (aceita 0; dispensa a chave — repetir dá diferença 0). Resposta `201` (ou `200` em repetição/sem mudança): `{ changed, idempotent_replay, group_id, delta_cents, month, category: { id, name, carry_cents, assigned_cents, spent_cents, available_cents, available }, ready_to_assign_cents, ready_to_assign, over_assigned }`. Erros: `422 insufficient_category_balance` (+ `available_cents` = quanto dá para retirar), `422 category_not_root`, `422 category_not_expense`, `422 category_not_found`, `409 zero_based_disabled`, `409 idempotency_key_conflict`.

#### POST /api/v1/orcamentos/base-zero/movimentacoes

Escopo `budgets:write`. **`Idempotency-Key` obrigatória.** Corpo: `{ "from_category": "Lazer", "to_category": "Mercado", "amount": "100.00", "month"?: "YYYY-MM", "allow_negative"?: false, "note"?: "…" }` (ou `from_category_id`/`to_category_id`). Origem sem saldo ⇒ `422 insufficient_category_balance` com `available_cents`; `allow_negative: true` força (só com confirmação explícita do usuário). Mesma categoria ⇒ `422 same_category`. Resposta `201`: `{ changed, idempotent_replay, group_id, month, amount_cents, amount, from: {…}, to: {…}, ready_to_assign_cents }`.

#### GET /api/v1/orcamentos/base-zero/movimentacoes

Escopo `budgets:read`. Query: `month`, `limit` (1–100, padrão 20). Histórico de operações (atribuições, movimentações, distribuições e estornos), por `group_id`, mais recentes primeiro: `{ data: [{ group_id, kind, month, created_at, created_by_user_id, note, reversed, legs: [{ id, category, amount_cents, kind }] }], count }`.

#### DELETE /api/v1/orcamentos/base-zero/movimentacoes/{group_id}

Escopo `budgets:write`. Desfaz qualquer operação do histórico inserindo as linhas inversas (nada é apagado). Idempotente: já desfeita ⇒ `200 { reversed: false }`. Se a categoria que recebeu o dinheiro já gastou ⇒ `422 insufficient_category_balance`; `?allow_negative=true` força. `404 not_found` se o grupo não existe. Resposta: `{ reversed, group }`.

#### POST /api/v1/orcamentos/base-zero/distribuir-metas

Escopo `budgets:write`. Corpo: `{ "month"?: "YYYY-MM" }`. Para cada categoria com meta no mês, em ordem alfabética, atribui o que falta até a meta, limitado pelo RTA. Repetir não duplica. Resposta (`201` se alocou algo): `{ group_id, month, filled: [{ category, target_cents, amount_cents }], unfunded: [{ category, missing_cents }], ready_to_assign_cents }`.

#### Interações com outras rotas (modo base zero)

- `POST /lancamentos` continua devolvendo `budget` (clássico) e passa a devolver também `envelope: { category, available_cents, available, month }` (ou `null` no modo clássico / sem categoria / conta fora do orçamento).
- `POST /lancamentos` e `PATCH /lancamentos/{id}`: receita com categoria de despesa (ou o contrário) ⇒ recusada (`422 category_not_found` no POST, `422 category_kind_mismatch` no PATCH).
- `PATCH /categorias/{id}` trocando `parent_id` de categoria com alocações (ou cujo pai antigo/novo tem alocações) ⇒ `409 category_has_allocations`.
- `DELETE /categorias/{id}` (arquivar): disponível ≠ 0 ⇒ `409 category_has_balance` (+ `available_cents`; mova o saldo antes); categoria que já recebeu alocações ⇒ `409 category_has_allocations`.
- `PATCH /contas/{id}` mudando `type` entre dentro/fora do orçamento ⇒ `409 account_type_changes_budget`.
- `POST /faturas/ativar` depois do modo ativo: o ajuste de saldo do cartão entra no `opening` (o RTA muda pelo `balance_adjustment_cents`). Por isso a ativação do base zero exige reconciliar os cartões antes.

---

### Open Finance (Pluggy)

O usuário pode conectar uma conta corrente ou poupança do app à conta real dele no banco, pelo Pluggy Passport (credencial Pluggy própria do usuário). A conexão é feita na UI do app, não pela API. A partir daí, a conta vira **espelho do banco**: os lançamentos dela entram só pelo `POST /api/v1/sync`, como lançamentos reais **sem categoria** ("a revisar"). O Muse categoriza com o `PATCH /api/v1/lancamentos/{id}` de sempre.

Em `GET /contas` e `GET /contas/{id}`, cada conta traz `provider` (`manual` \| `pluggy`), `sync_status` (`ok` \| `error` \| `login_required` \| `null`) e `last_synced_at` (ISO ou `null`).

Regras de uma conta sincronizada (`provider: pluggy`; lançamentos dela com `source: pluggy`):

- Criar lançamento ou transferência nela, ou mover um lançamento para ela ⇒ `409 account_synced`.
- Nos lançamentos importados, só `category_id`, `description` e `notes` podem mudar. Valor, data e conta ⇒ `409 account_synced`.
- `DELETE /lancamentos/{id}` funciona normalmente. O lançamento apagado **não volta** no próximo sync.
- Ela nunca é a conta padrão. Lançamento sem `account_id` não cai nela.
- Pagar fatura de cartão a partir dela ainda não é suportado (`409 account_synced`). Use outra conta.
- Só entram transações já compensadas no banco (`POSTED`). Uma transação pendente entra quando compensar. Por isso o saldo do banco pode ficar alguns dias diferente do saldo do app.
- Uma transferência entre duas contas sincronizadas aparece como duas linhas comuns (despesa numa conta, receita na outra), não como transferência. O app só marca as duas como possível par. Pergunte ao usuário antes de tratar como gasto ou receita real.

#### POST /api/v1/sync

Escopo: `sync:write` (ver nota em [Escopos](#escopos) para a chave do Muse já existente). Sem corpo.

Importa o extrato novo de todas as contas sincronizadas **da carteira da chave**. É seguro repetir:

- Uma conexão sincronizada há menos de 50 minutos, ou com sync em andamento, é pulada. Ela não entra em `synced`.
- Uma transação já importada nunca é recriada, mesmo se o usuário a apagou.
- Erro numa conexão (ex. login no banco expirado) não impede as outras. A conexão com erro aparece em `errors`.
- A resposta pode levar até ~60 s se houver várias conexões lentas.

```bash
curl -s -X POST https://<app>.vercel.app/api/v1/sync \
  -H "Authorization: Bearer $FIN_API_KEY"
```

Resposta `200`:

```json
{ "synced": 2, "created": 5, "errors": [{ "connection_id": "…", "code": "login_required" }] }
```

| Campo | Descrição |
|---|---|
| `synced` | Conexões sincronizadas agora. `0` = nada a fazer (já sincronizado há pouco, ou outra chamada em andamento). Não é erro |
| `created` | Lançamentos importados nesta chamada |
| `errors[].code` | `login_required` (o usuário precisa refazer o login do banco no app), `credentials_missing`/`credentials_invalid` (credencial Pluggy do dono da conexão ausente ou recusada), `account_not_found`, `unavailable` (Pluggy fora ou lenta; tenta de novo no próximo sync), `error` |

Quando `created > 0` ou uma conexão passa a falhar, os membros recebem **uma** notificação push com o resumo (nunca uma por lançamento).

**Frequência:** chame `POST /sync` a cada **~50 minutos**, não a cada 60 exatos. A janela mínima entre syncs da mesma conexão é de 50 min, então um intervalo de 60 min com atraso pode pular uma rodada. Chame também antes de responder uma pergunta sobre saldo ou extrato, se a última chamada foi há mais de 50 min. Quando não há nada a fazer, a rota responde rápido.

**Checklist de onboarding (primeira conta conectada):**

1. Ao notar que a carteira conectou a primeira conta ao banco (em `GET /contas`, uma conta passou a ter `"provider": "pluggy"`; ou o usuário avisou), chame `POST /sync` uma vez.
2. Depois chame `GET /lancamentos?needs_review=true` (seguindo `next_cursor` até `null`).
3. Ofereça ajuda proativamente para categorizar o que veio do banco ("Chegaram 23 lançamentos do banco sem categoria. Quer que eu sugira as categorias?"). Não espere o usuário perguntar.
4. Categorize com `PATCH /lancamentos/{id}` (`category_id`). O lançamento sai de `needs_review=true` na hora.

## Verificação deste contrato

- Os formatos de resposta e os códigos de erro acima foram conferidos contra os Route Handlers em `src/app/api/v1/**` e os helpers em `src/server/api/**`.
- `npx vitest run tests/integration/api-v1.test.ts tests/unit/respond.test.ts` passou (32 testes).
- `/contatos`: `npx vitest run tests/integration/api-v1-contatos.test.ts` cobre cadastro, consulta, 404 sem cadastro, bloqueio de membro comum, unicidade por carteira e o fluxo da carteira vinculada.
- Os exemplos de `curl` **não foram executados contra um servidor ativo**. Não há ambiente de produção nem chave real neste ambiente. Antes de publicar, rode `GET /health` com uma chave de teste.
