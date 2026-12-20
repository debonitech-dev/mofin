import { LayoutDashboard } from "lucide-react";

import { PagePlaceholder } from "@/components/page-placeholder";

export default function DashboardPage() {
  return (
    <PagePlaceholder
      icon={LayoutDashboard}
      title="Dashboard"
      description="Saldos, gráficos por categoria e alertas de orçamento aparecem aqui (onda 3)."
    />
  );
}
