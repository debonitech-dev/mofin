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
 * Ícone "L" (de "Lar"/ledger) gerado em código — sem binários no repo.
 * `maskable` dá uma margem de respiro extra para o Android recortar com
 * segurança (área segura ~80% do canvas).
 */
export default async function Icon({ id }: { id: Promise<string> }) {
  // `id` vem como Promise (ver docs do Next.js sobre `generateImageMetadata`)
  // — tratá-lo como string direta sempre falhava o lookup abaixo e caía no
  // favicon de 32px para todo ícone, inclusive os de 192/512 do manifest.
  const resolvedId = await id;
  const spec = ICONS[resolvedId] ?? ICONS.favicon!;
  const { size, maskable } = spec;
  const pad = maskable ? size * 0.18 : size * 0.12;

  return new ImageResponse(
    (
      <div
        style={{
          width: size,
          height: size,
          display: "flex",
          alignItems: "center",
          justifyContent: "center",
          background: "#0d2b24",
        }}
      >
        <div
          style={{
            width: size - pad * 2,
            height: size - pad * 2,
            display: "flex",
            alignItems: "center",
            justifyContent: "center",
            borderRadius: size * 0.22,
            background: "#17b88f",
          }}
        >
          <span
            style={{
              fontSize: size * 0.52,
              fontWeight: 800,
              color: "#0d2b24",
              lineHeight: 1,
            }}
          >
            F
          </span>
        </div>
      </div>
    ),
    { width: size, height: size }
  );
}
