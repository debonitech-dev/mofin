import 'server-only';
import type { NextResponse } from 'next/server';
import { resolveCategoryByName } from '@/server/dal/apiV1';
import type { WalletContext } from '@/server/dal/context';
import { apiError, apiSuccess, type ApiErrorBody } from './respond';
import { idempotencyKeySchema, zodErrorMessage } from './schemas';

/**
 * Utilidades das rotas `/api/v1/orcamentos/base-zero*`: resolução de
 * categoria por nome/id e da Idempotency-Key (header canônico, corpo como
 * alternativa — mesma regra de `POST /lancamentos`).
 */

type Failure = { ok: false; response: NextResponse<ApiErrorBody> };

/**
 * `category_id` passa direto (o DAL valida raiz/despesa/arquivada). Nome ⇒
 * casa com categoria de DESPESA ativa por `name_normalized`; sem match ⇒ 422
 * `category_not_found` + sugestões (ou `category_not_expense` se o nome é de
 * uma categoria de receita).
 */
export async function resolveBudgetCategory(
  ctx: WalletContext,
  ref: { name?: string; id?: string },
  field: string,
): Promise<{ ok: true; id: string } | Failure> {
  if (ref.id) return { ok: true, id: ref.id };
  const name = ref.name ?? '';
  const resolved = await resolveCategoryByName(ctx, name, 'expense');
  if (resolved.status === 'matched') return { ok: true, id: resolved.category.id };
  const income = await resolveCategoryByName(ctx, name, 'income');
  if (income.status === 'matched') {
    return {
      ok: false,
      response: apiError(
        422,
        'category_not_expense',
        `"${income.category.name}" é uma categoria de receita; só se aloca em categorias de despesa.`,
      ),
    };
  }
  return {
    ok: false,
    response: apiSuccess(
      {
        error: { code: 'category_not_found', message: `${field}: categoria de despesa "${name}" não encontrada.` },
        category_suggestions: resolved.suggestions,
      },
      422,
    ) as unknown as NextResponse<ApiErrorBody>,
  };
}

/** Idempotency-Key do header (canônico) ou do corpo. `required` ⇒ 400 se ausente. */
export function resolveIdempotencyKey(
  request: Request,
  bodyKey: string | undefined,
  required: boolean,
): { ok: true; key: string | undefined } | Failure {
  const headerRaw = request.headers.get('idempotency-key');
  let headerKey: string | undefined;
  if (headerRaw !== null) {
    const parsed = idempotencyKeySchema.safeParse(headerRaw);
    if (!parsed.success) {
      return { ok: false, response: apiError(400, 'invalid_idempotency_key', zodErrorMessage(parsed.error)) };
    }
    headerKey = parsed.data;
  }
  if (headerKey && bodyKey && headerKey !== bodyKey) {
    return {
      ok: false,
      response: apiError(400, 'idempotency_key_conflict', 'Idempotency-Key do header difere de idempotency_key do corpo.'),
    };
  }
  const key = headerKey ?? bodyKey;
  if (required && !key) {
    return {
      ok: false,
      response: apiError(400, 'idempotency_key_required', 'Envie o header Idempotency-Key (ou idempotency_key no corpo).'),
    };
  }
  return { ok: true, key };
}
