import { Wallet } from "lucide-react";

import { PagePlaceholder } from "@/components/page-placeholder";

export default function OrcamentosPage() {
  return (
    <PagePlaceholder
      icon={Wallet}
      title="Orçamentos"
      description="Limites por categoria e mês, com alerta visual de estouro (onda 3)."
    />
  );
}
