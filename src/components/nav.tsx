"use client";

import {
  LayoutDashboard,
  ListChecks,
  MoreHorizontal,
  Plus,
  Wallet,
  Landmark,
  Tag,
  Settings,
  Receipt,
  Target,
  TrendingDown,
} from "lucide-react";
import Link from "next/link";
import { usePathname, useSearchParams } from "next/navigation";
import * as React from "react";

import {
  Dialog,
  DialogCloseIcon,
  DialogHeader,
  DialogPopup,
  DialogTitle,
  DialogTrigger,
} from "@/components/ui/dialog";
import { Separator } from "@/components/ui/separator";
import { cn } from "@/lib/utils";

const primaryItems = [
  { href: "/dashboard", label: "Início", icon: LayoutDashboard },
  { href: "/lancamentos", label: "Lançamentos", icon: ListChecks },
] as const;

const secondaryItems = [
  { href: "/contas-a-pagar", label: "Contas a pagar", shortLabel: "A pagar", icon: Receipt },
] as const;

const moreItems = [
  { href: "/contas", label: "Contas e cartões", icon: Landmark },
  { href: "/categorias", label: "Categorias", icon: Tag },
  { href: "/orcamentos", label: "Orçamentos", icon: Wallet },
  { href: "/metas", label: "Metas", icon: Target },
  { href: "/dividas", label: "Dívidas", icon: TrendingDown },
  { href: "/configuracoes", label: "Configurações", icon: Settings },
] as const;

function isActive(pathname: string, href: string) {
  return href === "/" ? pathname === href : pathname.startsWith(href);
}

/** Rotas cujo filtro de mês (`?mes=`) deve seguir o usuário ao navegar pela nav. */
const MONTH_AWARE_ROUTES = ["/dashboard", "/lancamentos", "/contas-a-pagar"];

function withMonth(href: string, mes: string | null) {
  if (!mes || !MONTH_AWARE_ROUTES.includes(href)) return href;
  return `${href}?mes=${mes}`;
}

type NavItem = {
  href: string;
  label: string;
  shortLabel?: string;
  icon: React.ComponentType<{ className?: string }>;
};

/** Folha "Mais opções" — conteúdo compartilhado entre a bottom nav (mobile) e o header (desktop). */
function MoreMenuContent({ items, onNavigate }: { items: readonly NavItem[]; onNavigate?: () => void }) {
  const pathname = usePathname();
  return (
    <ul className="flex flex-col">
      {items.map((item) => {
        const Icon = item.icon;
        return (
          <li key={item.href}>
            <Link
              href={item.href}
              onClick={onNavigate}
              className={cn(
                "flex items-center gap-3 rounded-lg px-2 py-3 text-sm font-medium transition-colors hover:bg-muted",
                isActive(pathname, item.href) && "text-primary"
              )}
            >
              <Icon className="size-4.5" aria-hidden="true" />
              {item.label}
            </Link>
          </li>
        );
      })}
    </ul>
  );
}

function NavLink({
  href,
  label,
  shortLabel,
  icon: Icon,
  active,
  badge,
}: {
  href: string;
  label: string;
  shortLabel?: string;
  icon: React.ComponentType<{ className?: string }>;
  active: boolean;
  badge?: React.ReactNode;
}) {
  return (
    <Link
      href={href}
      aria-label={label}
      aria-current={active ? "page" : undefined}
      className={cn(
        "relative flex flex-1 flex-col items-center justify-center gap-0.5 rounded-lg px-0.5 py-1.5 text-[0.6875rem] font-medium transition-colors duration-200",
        active ? "text-primary" : "text-muted-foreground hover:text-foreground"
      )}
    >
      <Icon className={cn("size-5 transition-transform duration-200", active && "scale-110")} aria-hidden="true" />
      <span className="max-w-full truncate">{shortLabel ?? label}</span>
      {badge ? <span className="pointer-events-none absolute right-2 top-0.5">{badge}</span> : null}
    </Link>
  );
}

/**
 * Navegação inferior mobile-first: Dashboard, Lançamentos, "+" (novo
 * lançamento, em destaque), Orçamentos e "Mais" (abre folha com o resto
 * das rotas). Em telas md+ vira uma barra de abas no topo (ver
 * `app-header.tsx`), e esta barra fica oculta.
 */
