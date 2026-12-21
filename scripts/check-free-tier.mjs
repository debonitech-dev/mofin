#!/usr/bin/env node
/**
 * T4.4 (AC8) — Checklist automatizado de custo R$0.
 *
 * Verifica estaticamente que o projeto continua dentro do Vercel Hobby +
 * Neon Free + Upstash Free, sem nenhum provedor que exija cartão de crédito
 * ou cobrança por uso excedente:
 *
 *   1. `vercel.json` só tem crons diários (nunca mais que 1x/dia).
 *   2. Nenhum arquivo usa `export const runtime = 'edge'`.
 *   3. Nenhuma dependência paga conhecida em `package.json`.
 *   4. Nenhuma rota de API declara `maxDuration` acima de 60.
 *   5. Nenhum uso de Vercel Blob ou KV legado (`@vercel/blob`, `@vercel/kv`).
 *   6. Limite de upload de CSV/OFX (T3.1) aplicado e <= 2 MB.
 *
 * Uso: `node scripts/check-free-tier.mjs` (ou `npm run check:free-tier`).
 * Sai com código 1 se qualquer item falhar.
 */

import { readFileSync, readdirSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname, '..');

/** @type {{ name: string, ok: boolean, detail: string }[]} */
const results = [];

function record(name, ok, detail) {
  results.push({ name, ok, detail });
}

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

const SKIP_DIRS = new Set([
  'node_modules',
  '.next',
  '.git',
  '.vercel',
  'coverage',
  '.omc',
  'playwright-report',
  'test-results',
]);

/** Varre recursivamente `dir` retornando caminhos de arquivos de código-fonte. */
function walkSourceFiles(dir, extensions, acc = []) {
  let entries;
  try {
    entries = readdirSync(dir, { withFileTypes: true });
  } catch {
    return acc;
  }
  for (const entry of entries) {
    if (SKIP_DIRS.has(entry.name)) continue;
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      walkSourceFiles(full, extensions, acc);
    } else if (extensions.some((ext) => entry.name.endsWith(ext))) {
      acc.push(full);
    }
  }
  return acc;
}

function readSafe(file) {
  try {
    return readFileSync(file, 'utf8');
  } catch {
    return null;
  }
}

// ---------------------------------------------------------------------------
// 1. vercel.json — crons só diários
// ---------------------------------------------------------------------------

function checkVercelCrons() {
  const vercelJsonPath = path.join(ROOT, 'vercel.json');
  const raw = readSafe(vercelJsonPath);
  if (!raw) {
    record('vercel.json: crons diários', false, 'vercel.json não encontrado');
    return;
  }

  let json;
  try {
    json = JSON.parse(raw);
  } catch (err) {
    record('vercel.json: crons diários', false, `JSON inválido: ${String(err)}`);
    return;
  }

  const crons = json.crons ?? [];
  if (crons.length === 0) {
    record('vercel.json: crons diários', true, 'nenhum cron declarado');
    return;
  }

  const problems = [];
  for (const cron of crons) {
    const schedule = cron.schedule;
    if (typeof schedule !== 'string' || !isDailyOrLessFrequentCron(schedule)) {
      problems.push(`${cron.path ?? '<sem path>'}: schedule "${schedule}" roda mais de 1x/dia`);
    }
  }

  if (problems.length > 0) {
    record('vercel.json: crons diários', false, problems.join('; '));
  } else {
    record(
      'vercel.json: crons diários',
      true,
      crons.map((c) => `${c.path} -> "${c.schedule}"`).join(', '),
    );
  }
}

/**
 * Aceita apenas expressões cron (5 campos, padrão Vercel) cuja menor
 * periodicidade é 1x por dia: minuto e hora fixos (sem `*`, `/`, `,` nesses
 * dois campos), dia-do-mês/mês/dia-da-semana livres.
 */
