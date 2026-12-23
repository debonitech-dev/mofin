#!/usr/bin/env node
/**
 * Script pontual: grava a credencial Pluggy Passport (sandbox) do owner,
 * já que a tela de vinculação de conta ainda não existe no app. Replica
 * exatamente `savePluggyCredentialsAction` (validação na Pluggy + cifra
 * AES-256-GCM com PLUGGY_CRED_KEY) sem depender do Next.js/aliases de import.
 *
 * Uso: node scripts/save-pluggy-credentials.mjs <userId> <clientId> <clientSecret>
 */

import crypto from "node:crypto";
import { Pool } from "@neondatabase/serverless";

const [, , userId, clientId, clientSecret] = process.argv;
if (!userId || !clientId || !clientSecret) {
  console.error("Uso: node scripts/save-pluggy-credentials.mjs <userId> <clientId> <clientSecret>");
  process.exit(1);
}

const PLUGGY_API_URL = "https://api.pluggy.ai";
const KEY_VERSION = 1;

function loadKey() {
  const raw = process.env.PLUGGY_CRED_KEY;
  if (!raw) throw new Error("PLUGGY_CRED_KEY ausente.");
  const key = Buffer.from(raw, "base64");
  if (key.length !== 32) throw new Error("PLUGGY_CRED_KEY inválida (esperado 32 bytes em base64).");
  return key;
}

function encrypt(plaintext, context) {
  const key = loadKey();
  const iv = crypto.randomBytes(12);
  const cipher = crypto.createCipheriv("aes-256-gcm", key, iv, { authTagLength: 16 });
  cipher.setAAD(Buffer.from(context, "utf8"));
  const encrypted = Buffer.concat([cipher.update(plaintext, "utf8"), cipher.final()]);
  const tag = cipher.getAuthTag();
  return [`v${KEY_VERSION}`, iv.toString("base64url"), tag.toString("base64url"), encrypted.toString("base64url")].join(".");
}

async function main() {
  // 1) Valida a credencial na Pluggy (mesmo passo de savePluggyCredentialsAction).
  const authRes = await fetch(`${PLUGGY_API_URL}/auth`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ clientId, clientSecret }),
  });
  if (!authRes.ok) {
    const body = await authRes.text().catch(() => "");
    console.error(`Pluggy recusou a credencial (HTTP ${authRes.status}): ${body}`);
    process.exit(1);
  }
  const { apiKey } = await authRes.json();
  if (!apiKey) {
    console.error("Pluggy não retornou apiKey — credencial inválida.");
    process.exit(1);
  }
  console.log("Credencial validada na Pluggy (sandbox) com sucesso.");

  // 2) Cifra e grava em pluggy_credentials (upsert por user_id).
  const pool = new Pool({ connectionString: process.env.DATABASE_URL });
  const clientIdEnc = encrypt(clientId, `${userId}:client_id`);
  const clientSecretEnc = encrypt(clientSecret, `${userId}:client_secret`);
  await pool.query(
    `INSERT INTO pluggy_credentials (user_id, client_id_enc, client_secret_enc, key_version)
     VALUES ($1, $2, $3, $4)
     ON CONFLICT (user_id) DO UPDATE
       SET client_id_enc = EXCLUDED.client_id_enc,
           client_secret_enc = EXCLUDED.client_secret_enc,
           key_version = EXCLUDED.key_version`,
    [userId, clientIdEnc, clientSecretEnc, KEY_VERSION],
  );
  await pool.end();
  console.log(`Credencial Pluggy gravada (cifrada) para o usuário ${userId}.`);
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
