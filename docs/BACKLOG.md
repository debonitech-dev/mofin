# Backlog de funcionalidades futuras

Ideias registradas para implementar depois, ainda sem desenho técnico.

## Investimentos, metas e objetivos

- Metas financeiras (ex.: viagem, reserva de emergência, quitar dívida): valor alvo,
  prazo, progresso acumulado.
- Permitir vincular contas/lançamentos a uma meta para acompanhar o progresso.
- Pode precisar de um novo tipo de conta "investimento" com rentabilidade/aportes,
  separado de "meta" (que é mais sobre acumular/atingir um valor).
- Expor no app (tela própria) **e também na API v1** (`metas:read`/`metas:write`,
  seguindo o mesmo padrão dos demais recursos — DAL primeiro, rota depois,
  escopo dedicado, serializer, testes de integração) para o assistente de
  WhatsApp. Não é opcional/"futuro": faz parte do escopo desta feature.
