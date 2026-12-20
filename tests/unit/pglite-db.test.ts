import { describe, expect, it } from 'vitest';
import { sql } from 'drizzle-orm';
import { createTestDb } from '../helpers/pglite-db';

describe('createTestDb (PGlite)', () => {
  it('executa uma query simples contra um Postgres em memória', async () => {
    const db = createTestDb();
    const result = await db.execute(sql`select 1 as value`);
    expect(result.rows[0]).toEqual({ value: 1 });
  });
});
