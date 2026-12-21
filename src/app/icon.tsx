import { ImageResponse } from "next/og";

export const contentType = "image/png";

type IconSpec = { size: number; maskable?: boolean };

const ICONS: Record<string, IconSpec> = {
  favicon: { size: 32 },
  "icon-192": { size: 192 },
  "icon-512": { size: 512 },
  "icon-maskable-512": { size: 512, maskable: true },
};

export function generateImageMetadata() {
  return Object.entries(ICONS).map(([id, spec]) => ({
    id,
    size: { width: spec.size, height: spec.size },
    contentType,
  }));
}

/**
 * Ícone "M" (Mofin) gerado em código — sem binários no repo.
 * `maskable` dá uma margem de respiro extra para o Android recortar com
 * segurança (área segura ~80% do canvas); o desenho fica nela, com o
 * fundo navy preenchendo o quadrado todo (sem cantos arredondados nem
 * borda), como pedido para ícones maskable.
 */
export default async function Icon({ id }: { id: Promise<string> }) {
  // `id` vem como Promise (ver docs do Next.js sobre `generateImageMetadata`)
  // — tratá-lo como string direta sempre falhava o lookup abaixo e caía no
  // favicon de 32px para todo ícone, inclusive os de 192/512 do manifest.
  const resolvedId = await id;
  const spec = ICONS[resolvedId] ?? ICONS.favicon!;
  const { size, maskable } = spec;
  const pad = maskable ? size * 0.1 : size * 0.14;

  return new ImageResponse(
    (
      <div
        style={{
          width: size,
          height: size,
          display: "flex",
          alignItems: "center",
          justifyContent: "center",
          background: "#1b2340",
        }}
      >
        <span
          style={{
            display: "flex",
            width: size - pad * 2,
            height: size - pad * 2,
            alignItems: "center",
            justifyContent: "center",
            fontSize: (size - pad * 2) * 0.82,
            fontWeight: 800,
            color: "#a855f7",
            lineHeight: 1,
          }}
        >
          M
        </span>
      </div>
    ),
    { width: size, height: size }
  );
}
