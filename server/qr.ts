// Renders a QR code for the terminal (startup banner) so a phone can open the LAN URL by scanning it.

import qrcode from 'qrcode-generator';

/**
 * QR code as text using upper-half blocks: each character cell shows two module rows, coloured with
 * ANSI foreground/background so it scans correctly on dark and light terminal themes alike.
 */
export function renderTerminalQr(text: string, opts: { quietZone?: number } = {}): string {
  const qr = qrcode(0, 'M');
  qr.addData(text);
  qr.make();
  const quiet = opts.quietZone ?? 2;
  const size = qr.getModuleCount();
  const total = size + quiet * 2;
  const dark = (r: number, c: number): boolean => {
    const rr = r - quiet;
    const cc = c - quiet;
    return rr >= 0 && cc >= 0 && rr < size && cc < size && qr.isDark(rr, cc);
  };
  const FG_WHITE = '\x1b[97m';
  const FG_BLACK = '\x1b[30m';
  const BG_WHITE = '\x1b[107m';
  const BG_BLACK = '\x1b[40m';
  const RESET = '\x1b[0m';
  const lines: string[] = [];
  for (let r = 0; r < total; r += 2) {
    let line = '';
    for (let c = 0; c < total; c++) {
      const top = dark(r, c);
      const bottom = r + 1 < total ? dark(r + 1, c) : false;
      line += `${top ? FG_BLACK : FG_WHITE}${bottom ? BG_BLACK : BG_WHITE}\u2580`;
    }
    lines.push(line + RESET);
  }
  return lines.join('\n');
}