function isDailyOrLessFrequentCron(schedule) {
  const parts = schedule.trim().split(/\s+/);
  if (parts.length !== 5) return false;
  const [minute, hour] = parts;
  const isFixedField = (field) => /^\d+$/.test(field);
  return isFixedField(minute) && isFixedField(hour);
}

// ---------------------------------------------------------------------------
// 2. Nenhum `export const runtime = 'edge'`
// ---------------------------------------------------------------------------

function checkNoEdgeRuntime() {
  const files = walkSourceFiles(path.join(ROOT, 'src'), ['.ts', '.tsx']);
  const edgePattern = /export\s+const\s+runtime\s*=\s*['"]edge['"]/;
  const offenders = [];
  for (const file of files) {
    const source = readSafe(file);
    if (source && edgePattern.test(source)) {
      offenders.push(path.relative(ROOT, file));
    }
  }
  record(
    "Sem runtime = 'edge'",
    offenders.length === 0,
    offenders.length === 0 ? `${files.length} arquivos verificados` : offenders.join(', '),
  );
}

// ---------------------------------------------------------------------------
// 3. Nenhuma dependência paga conhecida
// ---------------------------------------------------------------------------

const PAID_DEPENDENCY_DENYLIST = [
  'twilio',
  '@sendgrid/mail',
  'sendgrid',
  '@vercel/blob',
  '@vercel/kv',
  'stripe',
  'aws-sdk',
  '@aws-sdk/client-s3',
  'mailgun-js',
  'mailgun.js',
  'postmark',
];

function checkNoPaidDependencies() {
  const pkgPath = path.join(ROOT, 'package.json');
  const raw = readSafe(pkgPath);
  if (!raw) {
    record('Sem dependências pagas conhecidas', false, 'package.json não encontrado');
    return;
  }
  const pkg = JSON.parse(raw);
  const allDeps = { ...(pkg.dependencies ?? {}), ...(pkg.devDependencies ?? {}) };
  const found = PAID_DEPENDENCY_DENYLIST.filter((name) => name in allDeps);
  record(
    'Sem dependências pagas conhecidas',
    found.length === 0,
    found.length === 0
      ? `${Object.keys(allDeps).length} dependências verificadas`
      : `encontradas: ${found.join(', ')}`,
  );
}

// ---------------------------------------------------------------------------
// 4. `maxDuration` <= 60 em rotas de API
// ---------------------------------------------------------------------------

function checkMaxDuration() {
  const files = walkSourceFiles(path.join(ROOT, 'src', 'app'), ['.ts', '.tsx']);
  const maxDurationPattern = /export\s+const\s+maxDuration\s*=\s*(\d+)/;
  const offenders = [];
  let checkedCount = 0;
  for (const file of files) {
    const source = readSafe(file);
    if (!source) continue;
    const match = source.match(maxDurationPattern);
    if (match) {
      checkedCount += 1;
      const value = Number(match[1]);
      if (value > 60) {
        offenders.push(`${path.relative(ROOT, file)}: maxDuration=${value}`);
      }
    }
  }
  record(
    'maxDuration <= 60 nas rotas',
    offenders.length === 0,
    offenders.length === 0
      ? `nenhum maxDuration declarado acima de 60 (${checkedCount} declarações encontradas)`
      : offenders.join(', '),
  );
}

// ---------------------------------------------------------------------------
// 5. Sem Vercel Blob / KV legado
// ---------------------------------------------------------------------------

function checkNoVercelBlobOrKv() {
  const pkgPath = path.join(ROOT, 'package.json');
  const raw = readSafe(pkgPath);
  const pkg = raw ? JSON.parse(raw) : { dependencies: {}, devDependencies: {} };
  const allDeps = { ...(pkg.dependencies ?? {}), ...(pkg.devDependencies ?? {}) };
  const depOffenders = ['@vercel/blob', '@vercel/kv'].filter((name) => name in allDeps);

  const files = walkSourceFiles(path.join(ROOT, 'src'), ['.ts', '.tsx']);
  const importPattern = /from\s+['"]@vercel\/(blob|kv)['"]/;
  const importOffenders = [];
  for (const file of files) {
    const source = readSafe(file);
    if (source && importPattern.test(source)) {
      importOffenders.push(path.relative(ROOT, file));
    }
  }

  const offenders = [...depOffenders, ...importOffenders];
  record(
    'Sem Vercel Blob / KV legado',
    offenders.length === 0,
    offenders.length === 0 ? 'nenhum uso encontrado' : offenders.join(', '),
  );
}

// ---------------------------------------------------------------------------
// 6. Limite de upload CSV/OFX <= 2 MB (client + server)
// ---------------------------------------------------------------------------

/**
 * Avalia com segurança uma expressão numérica simples de multiplicação/soma,
 * como "2 * 1024 * 1024", sem usar `eval`. Retorna `null` se a expressão
 * contiver qualquer coisa além de dígitos, espaços e os operadores `* +`.
 */
function evaluateSimpleNumericExpression(expression) {
  const trimmed = expression.trim();
  if (!/^[\d\s*+]+$/.test(trimmed)) return null;
  const terms = trimmed.split('+');
  let total = 0;
  for (const term of terms) {
    const factors = term.trim().split('*').map((s) => Number(s.trim()));
    if (factors.some((n) => Number.isNaN(n))) return null;
    total += factors.reduce((a, b) => a * b, 1);
  }
  return total;
}

function checkUploadSizeLimit() {
  const targets = [
    path.join(ROOT, 'src', 'server', 'actions', 'imports.ts'),
    path.join(ROOT, 'src', 'components', 'forms', 'import-upload-form.tsx'),
  ];

  const TWO_MB = 2 * 1024 * 1024;
  const sizeConstPattern = /MAX_FILE_BYTES\s*=\s*([^\n;]+);/;
  const checkedAbsPattern = /size\s*>\s*MAX_FILE_BYTES/;

  const problems = [];
  const details = [];

  for (const file of targets) {
    const relative = path.relative(ROOT, file);
    const source = readSafe(file);
    if (!source) {
      problems.push(`${relative}: arquivo não encontrado`);
      continue;
    }

    const constMatch = source.match(sizeConstPattern);
    if (!constMatch) {
      problems.push(`${relative}: constante MAX_FILE_BYTES não encontrada`);
      continue;
    }

    const limitBytes = evaluateSimpleNumericExpression(constMatch[1]);
    if (limitBytes === null) {
      problems.push(`${relative}: não foi possível avaliar MAX_FILE_BYTES`);
      continue;
    }

    if (typeof limitBytes !== 'number' || limitBytes > TWO_MB) {
      problems.push(`${relative}: MAX_FILE_BYTES=${limitBytes} excede 2 MB`);
      continue;
    }

    if (!checkedAbsPattern.test(source)) {
      problems.push(`${relative}: MAX_FILE_BYTES definido mas não usado para rejeitar o upload`);
      continue;
    }

    details.push(`${relative}: limite=${limitBytes} bytes, aplicado`);
  }

  record('Upload CSV/OFX <= 2 MB (client + server)', problems.length === 0, [
    ...details,
    ...problems,
  ].join('; '));
}

// ---------------------------------------------------------------------------
// Execução
// ---------------------------------------------------------------------------

checkVercelCrons();
checkNoEdgeRuntime();
checkNoPaidDependencies();
checkMaxDuration();
checkNoVercelBlobOrKv();
checkUploadSizeLimit();

console.log('\nChecklist de custo R$0 (AC8) — Vercel Hobby + Neon Free + Upstash Free\n');
let allOk = true;
for (const result of results) {
  const icon = result.ok ? 'PASS' : 'FAIL';
  if (!result.ok) allOk = false;
  console.log(`[${icon}] ${result.name}`);
  console.log(`       ${result.detail}`);
}
console.log('');

if (!allOk) {
  console.error('Checklist de custo R$0 FALHOU — ver itens acima.');
  process.exit(1);
}

console.log('Checklist de custo R$0 OK — todos os itens aprovados.');
