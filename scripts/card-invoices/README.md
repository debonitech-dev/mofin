# Ciclo de fatura de cartão — runbook

Spec: `.omc/specs/spec-fatura-cartao.md`. Migração: `src/server/db/drizzle/0017_card_invoices.sql`.

## Deploy

1. Aplicar a migração 0017 e publicar o código **no mesmo passo** (sem janela
   longa entre os dois). A migração só cria schema e concede
   `invoices:read`/`invoices:write` às chaves que já tinham
   `bills:read`/`bills:write` — **não ativa o ciclo em nenhum cartão**.
2. Depois do deploy, rodar `relink.sql` (idempotente) para ligar lançamentos
   criados na janela. Logo após o deploy nenhum cartão está ativo, então é um
   no-op — mas rodar não custa nada e o passo fica no hábito.
3. Ativar cartão por cartão (opt-in), via API:
   - `PATCH /api/v1/contas/{id}` com `closing_day` e `due_day` corretos;
   - `POST /api/v1/faturas/ativar` `{ "account": "Nubank" }` ⇒ prévia
     (fatura inicial, lançamentos que entram, ajuste de saldo);
   - `POST /api/v1/faturas/ativar` `{ "account": "Nubank", "confirm": true }`.
   - Desative regras recorrentes que simulavam a fatura (o endpoint avisa em
     `warnings[].code = "recurring_rule_overlap"`).

## Rollback (voltar para a branch antiga)

1. **Antes** de reverter o código, rodar `rollback.sql` (remove contas a pagar
   de fatura pendentes e desliga o ciclo em todos os cartões). Sem isso o
   código antigo pagaria a fatura como despesa (contagem dupla).
2. Reverter o deploy. Tabela/colunas novas podem ficar.