export function BottomNav({
  budgetBadge,
  invoiceBadge,
}: { budgetBadge?: React.ReactNode; invoiceBadge?: React.ReactNode } = {}) {
  const pathname = usePathname();
  const mes = useSearchParams().get("mes");
  const [moreOpen, setMoreOpen] = React.useState(false);

  return (
    <nav
      aria-label="Navegação principal"
      className="safe-bottom fixed inset-x-0 bottom-0 z-40 border-t border-border bg-card/95 backdrop-blur supports-[backdrop-filter]:bg-card/80 md:hidden"
    >
      <div className="mx-auto flex max-w-md items-stretch px-1">
        {primaryItems.map((item) => (
          <NavLink key={item.href} {...item} href={withMonth(item.href, mes)} active={isActive(pathname, item.href)} />
        ))}

        <div className="flex flex-1 items-center justify-center">
          <Link
            href="/lancamentos/novo"
            aria-label="Novo lançamento"
            className="-mt-5 flex size-12 items-center justify-center rounded-full bg-primary text-primary-foreground shadow-lg shadow-primary/30 transition-transform duration-200 hover:scale-105 active:scale-95"
          >
            <Plus className="size-6" aria-hidden="true" />
          </Link>
        </div>

        {secondaryItems.map((item) => (
          <NavLink
            key={item.href}
            {...item}
            href={withMonth(item.href, mes)}
            active={isActive(pathname, item.href)}
            badge={item.href === "/contas-a-pagar" ? invoiceBadge : undefined}
          />
        ))}

        <Dialog open={moreOpen} onOpenChange={setMoreOpen}>
          <DialogTrigger
            aria-label="Mais"
            className={cn(
              "relative flex flex-1 flex-col items-center justify-center gap-0.5 rounded-lg py-1.5 text-[0.6875rem] font-medium transition-colors",
              moreOpen || moreItems.some((item) => isActive(pathname, item.href))
                ? "text-primary"
                : "text-muted-foreground hover:text-foreground"
            )}
          >
            <MoreHorizontal className="size-5" aria-hidden="true" />
            <span>Mais</span>
            {budgetBadge ? (
              <span className="pointer-events-none absolute right-2 top-0.5">{budgetBadge}</span>
            ) : null}
          </DialogTrigger>
          <DialogPopup aria-label="Mais opções">
            <DialogHeader>
              <DialogTitle>Mais</DialogTitle>
              <DialogCloseIcon />
            </DialogHeader>
            <Separator className="mb-2" />
            <MoreMenuContent items={moreItems} onNavigate={() => setMoreOpen(false)} />
          </DialogPopup>
        </Dialog>
      </div>
    </nav>
  );
}

/**
 * Mesmas rotas da bottom nav, como abas horizontais — usada em md+. Só os
 * itens primários/secundários viram abas diretas; o resto (6 rotas) fica
 * atrás de "Mais", para não lotar o header e cortar botões em telas
 * estreitas/laptops (o problema original: 8 abas + marca + tema não cabiam).
 */
export function TopTabs({ invoiceBadge }: { invoiceBadge?: React.ReactNode } = {}) {
  const pathname = usePathname();
  const mes = useSearchParams().get("mes");
  const [moreOpen, setMoreOpen] = React.useState(false);
  const items = [...primaryItems, ...secondaryItems];
  const moreActive = moreItems.some((item) => isActive(pathname, item.href));

  return (
    <nav aria-label="Navegação principal" className="hidden items-center gap-1 md:flex">
      {items.map((item) => {
        const Icon = item.icon;
        const active = isActive(pathname, item.href);
        return (
          <Link
            key={item.href}
            href={withMonth(item.href, mes)}
            aria-current={active ? "page" : undefined}
            className={cn(
              "flex items-center gap-1.5 rounded-lg px-2.5 py-1.5 text-sm font-medium transition-colors duration-200",
              active
                ? "bg-accent text-accent-foreground"
                : "text-muted-foreground hover:bg-muted hover:text-foreground"
            )}
          >
            <Icon className="size-4" aria-hidden="true" />
            {item.label}
            {item.href === "/contas-a-pagar" && invoiceBadge ? invoiceBadge : null}
          </Link>
        );
      })}

      <Dialog open={moreOpen} onOpenChange={setMoreOpen}>
        <DialogTrigger
          aria-label="Mais"
          className={cn(
            "flex items-center gap-1.5 rounded-lg px-2.5 py-1.5 text-sm font-medium transition-colors duration-200",
            moreOpen || moreActive
              ? "bg-accent text-accent-foreground"
              : "text-muted-foreground hover:bg-muted hover:text-foreground"
          )}
        >
          <MoreHorizontal className="size-4" aria-hidden="true" />
          Mais
        </DialogTrigger>
        <DialogPopup aria-label="Mais opções">
          <DialogHeader>
            <DialogTitle>Mais</DialogTitle>
            <DialogCloseIcon />
          </DialogHeader>
          <Separator className="mb-2" />
          <MoreMenuContent items={moreItems} onNavigate={() => setMoreOpen(false)} />
        </DialogPopup>
      </Dialog>
    </nav>
  );
}
