-- Sugere uma cor (ciclando a paleta de 30 cores, ver src/lib/category-colors.ts)
-- para categorias já existentes sem cor definida. Não altera categorias que já
-- têm `color` (o usuário pode sempre trocar depois pela UI).
WITH ranked AS (
  SELECT id, wallet_id, (ROW_NUMBER() OVER (PARTITION BY wallet_id ORDER BY created_at, id) - 1) AS rn
  FROM categories
  WHERE color IS NULL
),
palette(idx, color) AS (
  VALUES
    (0, '#8b5cf6'), (1, '#a78bfa'), (2, '#7c3aed'), (3, '#c026d3'), (4, '#ec4899'),
    (5, '#f472b6'), (6, '#fb7185'), (7, '#ef4444'), (8, '#f97316'), (9, '#fb923c'),
    (10, '#f59e0b'), (11, '#eab308'), (12, '#facc15'), (13, '#84cc16'), (14, '#22c55e'),
    (15, '#10b981'), (16, '#14b8a6'), (17, '#2dd4bf'), (18, '#06b6d4'), (19, '#0ea5e9'),
    (20, '#3b82f6'), (21, '#6366f1'), (22, '#818cf8'), (23, '#a855f7'), (24, '#94a3b8'),
    (25, '#64748b'), (26, '#78716c'), (27, '#d97706'), (28, '#be185d'), (29, '#0d9488')
)
UPDATE categories c
SET color = palette.color
FROM ranked r
JOIN palette ON palette.idx = r.rn % 30
WHERE c.id = r.id;
--> statement-breakpoint
