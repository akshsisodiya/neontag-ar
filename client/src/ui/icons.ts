// The line icons (Graphite style) as SVG paths: a 24×24 box, 1.5 stroke, round caps and joins. Data only, no DOM. The native app has the
// same icons as a font made from this file: after a change here run `npm run fonts` in mobile/ (mobile/scripts/fonts/).

/** SVG path for a circle (paths keep the icon table uniform). */
export function circle(cx: number, cy: number, r: number): string {
  return `M${cx - r} ${cy}a${r} ${r} 0 1 0 ${2 * r} 0a${r} ${r} 0 1 0 ${-2 * r} 0z`;
}

/** Screens. */
export const ICONS = {
  check: ['M5 12.5l4.5 4.5L19 7.5'],
  close: ['M6.5 6.5l11 11', 'M17.5 6.5l-11 11'],
  copy: ['M10 8.5h8a1.5 1.5 0 0 1 1.5 1.5v8a1.5 1.5 0 0 1-1.5 1.5h-8A1.5 1.5 0 0 1 8.5 18v-8A1.5 1.5 0 0 1 10 8.5z', 'M15.5 8.5V6A1.5 1.5 0 0 0 14 4.5H6A1.5 1.5 0 0 0 4.5 6v8A1.5 1.5 0 0 0 6 15.5h2.5'],
  share: ['M12 4v11', 'M8 8l4-4 4 4', 'M5 13v5a2 2 0 0 0 2 2h10a2 2 0 0 0 2-2v-5'],
  link: ['M10 14a4 4 0 0 0 5.7 0l3-3a4 4 0 0 0-5.7-5.7l-1 1', 'M14 10a4 4 0 0 0-5.7 0l-3 3a4 4 0 0 0 5.7 5.7l1-1'],
  play: ['M7.5 5.5v13l11-6.5z'],
  plus: ['M12 5v14', 'M5 12h14'],
  crosshair: [circle(12, 12, 8), circle(12, 12, 4), circle(12, 12, 0.8)],
  shirt: [
    'M4 8V5.5A1.5 1.5 0 0 1 5.5 4H8',
    'M16 4h2.5A1.5 1.5 0 0 1 20 5.5V8',
    'M20 16v2.5a1.5 1.5 0 0 1-1.5 1.5H16',
    'M8 20H5.5A1.5 1.5 0 0 1 4 18.5V16',
    circle(12, 9.5, 2.2),
    'M8.5 17c.6-2.2 1.9-3.3 3.5-3.3s2.9 1.1 3.5 3.3',
  ],
  users: [circle(9, 9, 3), 'M3.5 19c.8-3 2.8-4.5 5.5-4.5s4.7 1.5 5.5 4.5', 'M16 6.5a3 3 0 0 1 0 5.5', 'M17.5 14.8c1.6.6 2.6 2 3 4.2'],
  exit: ['M15 5h3a1 1 0 0 1 1 1v12a1 1 0 0 1-1 1h-3', 'M10 8l-4 4 4 4', 'M6 12h10'],
  download: ['M12 4.5v10.5', 'M7.5 10.5L12 15l4.5-4.5', 'M5 19.5h14'],
  info: [circle(12, 12, 8.5), 'M12 11v5', 'M12 8v.01'],
  trophy: ['M8 4.5h8V9a4 4 0 0 1-8 0z', 'M8 6.5H5.5a2.5 2.5 0 0 0 2.7 3.5', 'M16 6.5h2.5a2.5 2.5 0 0 1-2.7 3.5', 'M12 13v4', 'M8.5 19.5h7', 'M10 17h4'],
  kick: [circle(9.5, 8.5, 3.2), 'M3.5 19c.8-3 3-4.6 6-4.6s5.2 1.6 6 4.6', 'M16.5 9.5l4 4', 'M20.5 9.5l-4 4'],
  swap: ['M5 8.5h13', 'M14.5 5l3.5 3.5-3.5 3.5', 'M19 15.5H6', 'M9.5 12L6 15.5 9.5 19'],
  settings: ['M4 7h9', 'M17 7h3', 'M4 17h3', 'M11 17h9', circle(15, 7, 2), circle(9, 17, 2)],
  sound: ['M4.5 9.5h3L12 6v12l-4.5-3.5h-3z', 'M15.5 9.2a4 4 0 0 1 0 5.6', 'M18 6.7a7.5 7.5 0 0 1 0 10.6'],
  vibrate: ['M9.5 4.5h5A1.5 1.5 0 0 1 16 6v12a1.5 1.5 0 0 1-1.5 1.5h-5A1.5 1.5 0 0 1 8 18V6a1.5 1.5 0 0 1 1.5-1.5z', 'M4.5 9v6', 'M19.5 9v6'],
  hand: ['M8 13V6a1.5 1.5 0 0 1 3 0v5.5', 'M11 11V4.5a1.5 1.5 0 0 1 3 0V11', 'M14 11V6.5a1.5 1.5 0 0 1 3 0v7.5a6.5 6.5 0 0 1-6.5 6.5 6 6 0 0 1-5-2.7l-2.2-3.6a1.5 1.5 0 0 1 2.5-1.6L8 15'],
  skeleton: [circle(12, 5, 2.2), 'M12 7.5v7', 'M6.5 10l5.5-1 5.5 1', 'M12 14.5L9 20', 'M12 14.5l3 5.5'],
  chip: ['M8.5 7h7A1.5 1.5 0 0 1 17 8.5v7a1.5 1.5 0 0 1-1.5 1.5h-7A1.5 1.5 0 0 1 7 15.5v-7A1.5 1.5 0 0 1 8.5 7z', 'M10 4v3', 'M14 4v3', 'M10 17v3', 'M14 17v3', 'M4 10h3', 'M4 14h3', 'M17 10h3', 'M17 14h3'],
  addbox: ['M6.5 4.5h11a2 2 0 0 1 2 2v11a2 2 0 0 1-2 2h-11a2 2 0 0 1-2-2v-11a2 2 0 0 1 2-2z', 'M12 8.5v7', 'M8.5 12h7'],
  more: [circle(5.5, 12, 0.7), circle(12, 12, 0.7), circle(18.5, 12, 0.7)],
  phone: ['M8.5 3h7A1.5 1.5 0 0 1 17 4.5v15a1.5 1.5 0 0 1-1.5 1.5h-7A1.5 1.5 0 0 1 7 19.5v-15A1.5 1.5 0 0 1 8.5 3z', 'M11 6h2'],
  timer: [circle(12, 13.5, 7), 'M12 10v3.5l2.2 1.8', 'M10 3.5h4', 'M18 7l1.3-1.3'],
  arrow: ['M5 12h14', 'M13 6l6 6-6 6'],
  chevron: ['M9.5 6l6 6-6 6'],
  offline: ['M4 4l16 16', 'M8.3 15.7a5.3 5.3 0 0 1 6.4-.8', 'M4.8 12.2a10 10 0 0 1 4.7-2.7', 'M13 9.1a10 10 0 0 1 6.2 3.1', 'M12 19.2h.01'],
} as const;

