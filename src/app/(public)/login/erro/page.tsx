import { ShieldAlert } from "lucide-react";

import { PagePlaceholder } from "@/components/page-placeholder";

export default function LoginErroPage() {
  return (
    <PagePlaceholder
      icon={ShieldAlert}
      title="Não foi possível entrar"
      description="Acesso não autorizado. Peça um convite ao administrador da carteira (onda 2)."
    />
  );
}
