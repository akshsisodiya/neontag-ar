// The lobby pictures (made by assets/blender/lobby/). They are not in the precache of the service worker: a lobby needs the server
// anyway, and a phone then loads only the characters in its room.

const urls = import.meta.glob<string>('../../assets/lobby/*.webp', { eager: true, query: '?url', import: 'default' });

/** URL of `lobby-0-idle`, `lobby-arena` ... */
export function lobbyPicture(name: string): string {
  return urls[`../../assets/lobby/${name}.webp`] ?? '';
}
