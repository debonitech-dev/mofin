import { LogIn } from "lucide-react";

import { PagePlaceholder } from "@/components/page-placeholder";

export default function LoginPage() {
  return (
    <PagePlaceholder
      icon={LogIn}
      title="Entrar"
      description="Login com Google ou código de 6 dígitos por e-mail — sem senha (onda 2)."
    />
  );
}
