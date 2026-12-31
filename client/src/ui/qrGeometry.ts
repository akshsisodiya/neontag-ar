// QR code of the room invite link as one path (qrcode-generator does the encoding). No DOM: the native app draws it too.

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
