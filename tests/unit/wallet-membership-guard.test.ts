import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join, relative, sep } from 'node:path';
import { describe, expect, it } from 'vitest';

/**
 * Trava de CI (revisão do Architect, feature carteira extra/condomínio):
 * `eq(users.walletId, ...)` solto ignora os vínculos extras em
 * `wallet_members` e quebraria API, push, fatura automática e WhatsApp da
 * carteira extra. Toda consulta de membership deve passar por
 * `isMemberOfWalletCondition`/`isMemberOfWallet` (`src/server/dal/walletMembership.ts`).
 *
 * Este teste faz grep em `src/server/dal/**\/*.ts` pelo padrão e falha se
 * aparecer fora da allowlist abaixo.
 */

const DAL_ROOT = join(__dirname, '..', '..', 'src', 'server', 'dal');
const PATTERN = /eq\(\s*users\.(walletId|wallet_id)\b/;

// Arquivos onde QUALQUER ocorrência é permitida (é o próprio helper, ou
// quem resolve a carteira ativa a partir da sessão/chave de API).
const ALLOWLISTED_FILES = new Set(['walletMembership.ts', 'context.ts']);

// members.ts: só a linha do removeMember que zera a home do usuário
// removido (documentado na revisão do Architect) — ver
// src/server/dal/members.ts na função removeMember.
const ALLOWLISTED_LINES: Record<string, number[]> = {
  'members.ts': [306],
};

function listTsFiles(dir: string): string[] {
  const entries = readdirSync(dir);
  const files: string[] = [];
  for (const entry of entries) {
    const full = join(dir, entry);
    const stat = statSync(full);
    if (stat.isDirectory()) files.push(...listTsFiles(full));
    else if (entry.endsWith('.ts')) files.push(full);
  }
  return files;
}

describe('wallet membership guard', () => {
  it('eq(users.walletId, ...) solto só pode aparecer na allowlist', () => {
    const violations: string[] = [];

    for (const filePath of listTsFiles(DAL_ROOT)) {
      const fileName = filePath.split(sep).pop()!;
      const content = readFileSync(filePath, 'utf8');
      const lines = content.split('\n');

      lines.forEach((line, index) => {
        if (!PATTERN.test(line)) return;
        const lineNumber = index + 1;

        if (ALLOWLISTED_FILES.has(fileName)) return;
        if (ALLOWLISTED_LINES[fileName]?.includes(lineNumber)) return;

        violations.push(`${relative(join(__dirname, '..', '..'), filePath)}:${lineNumber}: ${line.trim()}`);
      });
    }

    expect(
      violations,
      `Uso de eq(users.walletId, ...) fora da allowlist — use isMemberOfWalletCondition/isMemberOfWallet de src/server/dal/walletMembership.ts:\n${violations.join('\n')}`,
    ).toEqual([]);
  });
});
