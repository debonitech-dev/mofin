import { Plus } from "lucide-react";

import { PagePlaceholder } from "@/components/page-placeholder";

export default function NovoLancamentoPage() {
  return (
    <PagePlaceholder
      icon={Plus}
      title="Novo lançamento"
      description="Formulário de despesa/receita, com conta, categoria e data (onda 2)."
    />
  );
}
