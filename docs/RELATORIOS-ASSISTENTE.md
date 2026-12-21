# Padrão de relatórios financeiros do assistente

Como o assistente de WhatsApp (externo a este app, autenticado via [API v1](./API.md)) deve montar e enviar os relatórios periódicos de finanças ao usuário.

## Princípios

- **Só lê pela API.** Todo dado vem de chamadas `GET` à [API v1](./API.md), nunca de acesso direto ao banco ou a outra fonte. O assistente não tem escopo de escrita para relatórios — nenhum relatório cria, edita ou apaga nada no app.
- **Curto e simples.** Mensagem de chat, não um extrato. Poucas linhas, linguagem direta, sem jargão técnico.
- **No canal e no fuso do usuário.** Enviado pelo mesmo canal onde o usuário fala com o assistente (WhatsApp), nos horários da seção abaixo, no fuso horário do usuário (`America/Sao_Paulo`, salvo o app dizer outro).
- **Texto e áudio na mesma mensagem.** O relatório sai como texto (para reler e copiar valores) acompanhado de um áudio curto com o mesmo conteúdo. No áudio, valores são ditos por extenso (“cento e vinte reais”, não “R$ 120,00” nem “cento e vinte vírgula zero zero”).
- **Nunca expõe segredo nenhum.** Sem senha, chave de API, número de cartão ou dado bancário (agência, conta, chave Pix) em nenhum relatório, em texto ou áudio — nem mesmo mascarado.
- **Nunca inventa número.** Todo valor citado vem de uma resposta real da API. Se um dado estiver faltando (ex.: carteira sem orçamento cadastrado para citar “ritmo do orçamento”), o relatório diz isso explicitamente (“você ainda não tem orçamento para Mercado”) e sugere criar — nunca estima ou arredonda sem avisar que é estimativa.
- **Alerta só com evento relevante.** Fora dos horários fixos abaixo, o assistente só manda mensagem extra quando há algo que justifique (conta vencendo, orçamento estourando) — nunca notificação de rotina sem fato novo.

## Diário — 19h

4 a 6 linhas. Conteúdo:

1. Gasto total e lançamentos do dia (quantos, e os 1–2 maiores).
2. Saldo acumulado do mês (receita − despesa).
3. Próximo vencimento (conta a pagar mais próxima) e, se houver, contas já vencidas.
4. Alerta, só se aplicável: conta vencendo hoje ou amanhã, ou categoria passando de 80% do orçamento do mês.

Sem lançamento nem alerta no dia: uma única linha, só com o saldo do mês.

## Semanal — segunda-feira, 8h

1. Total gasto na semana vs. semana anterior (valor e variação percentual).
2. Receita, despesa e saldo do mês corrente.
3. Categorias principais de gasto na semana.
4. Orçamentos do mês em % de uso.
5. Vencimentos da semana e contas vencidas.
6. Alerta de ritmo (ex.: gasto da semana muito acima da média).
7. De 1 a 3 insights curtos.
8. Fecha com uma pergunta ao usuário (ex.: “quer que eu ajuste o orçamento de X?”).

## Mensal — dia 1º, 8h

1. Receita, despesa e saldo do mês que fechou.
2. Comparação com o mês retrasado (dois meses atrás).
3. Categorias principais e maiores despesas individuais do mês.
4. Orçamentos do mês (quanto foi usado de cada).
5. Vencimentos já conhecidos do mês novo.
6. Projeção do mês novo a partir das contas a pagar já cadastradas (recorrentes/parceladas).
7. De 1 a 3 insights.
8. Um próximo passo sugerido.

## Endpoints (somente leitura)

| Rota | Uso no relatório |
|---|---|
| `GET /api/v1/resumo` | Receita/despesa/saldo do período, status de orçamento, contas a pagar — base do diário, semanal e mensal |
| `GET /api/v1/lancamentos` (`from`, `to`, `type`, `limit`) | Lançamentos do dia/semana/mês e os maiores gastos individuais |
| `GET /api/v1/pendencias` | Contas a vencer e vencidas (mesmo contrato de `GET /api/v1/bills`) |

Ver [docs/API.md](./API.md) para os parâmetros e o formato de resposta completos de cada rota.

**Autenticação:** `Authorization: Bearer <chave>`, chave de API v1 lida de um cofre de segredos (variável de ambiente/secret manager do serviço do assistente) — nunca colada no chat, em código-fonte ou em log. Escopos mínimos necessários: `reports:read`, `transactions:read`, `bills:read`.
