// Checks on a running server that it tells clients apart and that a client cannot fake its address (ADR-0046):
//
//   npm run check:client-address -- https://neontag-ar.onrender.com
//
// It asks /healthz?client a few times, also with forged headers. The answers hold a short random name of the caller's address
// group, never an address, so the output can be shown to anybody. Behind an HTTP proxy: NODE_USE_ENV_PROXY=1.
import { pathToFileURL } from 'node:url';

/** Documentation addresses (RFC 5737): they belong to nobody. */
const FORGED = '203.0.113.77';
const HEADERS = ['CF-Connecting-IP', 'X-Forwarded-For', 'True-Client-IP', 'X-Real-IP', 'Forwarded'];

/** { ok: true = fine, false = change something, null = cannot tell; lines } */
export async function check(base, fetchImpl = fetch) {
  const url = new URL('/healthz?client', base).href;
  const lines = [];
  const ask = async (headers = {}) => {
    const res = await fetchImpl(url, { headers, redirect: 'manual', signal: AbortSignal.timeout(90_000) });
    if (!res.ok) return { refused: res.status };
    return (await res.json()).client ?? null;
  };
  const done = (ok, line) => ({ ok, lines: [...lines, line] });

  const first = await ask();
  if (first?.refused) return done(null, `The server answered ${first.refused}.`);
  if (!first) return done(null, 'This server is too old for the check (no "client" in /healthz?client).');
  lines.push(`This device: group ${first.group ?? 'none'}, from ${first.source}`);
  if (first.group === null) return done(false, 'The server does not know client addresses. Nobody is locked out, but the limits per address are off.');

  let forged = false;
  for (const name of HEADERS) {
    const value = name === 'Forwarded' ? `for=${FORGED}` : FORGED;
    const got = await ask({ [name]: value });
    // Only a 4xx is a refusal of the header. 5xx (an instance is changing) and 429 say nothing about it.
    if (got?.refused === 429 || got?.refused >= 500) {
      return done(null, `Could not test forged ${name}: the server answered ${got.refused}. Run the check again.`);
    }
    const refused = got?.refused !== undefined;
    const same = !refused && got?.group === first.group;
    if (!refused && !same) forged = true;
    lines.push(`Forged ${name}: ${refused ? `refused on the way (${got.refused})` : same ? 'no effect' : 'CHANGED THE GROUP'}`);
  }
  const again = await ask();
  if (again?.group !== first.group) return done(null, 'This device changed its own address meanwhile (or the server restarted). Run the check again.');
  if (forged) return done(false, 'A client can fake its address: the limits per address do not hold. Check TRUST_PROXY and CLIENT_IP_HEADER.');
  return done(true, 'Good. Last step: open the address below on a phone with mobile data. "group" has to be different there.\n' + url);
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const base = process.argv[2];
  if (!base) {
    console.error('Usage: npm run check:client-address -- https://your-server');
    process.exit(2);
  }
  const { ok, lines } = await check(base);
  console.log(lines.join('\n'));
  process.exitCode = ok === true ? 0 : ok === false ? 1 : 2;
}
