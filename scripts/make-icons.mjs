#!/usr/bin/env node
// Renders the Light Ops app icons (Graphite direction, issue #57) from one SVG
// source with headless Chromium. Reproducible: `npm run icons`.
//
// The brand mark is the crosshair-in-circle from
// docs/design/ui-refresh/A-Home.dc.html (30-unit viewBox: outer ring r13.3 in
// #3A4248, inner ring r6.5, four ticks 5.2 long and a centre dot r1.4 in the
// accent #8FD3CA, stroke 1.4, round caps) on the Graphite background #0D0F11.
//
// Each size gets its own hinting: small sizes use a relatively thicker stroke,
// shorter ticks, a slightly lighter outer ring and pixel-centred geometry so
// the mark stays legible at 32px and 180px.

import { mkdirSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { chromium } from 'playwright';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');

const BG = '#0D0F11';
const TILE_LINE = '#23292D';
const RING = '#3A4248';
const ACCENT = '#8FD3CA';

/**
 * @typedef {object} IconSpec
 * @property {string} out        output path relative to the repo root
 * @property {number} size       pixel size (square)
 * @property {'tile'|'full'} bg  'tile' = rounded tile with transparent corners,
 *                               'full' = opaque full-bleed square (iOS / maskable)
 * @property {number} r          outer ring radius in px
 * @property {number} stroke     stroke width in px
 * @property {number} [inner]    inner ring radius as a fraction of r (design: 6.5/13.3)
 * @property {number} [tick]     tick length as a fraction of r (design: 5.2/13.3)
 * @property {number} [dot]      centre dot radius as a fraction of r (design: 1.4/13.3)
 * @property {string} [ring]     outer ring colour (lightened at small sizes)
 */

/** @type {IconSpec[]} */
const ICONS = [
  // Browser tab favicon: strongest hinting. 2px strokes on a 32px grid.
  { out: 'client/public/icons/favicon-32.png', size: 32, bg: 'tile', r: 12, stroke: 2, inner: 5 / 12, tick: 3 / 12, dot: 2 / 12, ring: '#56616A' },
  // iOS home screen: opaque, iOS applies its own corner mask.
  { out: 'client/public/icons/apple-touch-icon.png', size: 180, bg: 'full', r: 62, stroke: 7, inner: 0.46, tick: 0.36, dot: 0.12, ring: '#48525A' },
  { out: 'client/public/icons/icon-192.png', size: 192, bg: 'tile', r: 70, stroke: 7, inner: 0.47, tick: 0.37, dot: 0.11, ring: '#454F56' },
  { out: 'client/public/icons/icon-512.png', size: 512, bg: 'tile', r: 188, stroke: 16 },
  // Maskable: full bleed; the whole mark (r + stroke/2) stays well inside the
  // 80% safe-zone circle (radius 0.4 * 512 = 204.8px).
  { out: 'client/public/icons/icon-maskable-512.png', size: 512, bg: 'full', r: 150, stroke: 13 },
  // Master for the native apps later.
  { out: 'docs/design/ui-refresh/graphite/app-icon-1024.png', size: 1024, bg: 'full', r: 350, stroke: 30 },
];

const fmt = (n) => Number(n.toFixed(3)).toString();

/** @param {IconSpec} s */
export function iconSvg(s) {
  const { size, r, stroke } = s;
  const c = size / 2;
  const inner = r * (s.inner ?? 6.5 / 13.3);
  const tick = r * (s.tick ?? 5.2 / 13.3);
  const dot = Math.max(r * (s.dot ?? 1.4 / 13.3), stroke * 0.75);
  const ring = s.ring ?? RING;

  let bg;
  if (s.bg === 'full') {
    bg = `<rect width="${size}" height="${size}" fill="${BG}"/>`;
  } else {
    const line = Math.max(1, size / 256);
    const rx = size * 0.22;
    const o = line / 2;
    bg = `<rect x="${fmt(o)}" y="${fmt(o)}" width="${fmt(size - line)}" height="${fmt(size - line)}" rx="${fmt(rx)}" fill="${BG}" stroke="${TILE_LINE}" stroke-width="${fmt(line)}"/>`;
  }

  const a = c - r;
  const b = c + r;
  const ticks = [
    `M${fmt(c)} ${fmt(a)}v${fmt(tick)}`,
    `M${fmt(c)} ${fmt(b)}v${fmt(-tick)}`,
    `M${fmt(a)} ${fmt(c)}h${fmt(tick)}`,
    `M${fmt(b)} ${fmt(c)}h${fmt(-tick)}`,
  ].join('');

  return `<svg xmlns="http://www.w3.org/2000/svg" width="${size}" height="${size}" viewBox="0 0 ${size} ${size}">
${bg}
<g fill="none" stroke-width="${fmt(stroke)}" stroke-linecap="round">
<circle cx="${fmt(c)}" cy="${fmt(c)}" r="${fmt(r)}" stroke="${ring}"/>
<circle cx="${fmt(c)}" cy="${fmt(c)}" r="${fmt(inner)}" stroke="${ACCENT}"/>
<path d="${ticks}" stroke="${ACCENT}"/>
</g>
<circle cx="${fmt(c)}" cy="${fmt(c)}" r="${fmt(dot)}" fill="${ACCENT}"/>
</svg>`;
}

async function main() {
  const browser = await chromium.launch();
  try {
    for (const spec of ICONS) {
      const page = await browser.newPage({
        viewport: { width: spec.size, height: spec.size },
        deviceScaleFactor: 1,
      });
      const html = `<!doctype html><html><head><style>html,body{margin:0;padding:0;background:transparent}svg{display:block}</style></head><body>${iconSvg(spec)}</body></html>`;
      await page.setContent(html);
      const out = resolve(ROOT, spec.out);
      mkdirSync(dirname(out), { recursive: true });
      await page.screenshot({
        path: out,
        omitBackground: spec.bg === 'tile',
        clip: { x: 0, y: 0, width: spec.size, height: spec.size },
      });
      await page.close();
      console.log(`icons: ${spec.out} (${spec.size}x${spec.size})`);
    }
  } finally {
    await browser.close();
  }
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