export type IconName = keyof typeof ICONS;

/** Drawn as an area, not as a line. */
export const FILLED_ICONS: ReadonlySet<IconName> = new Set<IconName>(['play']);

/** The match. */
export const HUD_ICONS = {
  reload: ['M19.5 12a7.5 7.5 0 1 1-2.2-5.3', 'M19.5 4.5v4h-4'],
  swap: ['M4 9h13l-3-3', 'M20 15H7l3 3'],
  scope: ['M12 2.5v4', 'M12 17.5v4', 'M2.5 12h4', 'M17.5 12h4', 'M12 4.5a7.5 7.5 0 1 0 0 15a7.5 7.5 0 1 0 0-15'],
  menu: ['M5 7h14', 'M5 12h14', 'M5 17h14'],
  close: ['M6 6l12 12', 'M18 6L6 18'],
  fire: ['M12 1.5v5', 'M12 17.5v5', 'M1.5 12h5', 'M17.5 12h5', 'M12 7a5 5 0 1 0 0 10a5 5 0 1 0 0-10'],
  /** Kill feed "A → B" (drawn in a 16×8 box, see feedArrow()). */
  arrow: ['M1 4h12', 'M10 1l3 3-3 3'],
};

/** The Light Ops brand mark in a 30×30 box, 1.4 stroke; the dot is an area. */
export const LOGO = {
  ring: circle(15, 15, 13.3),
  inner: circle(15, 15, 6.5),
  ticks: 'M15 1.7v5.2M15 23.1v5.2M1.7 15h5.2M23.1 15h5.2',
  dot: circle(15, 15, 1.4),
};
