import { defineConfig } from 'vitest/config';
import path from 'node:path';

export default defineConfig({
  test: {
    environment: 'node',
    // PGlite (Postgres em WASM) leva alguns segundos para inicializar quando
    // vários arquivos de teste sobem instâncias em paralelo.
    testTimeout: 30_000,
    include: ['tests/unit/**/*.test.ts', 'tests/integration/**/*.test.ts'],
    coverage: {
      provider: 'v8',
      reporter: ['text', 'html'],
      include: ['src/server/**', 'src/lib/**'],
    },
  },
  resolve: {
    alias: {
      '@': path.resolve(__dirname, './src'),
      // Fora do React Server runtime, `server-only` lança no import; nos
      // testes de DAL usamos o módulo vazio (mesmo efeito da condição react-server).
      'server-only': path.resolve(__dirname, './node_modules/server-only/empty.js'),
    },
  },
});
