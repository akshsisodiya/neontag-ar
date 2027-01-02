// Build-time helpers for the service worker (used by vite.config.ts → serviceWorkerVersion; never bundled into
// the client). SPEC §7.5, ADR-0015, ADR-0022.
//
// A production build stamps three constants into dist/client/sw.js:
// - VERSION: hash of the build output → a fresh app-shell cache per release;
// - MODEL_VERSION: hash of the MediaPipe runtime (WASM + loader) and pose models actually shipped → the model
//   cache is replaced exactly when those bytes change (a tasks-vision upgrade must never pair new JS with an old
//   cached WASM), and survives ordinary releases;
// - PRECACHE: every built JS / CSS file, including the lazily loaded vision worker and main-thread backend, so
//   a page that outlives a deploy can still start AR from its own release's cache; and the bundled web fonts
//   (.woff2, Graphite UI #57) and game sprites (.webp, #66), so the installed app looks the same offline. Not the
//   lobby pictures (ADR-0056): a lobby needs the server anyway, and a phone loads only the characters in its room.

import { createHash } from 'node:crypto';

export interface ShippedFile {
  /** Path relative to the output directory, '/'-separated (e.g. 'mediapipe/wasm/vision_wasm_internal.wasm'). */
  path: string;
  data: Uint8Array;
}

export interface ServiceWorkerStamp {
  version: string;
  modelVersion: string;
  precache: readonly string[];
}

/** Precompressed copies and source maps are never requested by the app itself. */
const SKIP = /\.(map|br|gz)$/;
/** Files with their version in the name never change, so a new one does not make phones load everything else (21 MB) again. */
const VERSIONED = /_v\d+\.tflite$/;
/** Pictures of client/src/assets/lobby/: cached when they are first shown. */
const LOBBY = /(^|\/)lobby-[^/]+\.webp$/;

/** Root-relative URLs of every emitted .js / .css / .woff2 / .webp file (from the bundle's file names), sorted. */
export function precacheUrls(fileNames: readonly string[]): string[] {
  const urls = new Set<string>();
  for (const name of fileNames) {
    if (SKIP.test(name) || LOBBY.test(name) || !/\.(js|css|woff2|webp)$/.test(name)) continue;
    // sw.js is in the public dir, not in the bundle; skip it anyway should that ever change.
    if (name === 'sw.js') continue;
    urls.add(`/${name.replace(/^\/+/, '')}`);
  }
  return [...urls].sort();
}

/**
 * Hash of the shipped vision runtime + models: the tasks-vision package version, then every file's path, size and
 * bytes in path order (precompressed copies and the person detector excluded). 12 hex characters.
 */
export function modelVersion(files: readonly ShippedFile[], runtimeVersion: string): string {
  const hash = createHash('sha256');
  hash.update(`tasks-vision@${runtimeVersion}\n`);
  for (const f of [...files].filter((f) => !SKIP.test(f.path) && !VERSIONED.test(f.path)).sort((a, b) => (a.path < b.path ? -1 : a.path > b.path ? 1 : 0))) {
    hash.update(`${f.path}\n${f.data.byteLength}\n`);
    hash.update(f.data);
  }
  return hash.digest('hex').slice(0, 12);
}

/** Replaces the dev placeholders in sw.js. Throws when one is missing (the build must not ship an unstamped worker). */
export function stampServiceWorker(source: string, stamp: ServiceWorkerStamp): string {
  const replacements: [RegExp, string, string][] = [
    [/const VERSION = '[^']*';/, `const VERSION = '${stamp.version}';`, "const VERSION = '…';"],
    [/const MODEL_VERSION = '[^']*';/, `const MODEL_VERSION = '${stamp.modelVersion}';`, "const MODEL_VERSION = '…';"],
    [/const PRECACHE = \[[^\]]*\];/, `const PRECACHE = ${JSON.stringify(stamp.precache)};`, 'const PRECACHE = [];'],
  ];
  let out = source;
  for (const [re, value, label] of replacements) {
    if (!re.test(out)) throw new Error(`sw.js: "${label}" not found, cannot stamp the build`);
    out = out.replace(re, () => value);
  }
  return out;
}
