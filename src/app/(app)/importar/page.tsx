import { Upload } from "lucide-react";

import { PagePlaceholder } from "@/components/page-placeholder";

export default function ImportarPage() {
  return (
    <PagePlaceholder
      icon={Upload}
      title="Importar extrato"
      description="Upload de CSV/OFX, mapeamento de colunas e detecção de duplicatas (onda 3)."
    />
  );
}
