import { Landmark } from "lucide-react";

import { ConnectBankFlow } from "@/components/pluggy/connect-bank-flow";
import { listAccounts } from "@/server/dal/accounts";
import { requireWalletContext } from "@/server/dal/context";
import { hasPluggyCredentials } from "@/server/dal/pluggyConnections";

export const instant = false;

export default async function ConectarBancoPage() {
  const ctx = await requireWalletContext();
  const [accounts, hasCredentials] = await Promise.all([listAccounts(ctx), hasPluggyCredentials(ctx.db, ctx.userId)]);
  const manualAccounts = accounts.filter((a) => a.provider === "manual");

  return (
    <div className="mx-auto w-full max-w-xl space-y-6 p-4 pb-24">
      <div className="flex items-center gap-3">
        <span className="flex size-10 shrink-0 items-center justify-center rounded-xl bg-primary/15 text-primary">
          <Landmark className="size-5" aria-hidden="true" />
        </span>
        <div>
          <h1 className="text-lg font-semibold">Conectar banco</h1>
          <p className="text-sm text-muted-foreground">
            Importe o extrato de uma conta real via Open Finance (Pluggy).
          </p>
        </div>
      </div>

      <ConnectBankFlow hasCredentials={hasCredentials} accounts={manualAccounts.map((a) => ({ id: a.id, name: a.name }))} />
    </div>
  );
}
