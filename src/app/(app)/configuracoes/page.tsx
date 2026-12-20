import { Settings } from "lucide-react";
import Link from "next/link";

import { Button } from "@/components/ui/button";
import { PagePlaceholder } from "@/components/page-placeholder";

export default function ConfiguracoesPage() {
  return (
    <PagePlaceholder
      icon={Settings}
      title="Configurações"
      description="Membros da carteira e convites (onda 2)."
    >
      <Button
        size="sm"
        variant="outline"
        render={<Link href="/configuracoes/api">Chaves de API</Link>}
      />
    </PagePlaceholder>
  );
}
