import { apiRoute, readJsonBody } from '@/server/api/bearer';
import { apiError, apiNotFound, apiSuccess } from '@/server/api/respond';
import { MAX_BODY_BYTES, createContatoSchema, zodErrorMessage } from '@/server/api/schemas';
import { serializePhoneContact } from '@/server/api/serialize';
import { createPhoneContact, findPhoneContact, listPhoneContacts } from '@/server/dal/phoneContacts';

/**
 * GET /api/v1/contatos?phone=+5511999998888 — resolve o telefone do
 * remetente do WhatsApp para o membro da carteira (escopo `contacts:read`
 * OU `transactions:write`, para o assistente usar a mesma chave com que
 * lança). Sem mapeamento ⇒ 404 (o assistente não envia `author_user_id`).
 *
 * GET /api/v1/contatos (sem `phone`) — lista os mapeamentos da carteira
 * (escopo `contacts:read`).
 */
export const GET = apiRoute('v1.contatos.get', null, async (request, auth) => {
  const phone = request.nextUrl.searchParams.get('phone');

  if (phone === null) {
    if (!auth.scopes.includes('contacts:read')) {
      return apiError(403, 'forbidden', 'Escopo insuficiente: requer contacts:read.');
    }
    const contacts = await listPhoneContacts(auth.ctx);
    return apiSuccess({ data: contacts.map(serializePhoneContact), count: contacts.length });
  }

  if (!auth.scopes.includes('contacts:read') && !auth.scopes.includes('transactions:write')) {
    return apiError(403, 'forbidden', 'Escopo insuficiente: requer contacts:read ou transactions:write.');
  }
  const contact = await findPhoneContact(auth.ctx, phone);
  if (!contact) return apiNotFound('Nenhum membro cadastrado para este telefone.');
  return apiSuccess({ contact: serializePhoneContact(contact) });
});

/** POST /api/v1/contatos (escopo `contacts:write`; só o dono da carteira). */
export const POST = apiRoute('v1.contatos.create', 'contacts:write', async (request, auth) => {
  const read = await readJsonBody(request, MAX_BODY_BYTES);
  if (!read.ok) return read.response;
  const parsed = createContatoSchema.safeParse(read.body);
  if (!parsed.success) return apiError(400, 'invalid_request', zodErrorMessage(parsed.error));

  const result = await createPhoneContact(auth.ctx, {
    phoneNumber: parsed.data.phone_number,
    userId: parsed.data.user_id,
  });
  if (result.ok) return apiSuccess({ contact: serializePhoneContact(result.contact) }, 201);

  switch (result.error) {
    case 'forbidden':
      return apiError(403, 'forbidden', 'Apenas o dono da carteira pode cadastrar telefones.');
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
