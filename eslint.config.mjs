import { defineConfig, globalIgnores } from "eslint/config";
import nextVitals from "eslint-config-next/core-web-vitals";
import nextTs from "eslint-config-next/typescript";

const eslintConfig = defineConfig([
  ...nextVitals,
  ...nextTs,
  // Override default ignores of eslint-config-next.
  globalIgnores([
    // Default ignores of eslint-config-next:
    ".next/**",
    "out/**",
    "build/**",
    "next-env.d.ts",
    // Relatório HTML de cobertura do Vitest (gitignored, mas o ESLint não
    // respeita .gitignore por padrão).
    "coverage/**",
  ]),
  // Plano §7.5 / Onda 0: nenhum log solto em código de servidor — só o
  // logger central (server/security/logger.ts) pode usar console.*.
  {
    files: ["src/server/**/*.{ts,tsx}"],
    ignores: ["src/server/security/logger.ts"],
    rules: {
      "no-console": "error",
    },
  },
  // Plano §3.1 / Onda 0: acesso ao banco só através do DAL (server/dal/**).
  // Nenhum outro código (actions, api, import, componentes, páginas) pode
  // importar o cliente de banco ou os drivers diretamente.
  {
    files: ["src/**/*.{ts,tsx}"],
    ignores: ["src/server/dal/**", "src/server/db/**"],
    rules: {
      "no-restricted-imports": [
        "error",
        {
          paths: [
            {
              name: "@/server/db/client",
              message: "Acesso direto ao banco fora do DAL é proibido. Use uma função de server/dal/**.",
            },
            {
              name: "drizzle-orm",
              message: "Não importe drizzle-orm fora do DAL (server/dal) ou do cliente (server/db).",
            },
            {
              name: "@neondatabase/serverless",
              message: "Não importe o driver do banco fora de server/db.",
            },
          ],
        },
      ],
    },
  },
]);

export default eslintConfig;
