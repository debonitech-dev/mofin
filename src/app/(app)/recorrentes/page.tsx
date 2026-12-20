import { Repeat } from "lucide-react";

import { PagePlaceholder } from "@/components/page-placeholder";

export default function RecorrentesPage() {
  return (
    <PagePlaceholder
      icon={Repeat}
      title="Recorrentes"
      description="Regras de lançamentos recorrentes, materializadas automaticamente (onda 3)."
    />
  );
}
