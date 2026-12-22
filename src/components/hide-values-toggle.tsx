"use client";

import { Eye, EyeOff } from "lucide-react";

import { Button } from "@/components/ui/button";

/**
 * Oculta/exibe valores monetários no app inteiro (saldo, contas, etc.),
 * igual ao "olho" de apps bancários. Mesmo padrão sem-estado-React do
 * `ThemeToggle`: alterna uma classe em `<html>` + `localStorage`, nunca
 * re-renderiza React (evita mismatch de hidratação — o servidor não sabe a
 * preferência salva). Os valores em si usam só CSS (`.money-value`, ver
 * `globals.css`), então nenhum componente de valor precisa saber do estado.
 */
export function HideValuesToggle() {
  function toggle() {
    const next = !document.documentElement.classList.contains("hide-values");
    document.documentElement.classList.toggle("hide-values", next);
    try {
      localStorage.setItem("hideValues", String(next));
    } catch {
      // armazenamento indisponível (modo privado); preferência some ao recarregar
    }
  }

  return (
    <Button type="button" variant="ghost" size="icon" aria-label="Ocultar/exibir valores" onClick={toggle}>
      <EyeOff className="hidden size-4 [html.hide-values_&]:block" aria-hidden="true" />
      <Eye className="size-4 [html.hide-values_&]:hidden" aria-hidden="true" />
    </Button>
  );
}
