"use client";

import { Moon, Sun } from "lucide-react";

import { Button } from "@/components/ui/button";

/**
 * Alterna entre tema claro/escuro. Não guarda o tema em estado do React
 * (evitaria mismatch de hidratação, já que o servidor não sabe a
 * preferência salva): lê e grava direto em `document.documentElement` e
 * `localStorage`, e os dois ícones trocam só via CSS (`dark:`).
 */
export function ThemeToggle() {
  function toggle() {
    const next = !document.documentElement.classList.contains("dark");
    document.documentElement.classList.toggle("dark", next);
    try {
      localStorage.setItem("theme", next ? "dark" : "light");
    } catch {
      // armazenamento indisponível (modo privado); tema some ao recarregar
    }
  }

  return (
    <Button type="button" variant="ghost" size="icon" aria-label="Alternar tema claro/escuro" onClick={toggle}>
      <Sun className="hidden size-4 dark:block" aria-hidden="true" />
      <Moon className="size-4 dark:hidden" aria-hidden="true" />
    </Button>
  );
}
