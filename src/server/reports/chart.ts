import 'server-only';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { Resvg } from '@resvg/resvg-js';
import * as echarts from 'echarts';

/**
 * Imagens do relatório PDF, sem DOM nem browser:
 * - gráfico de pizza: ECharts em modo SSR (renderer SVG) → PNG via resvg;
 * - logo: o PNG de `public/brand` reduzido (e com cantos arredondados) via
 *   resvg, para não embutir o original de ~1,4 MB em cada PDF.
 *
 * O SVG do gráfico não leva texto (rótulos desligados): resvg depende de
 * fontes do sistema para `<text>`, e a função da Vercel não tem nenhuma. A
 * legenda é desenhada pelo PDFKit na tabela de categorias, com as mesmas cores.
 */

const RASTER_SCALE = 3;

/** Pizza (rosca) das fatias, na ordem e cores informadas. PNG quadrado de `size × 3` px. */
export function renderCategoryPiePng(
  slices: Array<{ value: number; color: string }>,
  size: number,
  borderColor: string,
): Buffer {
  const chart = echarts.init(null, null, { renderer: 'svg', ssr: true, width: size, height: size });
  try {
    chart.setOption({
      animation: false,
      series: [
        {
          type: 'pie',
          radius: ['48%', '92%'],
          center: ['50%', '50%'],
          label: { show: false },
          labelLine: { show: false },
          itemStyle: { borderColor, borderWidth: 2 },
          data: slices.map((s) => ({ value: s.value, itemStyle: { color: s.color } })),
        },
      ],
    });
    const svg = chart.renderToSVGString();
    return Buffer.from(
      new Resvg(svg, { fitTo: { mode: 'width', value: size * RASTER_SCALE } }).render().asPng(),
    );
  } finally {
    chart.dispose();
  }
}

export const BRAND_DIR = path.join(process.cwd(), 'public', 'brand');

let cachedLogo: Buffer | undefined;

/** Logo do Mofin reduzida a 360 px, cantos arredondados (o PNG original tem cantos pretos). */
export function getLogoPng(): Buffer {
  if (cachedLogo) return cachedLogo;
  const source = readFileSync(path.join(BRAND_DIR, 'mofin-logo.png')).toString('base64');
  // O ícone ocupa ~94% do quadro com raio ~16%: o recorte some com o fundo preto.
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" xmlns:xlink="http://www.w3.org/1999/xlink" width="1254" height="1254" viewBox="0 0 1254 1254">
    <defs><clipPath id="c"><rect x="50" y="36" width="1154" height="1176" rx="176" ry="176"/></clipPath></defs>
    <image clip-path="url(#c)" width="1254" height="1254" xlink:href="data:image/png;base64,${source}"/>
  </svg>`;
  cachedLogo = Buffer.from(new Resvg(svg, { fitTo: { mode: 'width', value: 360 } }).render().asPng());
  return cachedLogo;
}

let cachedIcon: Buffer | undefined;

/** Ícone pequeno (192 px, com transparência) para o rodapé. */
export function getIconPng(): Buffer {
  cachedIcon ??= readFileSync(path.join(BRAND_DIR, 'icon-192.png'));
  return cachedIcon;
}
