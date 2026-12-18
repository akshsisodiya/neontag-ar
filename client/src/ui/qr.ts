// QR code of the room invite link, rendered as one SVG path (qrcode-generator does the encoding).

import qrcode from 'qrcode-generator';

export interface QrGeometry {
  /** Side length in modules, including the quiet zone. */
  size: number;
  /** SVG path data of the dark modules (1 unit = 1 module); horizontal runs are merged. */
  d: string;
}

/** Encodes `text` and returns the module geometry (pure; unit-tested). */
export function qrGeometry(text: string, margin = 2): QrGeometry {
  const qr = qrcode(0, 'M');
  qr.addData(text);
  qr.make();
  const n = qr.getModuleCount();
  const parts: string[] = [];
  for (let r = 0; r < n; r++) {
    let c = 0;
    while (c < n) {
      if (!qr.isDark(r, c)) {
        c++;
        continue;
      }
      const start = c;
      while (c < n && qr.isDark(r, c)) c++;
      parts.push(`M${start + margin} ${r + margin}h${c - start}v1h${start - c}z`);
    }
  }
  return { size: n + margin * 2, d: parts.join('') };
}

/** SVG element for `text` (dark modules on a light tile: the most reliable combination for phone scanners). */
export function qrSvg(text: string, label: string): SVGSVGElement {
  const ns = 'http://www.w3.org/2000/svg';
  const { size, d } = qrGeometry(text);
  const svg = document.createElementNS(ns, 'svg');
  svg.setAttribute('viewBox', `0 0 ${size} ${size}`);
  svg.setAttribute('role', 'img');
  svg.setAttribute('aria-label', label);
  svg.setAttribute('shape-rendering', 'crispEdges');
  svg.setAttribute('class', 'ui-qr');
  const bg = document.createElementNS(ns, 'rect');
  bg.setAttribute('width', String(size));
  bg.setAttribute('height', String(size));
  bg.setAttribute('class', 'ui-qr__bg');
  const path = document.createElementNS(ns, 'path');
  path.setAttribute('d', d);
  path.setAttribute('class', 'ui-qr__fg');
  svg.append(bg, path);
  return svg;
}
