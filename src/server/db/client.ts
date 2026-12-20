import 'server-only';
import { Pool } from '@neondatabase/serverless';
import { drizzle, type NeonDatabase } from 'drizzle-orm/neon-serverless';
import { getEnv } from '@/env';
import * as schema from './schema';

/**
 * Cliente de banco (Neon via @neondatabase/serverless, Pool/WebSocket — ver
 * .omc/plans/autopilot-impl.md §1). Em testes, `db` é substituído por uma
 * instância Drizzle sobre PGlite (ver tests/unit|integration, que chamam
 * `createTestDb` de forma isolada em vez de importar este módulo).
 *
 * A conexão só é aberta no primeiro uso (getter lazy) para que importar
 * este módulo não exija DATABASE_URL em tempo de build/lint.
 */
type AppDatabase = NeonDatabase<typeof schema>;

let pool: Pool | undefined;
let dbInstance: AppDatabase | undefined;

function createDb(): AppDatabase {
  const env = getEnv();
  pool ??= new Pool({ connectionString: env.DATABASE_URL });
  return drizzle(pool, { schema });
}

export function getDb(): AppDatabase {
  dbInstance ??= createDb();
  return dbInstance;
}

/**
 * Proxy preguiçoso: permite `import { db } from '@/server/db/client'` e usar
 * `db.query...` sem abrir a conexão em tempo de import.
 */
export const db: AppDatabase = new Proxy({} as AppDatabase, {
  get(_target, prop, receiver) {
    return Reflect.get(getDb() as object, prop, receiver);
  },
});
