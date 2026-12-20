import { ShieldCheck } from "lucide-react";

import { PagePlaceholder } from "@/components/page-placeholder";

export default function VerificarPage() {
  return (
    <PagePlaceholder
      icon={ShieldCheck}
      title="Verificar código"
      description="Digite o código de 6 dígitos enviado por e-mail (onda 2)."
    />
  );
}
