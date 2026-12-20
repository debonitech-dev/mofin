/**
 * Normalização de descrições de lançamentos bancários (ex.: extratos e faturas).
 */

/** Remove acentos/diacríticos após decomposição NFD. */
function stripAccents(s: string): string {
  return s.normalize("NFD").replace(/[\u0300-\u036f]/g, "");
}

/**
 * Normaliza a descrição para comparação:
 * minúsculas, sem acentos, sem rótulos de autorização/NSU seguidos de número,
 * sem datas embutidas, sem sequências numéricas e com espaços colapsados.
 *
 * Ex.: "COMPRA CARTÃO 1234 18/12" -> "compra cartao"
 */
export function normalizeDescription(s: string): string {
  let out = stripAccents(s.toLowerCase());

  // Datas embutidas: dd/mm, dd/mm/aa, dd/mm/aaaa, dd-mm-aaaa.
  out = out.replace(/\b\d{1,2}\/\d{1,2}(?:\/\d{2,4})?\b/g, " ");
  out = out.replace(/\b\d{2}-\d{2}-\d{4}\b/g, " ");

  // Rótulos de autorização/NSU/documento seguidos de número.
  out = out.replace(/\b(?:nsu|aut|autorizacao|auth|doc|ref)\.?\s*[:#]?\s*\d+\b/g, " ");

  // Qualquer outra pontuação vira separador.
  out = out.replace(/[^a-z0-9]+/g, " ");

  return out
    .split(" ")
    .filter((token) => token.length > 0 && !/^\d+$/.test(token))
    .join(" ");
}

/** Trigramas de cada palavra, com padding estilo pg_trgm (2 espaços antes, 1 depois). */
function trigramSet(s: string): Set<string> {
  const words = stripAccents(s.toLowerCase())
    .replace(/[^a-z0-9]+/g, " ")
    .split(" ")
    .filter((w) => w.length > 0);

  const grams = new Set<string>();
  for (const word of words) {
    const padded = `  ${word} `;
    for (let i = 0; i + 3 <= padded.length; i++) {
      grams.add(padded.slice(i, i + 3));
    }
  }
  return grams;
}

/**
 * Similaridade entre dois textos por trigramas (coeficiente de Jaccard), em [0, 1].
 * Comparação sem caixa e sem acentos. Retorna 0 se algum dos lados não tiver trigramas.
 */
export function similarity(a: string, b: string): number {
  const setA = trigramSet(a);
  const setB = trigramSet(b);
  if (setA.size === 0 || setB.size === 0) {
    return 0;
  }

  let intersection = 0;
  for (const gram of setA) {
    if (setB.has(gram)) {
      intersection++;
    }
  }
  const union = setA.size + setB.size - intersection;
  return intersection / union;
}
