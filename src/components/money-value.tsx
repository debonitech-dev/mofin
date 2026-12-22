/**
 * Valor monetário que respeita o botão "olho" (`hide-values-toggle.tsx`):
 * renderiza o texto real E uma máscara de asteriscos lado a lado no DOM,
 * e só a classe `hide-values` em `<html>` (CSS, ver `globals.css`) decide
 * qual dos dois aparece — nenhum componente precisa saber o estado do
 * toggle nem re-renderizar quando ele muda.
 */
export function MoneyValue({
  children,
  className,
}: {
  /** O texto já formatado (ex.: `formatBRL(cents)`), nunca os centavos crus. */
  children: string;
  className?: string;
}) {
  return (
    <span className={className ? `money-value ${className}` : "money-value"}>
      <span className="money-value__real">{children}</span>
      <span className="money-value__mask" aria-hidden="true">
        {mask(children)}
      </span>
    </span>
  );
}

/** "R$ 1.234,56" → "R$ ••••,••" — mantém o prefixo "R$"/sinal, mascara o resto. */
function mask(text: string): string {
  const prefixMatch = /^[+\-↔]?\s*(R\$\s*)?/.exec(text);
  const prefix = prefixMatch?.[0] ?? "";
  return `${prefix}••••`;
}
