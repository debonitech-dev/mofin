import { TZDate } from "@date-fns/tz";
import { startOfDay, startOfMonth } from "date-fns";

export const APP_TIME_ZONE = "America/Sao_Paulo";

/**
 * Início do dia de hoje no fuso America/Sao_Paulo (00:00 em SP).
 * Retorna um TZDate, que é um Date cujo instante corresponde à meia-noite de SP.
 */
export function todayInTz(): Date {
  return startOfDay(new TZDate(Date.now(), APP_TIME_ZONE));
}

/**
 * Primeiro dia do mês da data informada, no mesmo fuso/instância de entrada.
 */
export function monthStart(date: Date): Date {
  return startOfMonth(date);
}

// ---------------------------------------------------------------------------
// Ciclo de fatura de cartão (.omc/specs/spec-fatura-cartao.md)
// ---------------------------------------------------------------------------

/** Datas de um ciclo de fatura, todas `YYYY-MM-DD`. */
export interface InvoiceCycle {
  /** Início do período (inclusivo). */
  periodStart: string;
  /** Fechamento (EXCLUSIVO): compra neste dia já cai na fatura seguinte. */
  closingDate: string;
  dueDate: string;
  /** 1º dia do mês do vencimento — identifica a fatura. */
  referenceMonth: string;
}

function isoParts(value: string): [number, number, number] {
  return value.split("-").map(Number) as [number, number, number];
}

function pad2(n: number): string {
  return String(n).padStart(2, "0");
}

/**
 * Dia `day` do mês (`year`, `month0` base 0, pode transbordar) limitado ao
 * último dia do mês — dia 31 em fevereiro vira 28 (ou 29 em ano bissexto).
 */
function clampedDate(year: number, month0: number, day: number): string {
  const first = new Date(Date.UTC(year, month0, 1));
  const y = first.getUTCFullYear();
  const m = first.getUTCMonth();
  const lastDay = new Date(Date.UTC(y, m + 1, 0)).getUTCDate();
  return `${y}-${pad2(m + 1)}-${pad2(Math.min(day, lastDay))}`;
}

/**
 * Ciclo da fatura que contém `date` para um cartão com fechamento no dia
 * `closingDay` e vencimento no dia `dueDay` (1–31; dia inexistente no mês ⇒
 * último dia do mês).
 *
 * - `closingDate` = próximo dia de fechamento ESTRITAMENTE depois de `date`
 *   (compra no dia do fechamento vai para a fatura seguinte).
 * - `periodStart` = dia de fechamento do mês anterior ao `closingDate`.
 * - `dueDate` = primeiro dia de vencimento estritamente depois do `closingDate`.
 *
 * Ex.: fechamento 5 / vencimento 12 — compra 04/01 ⇒ vence 12/01; compra
 * 05/01 ⇒ vence 12/02.
 */
export function invoiceCycleFor(closingDay: number, dueDay: number, date: string): InvoiceCycle {
  const [y, m] = isoParts(date);
  const thisMonthClosing = clampedDate(y, m - 1, closingDay);
  const closingDate = date < thisMonthClosing ? thisMonthClosing : clampedDate(y, m, closingDay);

  const [cy, cm] = isoParts(closingDate);
  const periodStart = clampedDate(cy, cm - 2, closingDay);
  const sameMonthDue = clampedDate(cy, cm - 1, dueDay);
  const dueDate = sameMonthDue > closingDate ? sameMonthDue : clampedDate(cy, cm, dueDay);
  return { periodStart, closingDate, dueDate, referenceMonth: `${dueDate.slice(0, 7)}-01` };
}
