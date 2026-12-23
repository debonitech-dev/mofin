/**
 * Mensagens amigáveis (pt-BR) para os `code` estáveis dos erros de domínio
 * do DAL (`CardInvoiceError`, `ZeroBasedError`, `PluggyError`), usadas pelas Server Actions.
 *
 * As mensagens do DAL foram escritas para a API v1 (algumas citam rotas,
 * ex. "PATCH /api/v1/..."), então a UI NUNCA repassa `error.message` cru:
 * sempre passa por esta tabela. Código desconhecido ⇒ mensagem genérica.
 */
const DOMAIN_ERROR_MESSAGES: Record<string, string> = {
  // Fatura de cartão
  not_found: 'Não encontramos esse item. Atualize a página e tente de novo.',
  account_not_found: 'Conta não encontrada.',
  not_a_credit_card: 'Esta conta não é um cartão de crédito.',
  invoice_not_due_to_close:
    'A fatura ainda não chegou ao dia de fechamento. Confirme o fechamento antecipado para fechar agora.',
  next_invoice_exists:
    'Não é possível antecipar o fechamento: a próxima fatura já tem lançamentos com data futura.',
  invoice_open: 'A fatura ainda está aberta. Feche a fatura antes de pagar.',
  invoice_paid: 'Esta fatura já foi paga e não pode ser alterada.',
  no_payable_invoice: 'Não há fatura fechada aguardando pagamento neste cartão.',
  no_reopenable_invoice: 'Não há fatura fechada (sem pagamento) para reabrir neste cartão.',
  no_closable_invoice: 'Não há fatura aberta para fechar neste cartão.',
  partial_payment_unsupported:
    'Só é possível pagar o valor integral da fatura. Pagamento parcial ainda não é suportado.',
  invalid_transition: 'A conta a pagar desta fatura não está mais pendente. Atualize a página.',
  invalid_source_account:
    'Escolha uma conta de origem válida (conta corrente, poupança, dinheiro...). Cartão de crédito e vale não podem pagar fatura.',
  card_cycle_not_configured:
    'Configure o dia de fechamento e o de vencimento do cartão antes de ativar o ciclo de fatura.',
  card_cycle_not_active: 'O ciclo de fatura deste cartão ainda não foi ativado.',
  card_cycle_active: 'O ciclo de fatura deste cartão já está ativo.',
  managed_by_invoice:
    'Isto é gerenciado pela fatura do cartão. Use as ações da fatura (fechar, reabrir, pagar).',
  card_reconciliation_pending:
    'Há cartões com fatura pendente de reconciliação. Ative o ciclo de fatura deles antes.',
  // Orçamento base zero
  zero_based_disabled: 'O orçamento base zero não está ativo nesta carteira.',
  owner_required: 'Só o dono da carteira pode fazer isso.',
  insufficient_category_balance: 'A categoria de origem não tem saldo disponível suficiente.',
  category_has_balance: 'A categoria ainda tem saldo disponível. Mova o saldo antes.',
  category_has_allocations: 'A categoria ainda tem valores atribuídos neste mês.',
  same_category: 'Escolha categorias de origem e destino diferentes.',
  category_not_root: 'Só é possível atribuir valores a categorias principais (sem categoria-pai).',
  month_out_of_range: 'Mês fora do intervalo permitido.',
  month_before_start: 'O orçamento base zero começa depois desse mês; não há dados antes do início.',
  category_not_found: 'Categoria não encontrada (ou arquivada).',
  category_not_expense: 'Só é possível atribuir valores a categorias de despesa.',
  invalid_amount: 'Valor inválido. Informe um valor maior que zero.',
  idempotency_key_conflict: 'Esta operação já foi enviada com outros dados. Feche o diálogo e tente de novo.',
  invalid_request: 'Dados inválidos. Atualize a página e tente de novo.',
  // Open Finance (Pluggy)
  account_synced:
    'Esta conta é sincronizada com o banco: os lançamentos dela vêm automaticamente. Escolha outra conta, ou edite só a categoria, a descrição e as observações de um lançamento importado.',
  pluggy_credentials_missing:
    'Cadastre sua credencial Pluggy (client_id e client_secret) antes de conectar uma conta.',
  pluggy_credentials_invalid: 'A Pluggy recusou a credencial. Confira o client_id e o client_secret.',
  pluggy_login_required: 'A conexão com o banco expirou. Refaça o login no Pluggy Connect e tente de novo.',
  pluggy_unavailable: 'Não foi possível falar com a Pluggy agora. Tente novamente em alguns minutos.',
  pluggy_connection_limit:
    'Você atingiu o limite de 5 conexões do Pluggy Passport. Desvincule uma conexão antes de criar outra.',
  pluggy_account_not_found: 'Não encontramos essa conta na Pluggy. Refaça a conexão e tente de novo.',
  pluggy_account_unsupported: 'Só contas corrente e poupança em reais podem ser sincronizadas por enquanto.',
  pluggy_account_already_linked: 'Esta conta (ou esta conta bancária) já está sincronizada.',
  pluggy_account_not_linked: 'Esta conta não está sincronizada com o banco.',
  pluggy_invalid_cutoff: 'A data de corte precisa ser entre um ano atrás e ontem.',
  pluggy_link_blocked:
    'Antes de confirmar, mova ou desative as recorrências e débitos automáticos desta conta e apague (ou mescle) os lançamentos depois da data de corte.',
  pluggy_preview_stale: 'O saldo do banco mudou desde a prévia. Gere a prévia de novo e confira os valores.',
  pluggy_sync_in_progress: 'Há uma sincronização em andamento nesta conta. Tente novamente em alguns minutos.',
  rate_limited: 'Muitas tentativas. Tente novamente mais tarde.',
};

export const GENERIC_ACTION_ERROR_MESSAGE = 'Não foi possível concluir a operação. Tente novamente.';

export function domainErrorMessage(code: string): string {
  return DOMAIN_ERROR_MESSAGES[code] ?? GENERIC_ACTION_ERROR_MESSAGE;
}
