import { notFound } from 'next/navigation';
import { z } from 'zod';

import { ImportReview } from '@/components/forms/import-review';
import { listCategoriesFlat } from '@/server/dal/categories';
import { requireWalletContext } from '@/server/dal/context';
import { getImportPreview, ImportError } from '@/server/dal/imports';

// Rota dinâmica sem `generateStaticParams` (lotes de importação só
// existem por carteira, via T2.4): renderiza no request em vez de
// pré-renderizar.
export const instant = false;

export default async function ImportarBatchPage({
  params,
}: {
  params: Promise<{ batchId: string }>;
}) {
  const { batchId } = await params;
  const parsedId = z.uuid().safeParse(batchId);
  if (!parsedId.success) notFound();

  const ctx = await requireWalletContext();

  const preview = await getImportPreview(ctx, parsedId.data).catch((error: unknown) => {
    if (error instanceof ImportError && error.code === 'batch_not_found') notFound();
    throw error;
  });

  const [expenseCategories, incomeCategories] = await Promise.all([
    listCategoriesFlat(ctx, { kind: 'expense' }),
    listCategoriesFlat(ctx, { kind: 'income' }),
  ]);
  const categories = [
    ...expenseCategories.map((c) => ({ id: c.id, name: c.name, kind: 'expense' as const })),
    ...incomeCategories.map((c) => ({ id: c.id, name: c.name, kind: 'income' as const })),
  ];

  return (
    <div className="mx-auto max-w-md space-y-4">
      <ImportReview preview={preview} categories={categories} />
    </div>
  );
}
