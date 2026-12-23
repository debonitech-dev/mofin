import { apiRoute } from '@/server/api/bearer';
import { apiNotFound, apiSuccess } from '@/server/api/respond';
import { idParamSchema, todayIso } from '@/server/api/schemas';
import { serializeCardInvoice, serializeCardInvoiceTransaction } from '@/server/api/serialize';
import { getCardInvoiceView, listCardInvoiceTransactions } from '@/server/dal/cardInvoices';

/** GET /api/v1/faturas/{id} (escopo invoices:read) — detalhe da fatura com os lançamentos. */
export const GET = apiRoute<{ id: string }>(
  'v1.faturas.get',
  'invoices:read',
  async (_request, auth, params) => {
    const idParsed = idParamSchema.safeParse(params);
    if (!idParsed.success) return apiNotFound();

    const invoice = await getCardInvoiceView(auth.ctx, idParsed.data.id);
    if (!invoice) return apiNotFound('Fatura não encontrada.');
    const today = todayIso();
    const items = await listCardInvoiceTransactions(auth.ctx, invoice.id);
    return apiSuccess({
      invoice: serializeCardInvoice(invoice, today),
      transactions: items.map(serializeCardInvoiceTransaction),
    });
  },
);
