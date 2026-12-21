/**
 * Paleta fixa de cores para categorias — harmonizada com o tema
 * navy/roxo/prata do Mofin (mesmos tons usados no donut do dashboard).
 */
export const CATEGORY_COLORS = [
  { value: '#8b5cf6', label: 'Roxo' },
  { value: '#10b981', label: 'Verde' },
  { value: '#f59e0b', label: 'Âmbar' },
  { value: '#06b6d4', label: 'Ciano' },
  { value: '#ec4899', label: 'Rosa' },
  { value: '#ef4444', label: 'Coral' },
  { value: '#6366f1', label: 'Azul' },
  { value: '#94a3b8', label: 'Prata' },
] as const;

export type CategoryColorValue = (typeof CATEGORY_COLORS)[number]['value'];
