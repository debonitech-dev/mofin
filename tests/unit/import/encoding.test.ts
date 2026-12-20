import { describe, expect, it } from 'vitest';
import { decodeBuffer, detectEncoding } from '@/server/import/encoding';

describe('detectEncoding', () => {
  it('detecta UTF-8 com BOM', () => {
    const buf = Buffer.concat([Buffer.from([0xef, 0xbb, 0xbf]), Buffer.from('abc', 'utf-8')]);
    expect(detectEncoding(buf)).toBe('utf-8');
  });

  it('detecta UTF-8 válido sem BOM (com acentos)', () => {
    const buf = Buffer.from('PADARIA SÃO JOÃO', 'utf-8');
    expect(detectEncoding(buf)).toBe('utf-8');
  });

  it('cai para Latin-1 quando os bytes não formam UTF-8 válido', () => {
    // "SÃO" em Latin-1: 0x53 0xC3 0x4F — 0xC3 seguido de 0x4F não é uma
    // continuação UTF-8 válida.
    const buf = Buffer.from([0x53, 0xc3, 0x4f]);
    expect(detectEncoding(buf)).toBe('latin1');
  });

  it('trata buffer vazio como UTF-8', () => {
    expect(detectEncoding(Buffer.alloc(0))).toBe('utf-8');
  });
});

describe('decodeBuffer', () => {
  it('remove o BOM UTF-8 e decodifica o restante', () => {
    const buf = Buffer.concat([Buffer.from([0xef, 0xbb, 0xbf]), Buffer.from('olá', 'utf-8')]);
    expect(decodeBuffer(buf)).toBe('olá');
  });

  it('decodifica Latin-1 corretamente quando os bytes não são UTF-8 válido', () => {
    const buf = Buffer.from([0x53, 0xc3, 0x4f]); // "SÃO" em Latin-1
    expect(decodeBuffer(buf)).toBe('SÃO');
  });
});
