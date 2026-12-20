import { Landmark } from "lucide-react";

import { PagePlaceholder } from "@/components/page-placeholder";

export default function OnboardingPage() {
  return (
    <div className="flex min-h-full items-center justify-center px-4">
      <div className="w-full max-w-sm">
        <PagePlaceholder
          icon={Landmark}
          title="Configurar carteira"
          description="Criação da primeira carteira (dono) ou espera por um convite (onda 2)."
        />
      </div>
    </div>
  );
}
