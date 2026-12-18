# ADR-0002: TypeScript everywhere, no UI framework, Vite, Node + ws
- Status: Accepted
- Date: 2026-12-17
- Decided by: engineering

## Context
The client is a camera-and-canvas game with a 60 fps render loop on phones plus a few simple menu screens.
The server relays small real-time messages. Client and server must agree on a message protocol.

## Decision
- TypeScript (strict) for client, server and shared contracts (`shared/`).
- Client: plain DOM + CSS (no UI framework), Canvas 2D overlay, Vite 8 build.
- Server: Node.js (22) with the `ws` WebSocket library, bundled with esbuild.
- Tests: vitest (unit, node) and Playwright (browser end-to-end).

## Alternatives considered
- React / Vue: re-render machinery adds cost and complexity in a frame loop; the menus are simple.
- Three.js / WebGL: more power than the 2D overlay needs and a larger bundle.
- Socket.IO: an extra protocol layer; plain WebSockets are enough.
- A different server language: shared TypeScript types between client and server outweigh other benefits.

## Consequences
- Small bundles and full control of the render loop; DOM code is written by hand.
- Contracts in `shared/` and `client/src/types.ts` keep modules consistent.
