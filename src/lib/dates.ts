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
