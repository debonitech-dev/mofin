import { randomBytes } from 'node:crypto';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { decryptPluggySecret, encryptPluggySecret } from '@/server/security/pluggyCrypto';

/** Credencial Pluggy Passport do usuário cifrada com AES-256-GCM (`PLUGGY_CRED_KEY`). */

const original = process.env.PLUGGY_CRED_KEY;

beforeEach(() => {
  process.env.PLUGGY_CRED_KEY = randomBytes(32).toString('base64');
});

afterEach(() => {
  if (original === undefined) delete process.env.PLUGGY_CRED_KEY;
  else process.env.PLUGGY_CRED_KEY = original;
});

describe('pluggyCrypto', () => {
  it('cifra e decifra com o mesmo contexto; o cifrado não contém o texto', () => {
    const secret = 'client-secret-de-teste';
    const enc = encryptPluggySecret(secret, 'user-1:client_secret');
    expect(enc.startsWith('v1.')).toBe(true);
    expect(enc).not.toContain(secret);
    expect(decryptPluggySecret(enc, 'user-1:client_secret')).toBe(secret);
  });

  it('IV aleatório: o mesmo valor gera cifrados diferentes', () => {
    const a = encryptPluggySecret('mesmo-valor', 'ctx');
    const b = encryptPluggySecret('mesmo-valor', 'ctx');
    expect(a).not.toBe(b);
  });

  it('contexto diferente (outro usuário/campo) não decifra', () => {
    const enc = encryptPluggySecret('segredo', 'user-1:client_secret');
    expect(() => decryptPluggySecret(enc, 'user-2:client_secret')).toThrow(
      'Não foi possível decifrar a credencial Pluggy.',
    );
    expect(() => decryptPluggySecret(enc, 'user-1:client_id')).toThrow();
  });

  it('cifrado adulterado ou chave trocada não decifra', () => {
    const enc = encryptPluggySecret('segredo', 'ctx');
    const parts = enc.split('.');
    const data = Buffer.from(parts[3]!, 'base64url');
    data[0] = data[0]! ^ 0xff;
    const tampered = [parts[0], parts[1], parts[2], data.toString('base64url')].join('.');
    expect(() => decryptPluggySecret(tampered, 'ctx')).toThrow();

    process.env.PLUGGY_CRED_KEY = randomBytes(32).toString('base64');
    expect(() => decryptPluggySecret(enc, 'ctx')).toThrow();
  });

  it('formato inválido é recusado', () => {
    expect(() => decryptPluggySecret('lixo', 'ctx')).toThrow('Credencial Pluggy em formato inválido.');
    expect(() => decryptPluggySecret('v2.a.b.c', 'ctx')).toThrow('Credencial Pluggy em formato inválido.');
  });

  it('chave ausente ou com tamanho errado falha citando só o nome da variável', () => {
    delete process.env.PLUGGY_CRED_KEY;
    expect(() => encryptPluggySecret('x', 'ctx')).toThrow(/PLUGGY_CRED_KEY/);
    process.env.PLUGGY_CRED_KEY = Buffer.from('curta').toString('base64');
    expect(() => encryptPluggySecret('x', 'ctx')).toThrow(/PLUGGY_CRED_KEY/);
  });
});
