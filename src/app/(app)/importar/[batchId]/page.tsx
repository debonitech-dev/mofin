import { Upload } from "lucide-react";

import { PagePlaceholder } from "@/components/page-placeholder";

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
  return (
    <PagePlaceholder
      icon={Upload}
      title={`Revisão da importação ${batchId}`}
      description="Revisão de duplicatas, confirmação e desfazer da importação (onda 3)."
    />
  );
}
