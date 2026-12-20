import { PGlite } from '@electric-sql/pglite';
import { drizzle } from 'drizzle-orm/pglite';
import { migrate } from 'drizzle-orm/pglite/migrator';
import path from 'node:path';
import * as schema from '@/server/db/schema';

/**
 * Cria uma instância Drizzle isolada em memória (PGlite) para testes
 * unitários/integração — nunca toca no Neon real. Usada no lugar de
 * `server/db/client.ts` (que exige DATABASE_URL) sempre que um teste
 * precisa de um banco de verdade.
 */
export function createTestDb() {
  const client = new PGlite();
  return drizzle(client, { schema });
}

export type TestDb = ReturnType<typeof createTestDb>;

/** Como `createTestDb`, mas com as migrações de src/server/db/drizzle aplicadas. */
export async function createMigratedTestDb(): Promise<TestDb> {
  const db = createTestDb();
  await migrate(db, { migrationsFolder: path.resolve(__dirname, '../../src/server/db/drizzle') });
  return db;
}
