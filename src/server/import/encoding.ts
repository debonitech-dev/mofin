/**
 * Detecção de encoding e decodificação de arquivos importados (CSV/OFX).
 *
 * Extratos bancários brasileiros chegam em UTF-8 (com ou sem BOM) ou em
 * Latin-1/Windows-1252 (bancos mais antigos, especialmente OFX SGML). Não há
 * declaração de charset confiável nesses arquivos, então a detecção é feita
 * por heurística de bytes.
 */

import iconv from 'iconv-lite';

export type DetectedEncoding = 'utf-8' | 'latin1';

const UTF8_BOM = Buffer.from([0xef, 0xbb, 0xbf]);

/** Detecta o encoding de um buffer: BOM UTF-8, UTF-8 válido, ou Latin-1 (fallback). */
export function detectEncoding(buffer: Buffer): DetectedEncoding {
  if (buffer.length === 0) {
    return 'utf-8';
  }
  if (buffer.subarray(0, 3).equals(UTF8_BOM)) {
    return 'utf-8';
  }
  return isValidUtf8(buffer) ? 'utf-8' : 'latin1';
}

/**
 * Round-trip check: se decodificar como UTF-8 e recodificar reproduz os
 * mesmos bytes (sem caracteres de substituição), o conteúdo é UTF-8 válido.
 * Latin-1 nunca falha ao decodificar (cada byte mapeia para um char), então
 * ele é sempre o fallback seguro quando essa checagem falha.
 */
function isValidUtf8(buffer: Buffer): boolean {
  const decoded = buffer.toString('utf-8');
  if (decoded.includes('\uFFFD')) {
    return false;
  }
  return Buffer.from(decoded, 'utf-8').equals(buffer);
}

/** Remove o BOM UTF-8 (U+FEFF) do início de uma string já decodificada. */
export function stripBom(text: string): string {
  return text.length > 0 && text.charCodeAt(0) === 0xfeff ? text.slice(1) : text;
}

/** Detecta o encoding e decodifica o buffer para texto, sem BOM. */
export function decodeBuffer(buffer: Buffer): string {
  const encoding = detectEncoding(buffer);
  const text = encoding === 'utf-8' ? buffer.toString('utf-8') : iconv.decode(buffer, 'latin1');
  return stripBom(text);
}
