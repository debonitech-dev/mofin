/**
 * Paleta de cores para categorias — 30 opções, harmonizadas com o tema
 * navy/roxo/prata do Mofin (mesma calibração de luminosidade/saturação
 * do donut do dashboard, para contraste consistente sobre o fundo navy).
 */
export const CATEGORY_COLORS = [
  { value: '#8b5cf6', label: 'Roxo' },
  { value: '#a78bfa', label: 'Lilás' },
  { value: '#7c3aed', label: 'Violeta' },
  { value: '#c026d3', label: 'Magenta' },
  { value: '#ec4899', label: 'Rosa' },
  { value: '#f472b6', label: 'Rosa claro' },
  { value: '#fb7185', label: 'Rosa-coral' },
  { value: '#ef4444', label: 'Vermelho' },
  { value: '#f97316', label: 'Laranja' },
  { value: '#fb923c', label: 'Laranja claro' },
  { value: '#f59e0b', label: 'Âmbar' },
  { value: '#eab308', label: 'Amarelo' },
  { value: '#facc15', label: 'Amarelo claro' },
  { value: '#84cc16', label: 'Lima' },
  { value: '#22c55e', label: 'Verde' },
  { value: '#10b981', label: 'Esmeralda' },
  { value: '#14b8a6', label: 'Verde-azulado' },
  { value: '#2dd4bf', label: 'Turquesa' },
  { value: '#06b6d4', label: 'Ciano' },
  { value: '#0ea5e9', label: 'Azul-céu' },
  { value: '#3b82f6', label: 'Azul' },
  { value: '#6366f1', label: 'Índigo' },
  { value: '#818cf8', label: 'Índigo claro' },
  { value: '#a855f7', label: 'Púrpura' },
  { value: '#94a3b8', label: 'Prata' },
  { value: '#64748b', label: 'Ardósia' },
  { value: '#78716c', label: 'Grafite' },
  { value: '#d97706', label: 'Terracota' },
  { value: '#be185d', label: 'Vinho' },
  { value: '#0d9488', label: 'Petróleo' },
] as const;

export type CategoryColorValue = (typeof CATEGORY_COLORS)[number]['value'];
