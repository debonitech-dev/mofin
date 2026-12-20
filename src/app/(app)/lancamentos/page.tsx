import { ListChecks } from "lucide-react";
import Link from "next/link";

import { Button } from "@/components/ui/button";
import { PagePlaceholder } from "@/components/page-placeholder";

export default function LancamentosPage() {
  return (
    <PagePlaceholder
      icon={ListChecks}
      title="Lançamentos"
      description="Lista de despesas e receitas, com filtros por mês, conta, categoria e autor (onda 2)."
    >
      <Button size="sm" render={<Link href="/lancamentos/novo">Novo lançamento</Link>} />
    </PagePlaceholder>
  );
}
