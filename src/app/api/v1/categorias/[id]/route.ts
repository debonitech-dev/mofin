import { apiRoute, readJsonBody } from '@/server/api/bearer';
import { apiError, apiNotFound, apiSuccess } from '@/server/api/respond';
import { MAX_BODY_BYTES, idParamSchema, patchCategorySchema, zodErrorMessage } from '@/server/api/schemas';
import { serializeCategory } from '@/server/api/serialize';
import { archiveCategory, getCategory, updateCategory } from '@/server/dal/categories';
import { ZeroBasedError } from '@/server/dal/zeroBasedCore';

/** PATCH /api/v1/categorias/{id} (escopo categories:write). */
export const PATCH = apiRoute<{ id: string }>('v1.categorias.update', 'categories:write', async (request, auth, params) => {
  const idParsed = idParamSchema.safeParse(params);
  if (!idParsed.success) return apiNotFound();

  const read = await readJsonBody(request, MAX_BODY_BYTES);
  if (!read.ok) return read.response;
  const parsed = patchCategorySchema.safeParse(read.body);
  if (!parsed.success) return apiError(400, 'invalid_request', zodErrorMessage(parsed.error));
  const body = parsed.data;

  try {
    const updated = await updateCategory(auth.ctx, idParsed.data.id, {
      ...(body.name !== undefined ? { name: body.name } : {}),
      ...(body.parent_id !== undefined ? { parentId: body.parent_id } : {}),
      ...(body.color !== undefined ? { color: body.color } : {}),
      ...(body.icon !== undefined ? { icon: body.icon } : {}),
    });
    return apiSuccess({ category: serializeCategory(updated) });
  } catch (error) {
    if (error instanceof Error && error.message === 'Categoria não encontrada.') return apiNotFound();
    // Regra do orçamento base zero (409 category_has_allocations): code próprio via apiRoute.
    if (error instanceof ZeroBasedError) throw error;
    if (error instanceof Error) return apiError(422, 'invalid_category', error.message);
    throw error;
  }
});

/** DELETE /api/v1/categorias/{id} (escopo categories:write) — arquivamento soft; categorias do sistema não podem ser arquivadas. */
export const DELETE = apiRoute<{ id: string }>('v1.categorias.archive', 'categories:write', async (_request, auth, params) => {
  const idParsed = idParamSchema.safeParse(params);
  if (!idParsed.success) return apiNotFound();

  const current = await getCategory(auth.ctx, idParsed.data.id);
  if (!current) return apiNotFound();

  try {
    await archiveCategory(auth.ctx, idParsed.data.id);
  } catch (error) {
    // Orçamento base zero: 409 category_has_balance/category_has_allocations (code próprio via apiRoute).
    if (error instanceof ZeroBasedError) throw error;
    if (error instanceof Error) return apiError(409, 'not_archivable', error.message);
    throw error;
  }

  return apiSuccess({ archived: true });
});
