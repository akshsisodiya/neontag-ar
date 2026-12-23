import { existsSync, readdirSync } from 'node:fs';
import { join } from 'node:path';

/** Path of a program of the newest installed Android build tools. */
export function buildTool(name, home = process.env.ANDROID_HOME) {
  if (!home) throw new Error('ANDROID_HOME is not set');
  const root = join(home, 'build-tools');
  const versions = (existsSync(root) ? readdirSync(root) : [])
    .filter((v) => /^\d+(\.\d+)*$/.test(v) && existsSync(join(root, v, name)))
    .sort((a, b) => a.localeCompare(b, 'en', { numeric: true }));
  if (versions.length === 0) throw new Error(`No Android build tools with ${name} in ${root}`);
  return join(root, versions.at(-1), name);
}
