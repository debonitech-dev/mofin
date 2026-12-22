'use client';

import * as React from 'react';

import { Input } from '@/components/ui/input';

function digitsOf(value: string): string {
  return value.replace(/\D/g, '');
}

function formatFromDigits(digits: string): string {
  const stripped = digits.replace(/^0+(?=\d)/, '');
  const padded = stripped.padStart(3, '0');
  const intPart = padded.slice(0, -2).replace(/\B(?=(\d{3})+(?!\d))/g, '.');
  const decPart = padded.slice(-2);
  return `${intPart},${decPart}`;
}

/**
 * Input de valor monetário com vírgula automática: o usuário digita só
 * dígitos (como numa calculadora) e o campo formata como "1.234,56" a
 * cada tecla, sempre tratando os dois últimos dígitos como centavos.
 */
export const MoneyInput = React.forwardRef<
  HTMLInputElement,
  Omit<React.ComponentProps<typeof Input>, 'onChange' | 'type' | 'value'> & {
    onValueChange?: (formatted: string) => void;
  }
>(function MoneyInput({ defaultValue, onValueChange, ...props }, ref) {
  const [display, setDisplay] = React.useState(() =>
    formatFromDigits(digitsOf(typeof defaultValue === 'string' ? defaultValue : '')),
  );

  return (
    <Input
      {...props}
      ref={ref}
      inputMode="decimal"
      value={display}
      onChange={(e) => {
        const next = formatFromDigits(digitsOf(e.target.value));
        setDisplay(next);
        onValueChange?.(next);
      }}
    />
  );
});
