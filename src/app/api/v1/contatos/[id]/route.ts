import { apiRoute, readJsonBody } from '@/server/api/bearer';
import { apiError, apiNotFound, apiSuccess } from '@/server/api/respond';
import { MAX_BODY_BYTES, idParamSchema, patchContatoSchema, zodErrorMessage } from '@/server/api/schemas';
import { serializePhoneContact } from '@/server/api/serialize';
import { deletePhoneContact, updatePhoneContact } from '@/server/dal/phoneContacts';

/** PATCH /api/v1/contatos/{id} (escopo `contacts:write`; só o dono da carteira). */
export const PATCH = apiRoute<{ id: string }>('v1.contatos.update', 'contacts:write', async (request, auth, params) => {
  const idParsed = idParamSchema.safeParse(params);
  if (!idParsed.success) return apiNotFound();

  const read = await readJsonBody(request, MAX_BODY_BYTES);
  if (!read.ok) return read.response;
  const parsed = patchContatoSchema.safeParse(read.body);
  if (!parsed.success) return apiError(400, 'invalid_request', zodErrorMessage(parsed.error));

  const result = await updatePhoneContact(auth.ctx, idParsed.data.id, {
    ...(parsed.data.phone_number !== undefined ? { phoneNumber: parsed.data.phone_number } : {}),
    ...(parsed.data.user_id !== undefined ? { userId: parsed.data.user_id } : {}),
  });
  if (result.ok) return apiSuccess({ contact: serializePhoneContact(result.contact) });

  switch (result.error) {
    case 'forbidden':
      return apiError(403, 'forbidden', 'Apenas o dono da carteira pode editar telefones.');
    case 'invalid_phone':
      return apiError(422, 'invalid_phone', 'Telefone inválido (use E.164, ex. +5511999998888).');
    case 'user_not_member':
      return apiError(422, 'user_not_found', 'user_id não pertence à carteira.');
    case 'duplicate':
      return apiError(409, 'phone_already_registered', 'Este telefone já está cadastrado nesta carteira.');
    case 'not_found':
      return apiNotFound();
  }
});

/** DELETE /api/v1/contatos/{id} (escopo `contacts:write`; só o dono da carteira). */
export const DELETE = apiRoute<{ id: string }>('v1.contatos.delete', 'contacts:write', async (_request, auth, params) => {
  const idParsed = idParamSchema.safeParse(params);
  if (!idParsed.success) return apiNotFound();

  const result = await deletePhoneContact(auth.ctx, idParsed.data.id);
  if (result === 'forbidden') return apiError(403, 'forbidden', 'Apenas o dono da carteira pode remover telefones.');
  if (result === 'not_found') return apiNotFound();
  return apiSuccess({ deleted: true });
});
