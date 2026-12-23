// Draws a QR-like placeholder (finder patterns + deterministic noise) into every <svg data-qr>.
for (const svg of document.querySelectorAll('svg[data-qr]')) {
  const n = 25, ns = 'http://www.w3.org/2000/svg'; let s = 7;
  const rnd = () => ((s = (s * 16807) % 2147483647) / 2147483647);
  svg.setAttribute('viewBox', `-2 -2 ${n + 4} ${n + 4}`);
  const finder = (x, y) => (r, c) => r >= y && r < y + 7 && c >= x && c < x + 7;
  const fs = [finder(0, 0), finder(n - 7, 0), finder(0, n - 7)];
  let d = '';
  for (let r = 0; r < n; r++) for (let c = 0; c < n; c++) {
    const f = fs.find((g) => g(r, c));
    let on;
    if (f) { const lr = r % (n - 7) === r ? r : r - (n - 7), lc = c % (n - 7) === c ? c : c - (n - 7);
      const a = Math.max(Math.abs((r < 7 ? r : r - (n - 7)) - 3), Math.abs((c < 7 ? c : c - (n - 7)) - 3)); on = a !== 2; void lr; void lc; }
    else if ((r === 7 || c === 7 || r === n - 8 || c === n - 8) && (r < 8 || c < 8) && !(r >= 8 && c >= n - 8) ) on = false;
    else on = rnd() > 0.52;
    if (on) d += `M${c} ${r}h1v1h-1z`;
  }
  const p = document.createElementNS(ns, 'path'); p.setAttribute('d', d); p.setAttribute('fill', '#0D0F11'); svg.appendChild(p);
}
