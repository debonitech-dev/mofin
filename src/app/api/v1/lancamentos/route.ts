import { apiRoute, readJsonBody } from '@/server/api/bearer';
import { apiError, apiSuccess } from '@/server/api/respond';
import {
  MAX_BODY_BYTES,
  createLancamentoSchema,
  decodeLancamentosCursor,
  encodeLancamentosCursor,
  idempotencyKeySchema,
  isOccurredOnInRange,
  listLancamentosQuerySchema,
  monthEndIso,
  monthStartIso,
  resolveAmountCents,
  searchParamsToObject,
  todayIso,
  zodErrorMessage,
} from '@/server/api/schemas';
import {
  serializeBudget,
  serializeCardInvoice,
  serializeEnvelope,
  serializePossibleDuplicate,
  serializeTransaction,
} from '@/server/api/serialize';
import {
  type CategoryRef,
  createApiTransaction,
  findAccount,
  findCategoryById,
  findCategoryIdsByName,
  getBudgetSnapshots,
  isWalletMember,
  listAccountNames,
  listApiTransactions,
  resolveCategoryByName,
} from '@/server/dal/apiV1';
import { getCardInvoiceView } from '@/server/dal/cardInvoices';
import { getEnvelopeForTransaction } from '@/server/dal/zeroBased';

/**
 * POST /api/v1/lancamentos — cria despesa/receita (escopo transactions:write).
 *
 * Idempotência (decisão): o header `Idempotency-Key` é o canal canônico; o
 * campo `idempotency_key` no corpo é aceito como alternativa para clientes
 * que não controlam headers. Um dos dois é OBRIGATÓRIO; se ambos vierem e
 * divergirem ⇒ 400. A chave vira `transactions.external_id` (UNIQUE parcial
 * por carteira/origem com `deleted_at IS NULL`): repetição ⇒ 200 com o
 * mesmo lançamento (`idempotent_replay: true`), sem duplicar.
 */
export const POST = apiRoute('v1.lancamentos.create', 'transactions:write', async (request, auth) => {
  const { ctx } = auth;
  const read = await readJsonBody(request, MAX_BODY_BYTES);
  if (!read.ok) return read.response;

  const parsed = createLancamentoSchema.safeParse(read.body);
  if (!parsed.success) return apiError(400, 'invalid_request', zodErrorMessage(parsed.error));
  const body = parsed.data;

  // --- Idempotency-Key (header canônico, corpo como alternativa) ---
  const headerRaw = request.headers.get('idempotency-key');
  let headerKey: string | undefined;
  if (headerRaw !== null) {
    const h = idempotencyKeySchema.safeParse(headerRaw);
    if (!h.success) return apiError(400, 'invalid_idempotency_key', zodErrorMessage(h.error));
    headerKey = h.data;
  }
  if (headerKey && body.idempotency_key && headerKey !== body.idempotency_key) {
    return apiError(400, 'idempotency_key_conflict', 'Idempotency-Key do header difere de idempotency_key do corpo.');
  }
  const externalId = headerKey ?? body.idempotency_key;
  if (!externalId) {
    return apiError(400, 'idempotency_key_required', 'Envie o header Idempotency-Key (ou idempotency_key no corpo).');
  }

  // --- Valor e data ---
  const amountCents = resolveAmountCents(body);
  if (amountCents === null) {
    return apiError(400, 'invalid_amount', 'Valor inválido: deve ser positivo e no máximo 10000000.00.');
  }
  const today = todayIso();
  const occurredOn = body.occurred_on ?? today;
  if (!isOccurredOnInRange(occurredOn, today)) {
    return apiError(400, 'invalid_date', 'occurred_on deve estar entre hoje−3 anos e hoje+1 ano.');
  }

  // --- Categoria ---
  let category: CategoryRef | null = null;
  let suggestions: CategoryRef[] = [];
  if (body.category_id) {
    category = await findCategoryById(ctx, body.category_id, body.type);
    if (!category) return apiError(422, 'category_not_found', 'category_id não encontrada para este tipo.');
  } else if (body.category) {
    const resolved = await resolveCategoryByName(ctx, body.category, body.type);
    if (resolved.status === 'matched') category = resolved.category;
    else suggestions = resolved.suggestions;
  }

  // --- Conta (opcional ⇒ conta padrão, account_inferred=true) ---
  let accountId: string | undefined;
  if (body.account_id || body.account) {
    const account = await findAccount(ctx, body.account_id ? { id: body.account_id } : { name: body.account ?? '' });
    if (!account) {
      return apiSuccess(
        {
          error: { code: 'account_not_found', message: 'Conta não encontrada.' },
          available_accounts: await listAccountNames(ctx),
        },
        422,
      );
    }
    accountId = account.id;
  }

  // --- Autor (default = dono da chave) ---
  if (body.author_user_id && !(await isWalletMember(ctx, body.author_user_id))) {
    return apiError(422, 'author_not_found', 'author_user_id não pertence à carteira.');
  }

  const { created, transaction, possibleDuplicateOf } = await createApiTransaction(ctx, {
    type: body.type,
    amountCents,
    occurredOn,
    description: body.description,
    notes: body.notes ?? null,
    categoryId: category?.id ?? null,
    externalId,
    ...(accountId ? { accountId } : {}),
    ...(body.author_user_id ? { authorUserId: body.author_user_id } : {}),
  });

  let budget = null;
  if (transaction.type === 'expense' && transaction.category) {
    const [snapshot] = await getBudgetSnapshots(
      ctx,
      monthStartIso(transaction.occurredOn),
      monthEndIso(transaction.occurredOn),
      transaction.category.id,
    );
    budget = snapshot ? serializeBudget(snapshot) : null;
  }

  // Orçamento base zero: disponível do envelope da categoria depois do
  // lançamento (`null` no modo clássico). O `budget` clássico continua
  // vindo junto (compatibilidade).
  const envelope = await getEnvelopeForTransaction(ctx, {
    categoryId: transaction.category?.id ?? null,
    accountId: transaction.account.id,
    occurredOn: transaction.occurredOn,
    today,
  });

  // Compra em cartão com ciclo de fatura: em qual fatura caiu (um lançamento
  // com data num período já fechado cai na fatura ABERTA seguinte).
  const cardInvoice = transaction.cardInvoiceId ? await getCardInvoiceView(ctx, transaction.cardInvoiceId) : null;

  return apiSuccess(
    {
      transaction: serializeTransaction(transaction),
      card_invoice: cardInvoice ? serializeCardInvoice(cardInvoice, today) : null,
      idempotent_replay: !created,
      category_status: transaction.category ? 'matched' : 'needs_review',
      category_suggestions: transaction.category ? [] : suggestions,
      budget,
      envelope: envelope ? serializeEnvelope(envelope) : null,
      // Verificação inversa de duplicidade (§5.4): não bloqueia, só avisa.
      possible_duplicate_of: serializePossibleDuplicate(possibleDuplicateOf),
    },
    created ? 201 : 200,
  );
});

