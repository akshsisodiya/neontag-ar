// QR code of the room invite link as an SVG element.

import { qrGeometry } from './qrGeometry';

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
