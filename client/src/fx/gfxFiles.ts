// What the match graphics need from the browser: canvases, and the files behind the sprites of gfx.ts. These are collected
// by glob, so adding an asset never touches this file.
// Vite and the browser are needed here; the native app has its own list (mobile/src/draw/pictures.ts, ADR-0055).

import type { CanvasFactory } from './canvas';
import type { GfxLoader, GfxManifest } from './gfx';
import { GfxStore } from './gfx';

export const browserCanvas: CanvasFactory = (width, height) => {
  const c = document.createElement('canvas');
  c.width = Math.max(1, Math.ceil(width));
  c.height = Math.max(1, Math.ceil(height));
  return c;
};

function fileName(path: string): string {
  return path.slice(path.lastIndexOf('/') + 1);
}

const manifests = new Map<string, GfxManifest>();
for (const m of Object.values(import.meta.glob<GfxManifest>('../assets/gfx/*.json', { eager: true, import: 'default' }))) manifests.set(m.id, m);

const urls = new Map<string, string>();
for (const [path, url] of Object.entries(import.meta.glob<string>('../assets/gfx/*.webp', { eager: true, query: '?url', import: 'default' }))) urls.set(fileName(path), url);

/** Every rendered asset by id. */
export const GFX_MANIFESTS: ReadonlyMap<string, GfxManifest> = manifests;
/** Hashed URL per image file name. */
export const GFX_URLS: ReadonlyMap<string, string> = urls;

const FETCH_TIMEOUT_MS = 30_000;

/** Fetches and decodes off the main thread; falls back to an <img> where createImageBitmap is missing. */
export const loadGfxImage: GfxLoader = async (url) => {
  if (typeof createImageBitmap === 'function') {
    // A request that never ends would count as loading for ever; as a failure it is tried again.
    const res = await fetch(url, { signal: AbortSignal.timeout?.(FETCH_TIMEOUT_MS) });
    if (!res.ok) throw new Error(`${url}: HTTP ${res.status}`);
    return createImageBitmap(await res.blob());
  }
  const img = new Image();
  img.src = url;
  await img.decode();
  return img;
};

/** The app's sprites. main.ts starts loading them once the first screen is up. */
export const gfx = new GfxStore(GFX_MANIFESTS, GFX_URLS, loadGfxImage);
