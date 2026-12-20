import { ListChecks } from "lucide-react";

import { PagePlaceholder } from "@/components/page-placeholder";

// Rota dinâmica sem `generateStaticParams` (lançamentos reais só existem
// por carteira, via T2.2): renderiza no request em vez de pré-renderizar.
export const instant = false;

export default async function LancamentoPage({
  params,
}: {
  params: Promise<{ id: string }>;
}) {
  const { id } = await params;
  return (
    <PagePlaceholder
      icon={ListChecks}
      title={`Lançamento ${id}`}
      description="Detalhe e edição de um lançamento específico (onda 2)."
    />
  );
}
