import { apiRoute, readJsonBody } from '@/server/api/bearer';
import { apiError, apiSuccess } from '@/server/api/respond';
import { MAX_BODY_BYTES, createCategorySchema, zodErrorMessage } from '@/server/api/schemas';
import { serializeCategory } from '@/server/api/serialize';
import { createCategory, listCategoriesFlat } from '@/server/dal/categories';

/** GET /api/v1/categorias?kind=expense|income (escopo categories:read). */
export const GET = apiRoute('v1.categorias.list', 'categories:read', async (request, auth) => {
  const kindParam = request.nextUrl.searchParams.get('kind');
  if (kindParam !== null && kindParam !== 'expense' && kindParam !== 'income') {
    return apiError(400, 'invalid_request', 'kind deve ser "expense" ou "income".');
  }

  const categories = await listCategoriesFlat(auth.ctx, kindParam ? { kind: kindParam } : {});
  return apiSuccess({ data: categories.map(serializeCategory), count: categories.length });
});

/** POST /api/v1/categorias (escopo categories:write). */
export const POST = apiRoute('v1.categorias.create', 'categories:write', async (request, auth) => {
  const read = await readJsonBody(request, MAX_BODY_BYTES);
  if (!read.ok) return read.response;

  const parsed = createCategorySchema.safeParse(read.body);
  if (!parsed.success) return apiError(400, 'invalid_request', zodErrorMessage(parsed.error));
  const body = parsed.data;

  try {
    const created = await createCategory(auth.ctx, {
      name: body.name,
      kind: body.kind,
      ...(body.parent_id !== undefined ? { parentId: body.parent_id } : {}),
      ...(body.color !== undefined ? { color: body.color } : {}),
      ...(body.icon !== undefined ? { icon: body.icon } : {}),
    });
    return apiSuccess({ category: serializeCategory(created) }, 201);
  } catch (error) {
    if (error instanceof Error) return apiError(422, 'invalid_category', error.message);
    throw error;
  }
});
