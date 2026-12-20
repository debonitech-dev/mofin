import { KeyRound } from "lucide-react";

import { PagePlaceholder } from "@/components/page-placeholder";

export default function ConfiguracoesApiPage() {
  return (
    <PagePlaceholder
      icon={KeyRound}
      title="Chaves de API"
      description="Criação (com exibição única), listagem e revogação de chaves do assistente de WhatsApp (onda 2)."
    />
  );
}
