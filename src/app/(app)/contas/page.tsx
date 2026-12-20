import { Landmark } from "lucide-react";

import { PagePlaceholder } from "@/components/page-placeholder";

export default function ContasPage() {
  return (
    <PagePlaceholder
      icon={Landmark}
      title="Contas e cartões"
      description="Contas correntes e cartões com saldo calculado a partir dos lançamentos (onda 2)."
    />
  );
}
