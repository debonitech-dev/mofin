'use server';

import { revalidatePath } from 'next/cache';
import { z } from 'zod';
import { requireWalletContext } from '@/server/dal/context';
import { createPhoneContact, deletePhoneContact, type PhoneContactError } from '@/server/dal/phoneContacts';

/**
 * Server Actions dos telefones do WhatsApp (/configuracoes/whatsapp).
 * `walletId` do form só é aceito se for a própria carteira (owner) ou uma
 * carteira vinculada criada pelo usuário — a checagem é do DAL
 * (`canManagePhoneContacts`), nunca confiamos no form.
 */

export type PhoneContactFormState = { error?: string; notice?: string } | undefined;

const PATH = '/configuracoes/whatsapp';

const ERROR_MESSAGES: Record<PhoneContactError, string> = {
  forbidden: 'Apenas o dono da carteira pode cadastrar telefones.',
  invalid_phone: 'Telefone inválido. Use DDI + DDD + número, ex. +55 11 99999-8888.',
  user_not_member: 'Essa pessoa não é membro da carteira.',
  duplicate: 'Esse telefone já está cadastrado nesta carteira.',
  not_found: 'Telefone não encontrado.',
};

const createSchema = z.object({
  walletId: z.uuid(),
  userId: z.uuid('Escolha um membro.'),
  phoneNumber: z.string().trim().min(1, 'Informe o telefone.').max(64, 'Telefone inválido.'),
});

export async function createPhoneContactAction(
  _prev: PhoneContactFormState,
  formData: FormData,
): Promise<PhoneContactFormState> {
  const ctx = await requireWalletContext();
  const parsed = createSchema.safeParse({
    walletId: formData.get('walletId'),
    userId: formData.get('userId'),
    phoneNumber: formData.get('phoneNumber'),
  });
  if (!parsed.success) return { error: parsed.error.issues[0]?.message ?? 'Dados inválidos.' };

  const result = await createPhoneContact(
    ctx,
    { phoneNumber: parsed.data.phoneNumber, userId: parsed.data.userId },
    parsed.data.walletId,
  );
  if (!result.ok) return { error: ERROR_MESSAGES[result.error] };

  revalidatePath(PATH);
  return { notice: `Telefone ${result.contact.phoneNumber} cadastrado.` };
}

const deleteSchema = z.object({ walletId: z.uuid(), contactId: z.uuid() });

export async function deletePhoneContactAction(formData: FormData): Promise<void> {
  const ctx = await requireWalletContext();
  const parsed = deleteSchema.safeParse({ walletId: formData.get('walletId'), contactId: formData.get('contactId') });
  if (!parsed.success) return;
  await deletePhoneContact(ctx, parsed.data.contactId, parsed.data.walletId);
  revalidatePath(PATH);
}
