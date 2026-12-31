// Overview pages: every picture of a scene, and beside it the same moment in the web app.
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';

const data = (file) => `data:image/png;base64,${readFileSync(file).toString('base64')}`;
const escape = (s) => s.replace(/[&<>]/g, (c) => `&#${c.charCodeAt(0)};`);

async function page(browser, file, title, rows) {
  const p = await browser.newPage({ viewport: { width: 1760, height: 400 } });
  const cell = ({ caption, picture }) => `<figure><figcaption>${escape(caption)}</figcaption>${picture ? `<img src="${data(picture)}" style="max-height:560px;object-fit:contain;object-position:left top">` : '<p>no picture of the web app</p>'}</figure>`;
  await p.setContent(`<style>body{margin:16px;background:#2a3034;color:#dde2e5;font:15px sans-serif}div{display:flex;gap:16px;margin:0 0 20px}
    figure{margin:0;width:856px}img{width:100%;display:block}figcaption{margin-bottom:5px}</style><h1>${escape(title)}</h1>
    ${rows.map((r) => `<div>${r.map(cell).join('')}</div>`).join('')}`);
  await p.screenshot({ path: file, fullPage: true });
  await p.close();
}

/** sheet-web.png: native app left, web app right. sheet-<scene>.png: the moments of a scene with more than two pictures. */
export async function writeSheets({ browser, pictures, out, reference }) {
  const large = pictures.filter((p) => p.size === '844x390').sort((a, b) => a.file.localeCompare(b.file));
  const pairs = large.filter((p) => p.web);
  const name = (p) => `${p.scene}${p.shot ? ` · ${p.shot}` : ''}`;
  if (pairs.length > 0) {
    await page(browser, join(out, 'sheet-web.png'), 'Native app (left) and web app (right)', pairs.map((p) => {
      const web = join(reference, p.web);
      return [{ caption: `native: ${name(p)}`, picture: p.file }, { caption: `web: ${p.web}`, picture: existsSync(web) ? web : null }];
    }));
  }
  for (const scene of new Set(large.map((p) => p.scene))) {
    const all = large.filter((p) => p.scene === scene);
    if (all.length < 3) continue;
    const rows = [];
    for (let i = 0; i < all.length; i += 2) rows.push(all.slice(i, i + 2).map((p) => ({ caption: name(p), picture: p.file })));
    await page(browser, join(out, `sheet-${scene}.png`), scene, rows);
  }
}
