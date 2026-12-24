// npm run motion:example -- <folder> [follow|independent|wrists] [recordings] [minutes] [seed]
// Writes made-up recordings (generate.ts) to try the evaluation without phones. They say nothing about real phones.

import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { generate } from './generate';

const [dir, hands = 'follow', count = '4', minutes = '10', seed = '1'] = process.argv.slice(2);
if (!dir || (hands !== 'follow' && hands !== 'independent' && hands !== 'wrists')) {
  console.error('Usage: npm run motion:example -- <folder> [follow|independent|wrists] [recordings] [minutes] [seed]');
  process.exit(2);
}
mkdirSync(dir, { recursive: true });
for (let i = 0; i < Number(count); i++) {
  const file = join(dir, `made-up-${hands}-${i + 1}.json`);
  writeFileSync(file, JSON.stringify(generate({ seed: Number(seed) + i, minutes: Number(minutes), hands })));
  console.log(file);
}
