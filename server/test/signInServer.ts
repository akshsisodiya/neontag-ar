// The real game server with sign-in switched on against the pretended Apple and Google, accounts in memory. For trying out and for E2E tests:
//
//   npm run signin:test-server                       http://localhost:8787, serves dist/client
//   PORT=8798 npm run signin:test-server
//   AUTH_PUBLIC_ORIGIN=https://localhost:5173 npm run signin:test-server -- --dev      behind the Vite dev server
//
// A variable that is set already wins (DATABASE_URL=postgres://... for a real database). Not in the server's bundle, never for production.

import { DEFAULT_PORT } from '../config';
import { startFakeProviders } from './fakeProviders';

const fakes = await startFakeProviders({ port: Number(process.env.FAKE_PROVIDERS_PORT ?? 0) });
for (const [name, value] of Object.entries(fakes.env(`http://localhost:${process.env.PORT || DEFAULT_PORT}`))) process.env[name] ??= value;
console.log(`Pretended Apple and Google: ${fakes.url}`);
console.log(`Sign-in works at ${process.env.AUTH_PUBLIC_ORIGIN} only.`);
await import('../index');
