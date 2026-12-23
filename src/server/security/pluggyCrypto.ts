import 'server-only';
import crypto from 'node:crypto';

/**
 * Criptografia simétrica (AES-256-GCM) da credencial Pluggy Passport do
 * próprio usuário (`pluggy_credentials.client_id_enc`/`client_secret_enc`).
 *
 * - Chave: `PLUGGY_CRED_KEY` = 32 bytes em base64 (gerar com
 *   `openssl rand -base64 32`). Lida direto de `process.env` (mesmo padrão de
 *   `API_KEY_PEPPER`), só no momento do uso.
 * - Formato gravado: `v<versão>.<iv>.<tag>.<cifrado>` (base64url), IV
 *   aleatório de 12 bytes por valor.
 * - AAD (`context`) amarra o valor ao dono e ao campo (ex.
 *   `"<userId>:client_secret"`): trocar o cifrado de linha/coluna no banco
 *   falha na decifragem em vez de vazar a credencial de outra pessoa.
 *
 * O valor decifrado NUNCA deve sair do servidor (resposta de API/Server
 * Action) nem passar por logger — só ser usado na chamada à Pluggy.
 */

export const PLUGGY_CRED_KEY_VERSION = 1;

const ALGORITHM = 'aes-256-gcm';
const IV_BYTES = 12;
const TAG_BYTES = 16;

function loadKey(): Buffer {
  const raw = process.env.PLUGGY_CRED_KEY;
  if (!raw) {
    throw new Error('Variável de ambiente ausente: PLUGGY_CRED_KEY (necessária para credenciais Pluggy).');
  }
  const key = Buffer.from(raw, 'base64');
  if (key.length !== 32) {
    throw new Error('Variável de ambiente inválida: PLUGGY_CRED_KEY (esperado 32 bytes em base64).');
  }
  return key;
}

/** Cifra `plaintext` amarrado ao `context` (AAD). Retorna a string a gravar no banco. */
export function encryptPluggySecret(plaintext: string, context: string): string {
  const key = loadKey();
  const iv = crypto.randomBytes(IV_BYTES);
  const cipher = crypto.createCipheriv(ALGORITHM, key, iv, { authTagLength: TAG_BYTES });
  cipher.setAAD(Buffer.from(context, 'utf8'));
  const encrypted = Buffer.concat([cipher.update(plaintext, 'utf8'), cipher.final()]);
  const tag = cipher.getAuthTag();
  return [
    `v${PLUGGY_CRED_KEY_VERSION}`,
    iv.toString('base64url'),
    tag.toString('base64url'),
    encrypted.toString('base64url'),
  ].join('.');
}

/**
 * Decifra um valor gerado por `encryptPluggySecret` com o mesmo `context`.
 * Lança erro genérico (sem detalhes do valor) se o formato, a chave ou o
 * `context` não baterem.
 */
export function decryptPluggySecret(payload: string, context: string): string {
  const parts = payload.split('.');
  if (parts.length !== 4 || parts[0] !== `v${PLUGGY_CRED_KEY_VERSION}`) {
    throw new Error('Credencial Pluggy em formato inválido.');
  }
  const [, ivPart, tagPart, dataPart] = parts as [string, string, string, string];
  const iv = Buffer.from(ivPart, 'base64url');
  const tag = Buffer.from(tagPart, 'base64url');
  if (iv.length !== IV_BYTES || tag.length !== TAG_BYTES) {
    throw new Error('Credencial Pluggy em formato inválido.');
  }
  const key = loadKey();
  try {
    const decipher = crypto.createDecipheriv(ALGORITHM, key, iv, { authTagLength: TAG_BYTES });
    decipher.setAAD(Buffer.from(context, 'utf8'));
    decipher.setAuthTag(tag);
    return Buffer.concat([decipher.update(Buffer.from(dataPart, 'base64url')), decipher.final()]).toString(
      'utf8',
    );
  } catch {
    throw new Error('Não foi possível decifrar a credencial Pluggy.');
  }
}
