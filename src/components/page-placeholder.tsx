import type { LucideIcon } from "lucide-react";
import type { ReactNode } from "react";

/**
 * Estado "em construção" para rotas que ainda não têm a feature real
 * (chega nas próximas ondas do plano). Mantém a navegação completa e
 * verificável desde já, sem mock de dados nem lógica de negócio.
 */
export function PagePlaceholder({
  icon: Icon,
  title,
  description,
  children,
}: {
  icon: LucideIcon;
  title: string;
  description: string;
  children?: ReactNode;
}) {
  return (
    <div className="flex flex-col items-center gap-4 rounded-2xl border border-dashed border-border px-6 py-16 text-center">
      <span className="flex size-12 items-center justify-center rounded-full bg-accent text-accent-foreground">
        <Icon className="size-5" aria-hidden="true" />
      </span>
      <div className="space-y-1">
        <h1 className="text-lg font-semibold">{title}</h1>
        <p className="mx-auto max-w-sm text-sm text-muted-foreground">{description}</p>
      </div>
      <p className="text-xs font-medium text-muted-foreground/80">Em construção</p>
      {children}
    </div>
  );
}
