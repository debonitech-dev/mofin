# API v1 — contrato para o assistente de WhatsApp

Esta é a única API externa do app. Ela é consumida por servidor-a-servidor (o assistente externo) com uma chave de API pessoal. Não há CORS e cookies de sessão são ignorados.

- **Base:** `https://<app>.vercel.app/api/v1`
- **Autenticação:** `Authorization: Bearer <chave>`
- **Formato:** JSON UTF-8
- **Chave:** formato `fin_live_` + 43 caracteres. Gerada em `/configuracoes/api` e exibida uma única vez.

Nos exemplos, `$FIN_API_KEY` é um placeholder. Nunca use uma chave real em documentação, chat ou log.

```bash
export FIN_API_KEY="<sua-chave>"   # valor fictício no exemplo
```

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
| 403 | `forbidden` | Chave válida, mas sem o escopo exigido pela rota |
| 404 | `not_found` | ID inexistente ou de outra carteira (a API não revela a diferença) |
| 409 | `invalid_transition` | `PATCH /bills/{id}` com transição inválida (ex.: pagar conta cancelada) |
| 413 | `payload_too_large` | Corpo acima de 8 KB |
| 422 | `category_not_found` | `category_id` inexistente para o tipo |
| 422 | `author_not_found` | `author_user_id` não pertence à carteira |
| 422 | `account_not_found` | Conta informada não existe (ver nota abaixo) |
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
| `transactions:write` | `POST /lancamentos` |
| `reports:read` | `GET /resumo` |
| `bills:read` | `GET /pendencias`, `GET /bills` |
| `bills:write` | `POST /bills`, `PATCH /bills/{id}` |

`GET /health` aceita qualquer chave válida. Chaves criadas antes de um escopo novo não ganham esse escopo automaticamente. O usuário precisa marcá-lo ao criar ou editar a chave. Por padrão, a UI marca `transactions:write`, `transactions:read` e `reports:read`. `bills:read` e `bills:write` começam desmarcados. Membros, convites, chaves e importação não são acessíveis pela API.

### Paginação

Não há cursor. Use `limit` para restringir o número de itens:

| Rota | `limit` padrão | Máximo |
|---|---|---|
| `GET /lancamentos` | 20 | 100 |
| `GET /pendencias` e `GET /bills` | 50 | 100 |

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
  "count": 1
}
```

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
| `category` ou `category_id` | não | Nome (sem diferenciar maiúsculas) ou UUID. Não combine os dois |
| `account` ou `account_id` | não | Nome ou UUID. Sem informar, usa a conta padrão com `account_inferred: true` |
| `occurred_on` | não | `YYYY-MM-DD`. Padrão: hoje |
| `author_user_id` | não | Deve ser membro da carteira. Padrão: dono da chave |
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
  "overdue_bills_cents": 0, "overdue_bills_count": 0
}
```

Com `group_by=month`, a chave `by_month` aparece no lugar de `by_category`: `[{ "month", "income_cents", "expense_cents", "net_cents" }]`.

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

```bash
curl -s -X POST https://<app>.vercel.app/api/v1/bills \
  -H "Authorization: Bearer $FIN_API_KEY" \
  -H "Content-Type: application/json" \
  -d '{ "description": "Energia", "amount": "189.00", "due_date": "2026-12-22", "category": "Contas da casa" }'
```

Resposta `201`:

```json
{
  "bill": { "id": "7c1e…", "description": "Energia", "amount_cents": 18900, "amount": "189.00", "due_date": "2026-12-22", "status": "pending", "is_overdue": false, "days_until_due": 2, "category": { "id": "…", "name": "Contas da casa" }, "account_id": null, "paid_transaction_id": null, "paid_at": null, "recurrence_id": null },
  "category_status": "matched",
  "category_suggestions": []
}
```

Categoria não encontrada por nome não bloqueia a criação. A conta fica sem categoria, com `category_status: "needs_review"` e sugestões.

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

**Marcar como paga:**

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

Resposta `200`: `{ "bill": { … status "paid", "paid_transaction_id": "…" }, "changed": true }`.

Um ID inválido ou de outra carteira responde `404 not_found`.

---

## Verificação deste contrato

- Os formatos de resposta e os códigos de erro acima foram conferidos contra os Route Handlers em `src/app/api/v1/**` e os helpers em `src/server/api/**`.
- `npx vitest run tests/integration/api-v1.test.ts tests/unit/respond.test.ts` passou (32 testes).
- Os exemplos de `curl` **não foram executados contra um servidor ativo**. Não há ambiente de produção nem chave real neste ambiente. Antes de publicar, rode `GET /health` com uma chave de teste.
