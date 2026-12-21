import Link from "next/link";

import { Button } from "@/components/ui/button";

// Ver nota em `(public)/login/page.tsx`: precisa ser dinâmica para o nonce
// do CSP (gerado por requisição em proxy.ts) bater com o HTML servido.
export const instant = false;

export default function NotFound() {
  return (
    <div className="flex min-h-[60vh] flex-col items-center justify-center gap-4 px-4 text-center">
      <h1 className="text-xl font-semibold">Página não encontrada</h1>
      <p className="text-sm text-muted-foreground">O endereço acessado não existe.</p>
      <Button render={<Link href="/">Voltar ao início</Link>} />
    </div>
  );
}
