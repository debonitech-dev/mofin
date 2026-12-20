/**
 * Valores monetários em centavos (inteiros). Nunca usar float para dinheiro.
 */

const AMOUNT_WITH_COMMA = /^(\d{1,3}(?:\.\d{3})+|\d+),(\d{1,2})$/;
const AMOUNT_WITH_DOT_DECIMAL = /^\d+\.\d{1,2}$/;
const AMOUNT_THOUSANDS_ONLY = /^\d{1,3}(?:\.\d{3})+$/;
const AMOUNT_INTEGER = /^\d+$/;

/**
 * Converte um valor digitado em BRL para centavos.
 *
 * Aceita: "1.234,56", "1234,56", "1234.56", "45", "45,5", "R$ 45,00", "-R$ 10,00", "R$ -10".
 * Regras de separador:
 * - Com vírgula: vírgula é decimal (1 ou 2 casas) e pontos são separadores de milhar válidos.
 * - Sem vírgula: ponto com 1–2 casas é decimal; ponto seguido de exatamente 3 dígitos
 *   (ex.: "1.234") é separador de milhar.
 *
 * Lança `Error` para qualquer formato inválido (nunca retorna NaN).
 */
export function parseBRL(input: string): number {
  if (typeof input !== "string") {
    throw new Error("Valor monetário inválido: esperado texto");
  }

  const normalized = input.replace(/\u00a0/g, " ").trim();
  const match = /^(-)?\s*(?:R\$\s*)?(-)?\s*(\S.*)$/i.exec(normalized);
  if (!match) {
    throw new Error(`Valor monetário inválido: "${input}"`);
  }

  const [, signBefore, signAfter, body] = match;
  if (signBefore && signAfter) {
    throw new Error(`Valor monetário inválido: "${input}"`);
  }
  const negative = Boolean(signBefore || signAfter);

  const cents = bodyToCents(body ?? "");
  if (cents === null) {
    throw new Error(`Valor monetário inválido: "${input}"`);
  }

  const signed = negative ? -cents : cents;
  if (!Number.isSafeInteger(signed)) {
    throw new Error(`Valor monetário fora do limite: "${input}"`);
  }
  return signed === 0 ? 0 : signed;
}

function bodyToCents(body: string): number | null {
  const withComma = AMOUNT_WITH_COMMA.exec(body);
  if (withComma) {
    const [, intPart, decPart] = withComma;
    return toCents(intPart!.replace(/\./g, ""), decPart!);
  }
  if (AMOUNT_WITH_DOT_DECIMAL.test(body)) {
    const [intPart, decPart] = body.split(".");
    return toCents(intPart!, decPart!);
  }
  if (AMOUNT_THOUSANDS_ONLY.test(body)) {
    return toCents(body.replace(/\./g, ""), "");
  }
  if (AMOUNT_INTEGER.test(body)) {
    return toCents(body, "");
  }
  return null;
}

function toCents(intPart: string, decPart: string): number {
  const decimals = decPart.padEnd(2, "0");
  return Number(intPart) * 100 + Number(decimals);
}

/**
 * Formata centavos como moeda brasileira: 4500 -> "R$ 45,00", -1050 -> "-R$ 10,50".
 */
export function formatBRL(cents: number): string {
  if (!Number.isSafeInteger(cents)) {
    throw new Error(`Centavos inválidos: ${cents}`);
  }
  const sign = cents < 0 ? "-" : "";
  const abs = Math.abs(cents);
  const intPart = Math.floor(abs / 100)
    .toString()
    .replace(/\B(?=(\d{3})+(?!\d))/g, ".");
  const decPart = (abs % 100).toString().padStart(2, "0");
  return `${sign}R$ ${intPart},${decPart}`;
}
