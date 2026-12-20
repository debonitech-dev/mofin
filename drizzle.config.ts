import { defineConfig } from 'drizzle-kit';

// Migrações usam a conexão não-pooled (DATABASE_URL_UNPOOLED) — ver §1/§6 do plano.
// Lido diretamente de process.env (não via src/env.ts) porque drizzle-kit roda
// fora do runtime do Next e não precisa das demais variáveis da aplicação.
const connectionString = process.env.DATABASE_URL_UNPOOLED ?? process.env.DATABASE_URL;

if (!connectionString) {
  throw new Error(
    'Variável de ambiente ausente: DATABASE_URL_UNPOOLED (ou DATABASE_URL) — necessária para drizzle-kit.',
  );
}

export default defineConfig({
  out: './src/server/db/drizzle',
  schema: './src/server/db/schema/*.ts',
  dialect: 'postgresql',
  dbCredentials: {
    url: connectionString,
  },
  strict: true,
  verbose: true,
});
