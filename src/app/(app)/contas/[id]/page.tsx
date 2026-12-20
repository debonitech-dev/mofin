import { Landmark } from "lucide-react";

import { PagePlaceholder } from "@/components/page-placeholder";

// Rota dinâmica sem `generateStaticParams` (contas reais só existem por
// carteira, via T2.1/T2.2): renderiza no request em vez de pré-renderizar.
export const instant = false;

export default async function ContaPage({
  params,
}: {
  params: Promise<{ id: string }>;
}) {
  const { id } = await params;
  return (
    <PagePlaceholder
      icon={Landmark}
      title={`Conta ${id}`}
      description="Extrato e detalhes de uma conta ou cartão específico (onda 2)."
    />
  );
}