/**
 * GET /api/v1/lancamentos?from&to&limit&type&category|category_id&account_id&source&needs_review&cursor
 * (escopo transactions:read). Mais recentes primeiro (`occurred_on`,
 * `created_at`, `id` decrescentes); limit 1–100 (padrão 20). `next_cursor`
 * (opaco) continua a lista sem pular nem repetir itens; `null` na última página.
 * `needs_review=true` ⇒ importados do banco (Open Finance) ainda sem categoria.
 */
export const GET = apiRoute('v1.lancamentos.list', 'transactions:read', async (request, auth) => {
  const parsed = listLancamentosQuerySchema.safeParse(searchParamsToObject(request.nextUrl.searchParams));
  if (!parsed.success) return apiError(400, 'invalid_request', zodErrorMessage(parsed.error));
  const q = parsed.data;
  if (q.category && q.category_id) {
    return apiError(400, 'invalid_request', 'Informe category OU category_id, não ambos.');
  }
  const cursor = q.cursor ? decodeLancamentosCursor(q.cursor) : undefined;
  if (cursor === null) return apiError(400, 'invalid_cursor', 'cursor inválido: use o next_cursor da página anterior.');

  // Por nome: casa por name_normalized (pode existir em despesa e receita).
  const categoryIds = q.category_id ? [q.category_id] : q.category ? await findCategoryIdsByName(auth.ctx, q.category) : undefined;
  if (categoryIds && categoryIds.length === 0) return apiSuccess({ data: [], count: 0, next_cursor: null });

  const { rows, nextCursor } = await listApiTransactions(auth.ctx, {
    from: q.from,
    to: q.to,
    limit: q.limit,
    type: q.type,
    categoryIds,
    accountId: q.account_id,
    source: q.source,
    needsReview: q.needs_review,
    cursor,
  });
  return apiSuccess({
    data: rows.map(serializeTransaction),
    count: rows.length,
    next_cursor: nextCursor ? encodeLancamentosCursor(nextCursor) : null,
  });
});
