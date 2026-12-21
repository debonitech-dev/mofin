/**
 * Helper para testar Server Actions (`src/server/actions/*.ts`) ponta a
 * ponta contra um banco PGlite real, sem precisar de Next.js renderizando de
 * verdade: mocka `next/cache` (revalidatePath vira no-op) e `@/server/db/client`
 * (getDb devolve o banco de teste injetado). O módulo chamador precisa
 * registrar o resolver de sessão via `registerSessionUserResolver` do
 * `@/server/dal/context` depois de importar este helper.
 *
 * Uso (no topo do arquivo de teste, antes de importar as actions):
 *
 *   let testDb: unknown;
 *   vi.mock('next/cache', () => ({ revalidatePath: vi.fn() }));
 *   vi.mock('@/server/db/client', () => ({ getDb: () => testDb }));
 */
export function buildFormData(fields: Record<string, string | undefined>): FormData {
  const fd = new FormData();
  for (const [key, value] of Object.entries(fields)) {
    if (value !== undefined) fd.append(key, value);
  }
  return fd;
}
