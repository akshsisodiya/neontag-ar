// Made by scripts/fonts/make-fonts.mjs from client/src/ui/icons.ts: do not edit. The letters of the font LightOpsIcons.

/** Of client/src/ui/icons.ts when the font was made (checked in __tests__/fonts.test.ts). */
export const ICON_SOURCE = '28112797b1fdebec';

export const GLYPHS = {
  check: '\ue000',
  close: '\ue001',
  copy: '\ue002',
  share: '\ue003',
  link: '\ue004',
  play: '\ue005',
  plus: '\ue006',
  crosshair: '\ue007',
  shirt: '\ue008',
  users: '\ue009',
  exit: '\ue00a',
  download: '\ue00b',
  info: '\ue00c',
  trophy: '\ue00d',
  kick: '\ue00e',
  swap: '\ue00f',
  settings: '\ue010',
  sound: '\ue011',
  vibrate: '\ue012',
  hand: '\ue013',
  skeleton: '\ue014',
  chip: '\ue015',
  addbox: '\ue016',
  more: '\ue017',
  phone: '\ue018',
  timer: '\ue019',
  arrow: '\ue01a',
  hudReload: '\ue01b',
  hudSwap: '\ue01c',
  hudScope: '\ue01d',
  hudMenu: '\ue01e',
  hudClose: '\ue01f',
  hudFire: '\ue020',
  hudArrow: '\ue021',
  back: '\ue022',
  forward: '\ue023',
  pen: '\ue024',
  offline: '\ue025',
  logoRing: '\ue026',
  logoMark: '\ue027',
} as const;

export type IconName = keyof typeof GLYPHS;
