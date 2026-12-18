# Deployment

- Status: **plan** (ADR-0012 proposed). Waiting for decisions D2 hosting, D3 region, D4 domain in
  `docs/STATUS.md`. A click-by-click runbook will be added here once the platform is chosen.
- How to run locally and test on phones: see the README ("Testing on phones").

## What is being deployed
- One Node.js process (`node dist/server/index.mjs`) serves the built PWA (`dist/client`) and the game
  WebSocket at `/ws` on the same port (default 8787). Configuration: `PORT`, `HOST`, `STATIC_DIR`,
  `HTTPS=1` / `--https`, `TLS_CERT`, `TLS_KEY` (see `node dist/server/index.mjs --help`).
- Rooms are kept in memory → run **exactly one instance**; restarts end all matches.
- Needs: trusted HTTPS in front (camera, service worker, install), WebSocket support, health check
  `GET /healthz` (JSON, no-store).
- Load: phones do the AR work; the server relays small messages. First visit downloads ~10 MB per phone
  (pose model + compressed WASM + app), then the service worker caches it — 100 testers ≈ 1 GB.

## Options
| Option | Cost (researched 2026-12-18) | Good for |
|---|---|---|
| Laptop + Cloudflare quick tunnel (`cloudflared tunnel --url http://localhost:8787`) | Free | Ad-hoc phone tests |
| **Render Starter** (Docker, `render.yaml`) | ~$7/month | Least effort; always on; auto-deploy from GitHub |
| Render free | $0 | Quick check only: sleeps after 15 min idle, ~1 min to wake, restarts wipe rooms |
| Fly.io | ~$2.19/month smallest machine in base regions | Cheap always-on; no free tier; more setup |
| **Oracle Cloud (OCI) Always Free VM** | $0 (+ domain) | Free hosting; owner manages a VM |
Prices mostly from third-party write-ups and provider pages: re-check before committing.

## Oracle Cloud (OCI) setup, if chosen
### Services
| Service | Purpose | Needed |
|---|---|---|
| Compute: VM.Standard.A1.Flex (Arm) 1 OCPU / 6 GB, Ubuntu | Runs the game container + Caddy | Yes (Always Free) |
| Boot volume ~50 GB | OS + images | Yes (Always Free: 200 GB total) |
| VCN: public subnet, internet gateway, route table | Lets phones reach the VM | Yes |
| Security list / NSG: TCP 80 + 443 from anywhere, 22 from the owner's IP | Firewall | Yes |
| Domain + DNS A record (owner's DNS provider or OCI DNS) | Trusted HTTPS certificate (Let's Encrypt via Caddy) | Yes |
| Reserved public IP | Keeps the address when the VM is rebuilt | Optional |
| Resource Manager (managed Terraform) / Cloud Shell | Create everything from code with one Apply / run commands already signed in | Optional, recommended |
| Container Registry (OCIR) | Store images built by CI (or use GitHub's registry) | Optional |
| Monitoring + Notifications | Email alert when the VM or `/healthz` is down | Optional |
| Object Storage (Always Free 20 GB) | Database backups (phase 2) | Optional |
Not needed: load balancer (the free one is capped at 10 Mbps — too slow for ~10 MB first loads), Functions /
API Gateway (no long-lived WebSockets), Kubernetes (overkill).

### Gotchas
- **Idle reclamation**: Oracle may reclaim Always Free VMs whose CPU and network (and memory on A1) stay under
  20% over 7 days — a game server idles most of the time. Upgrade the account to Pay-As-You-Go (Always Free
  resources stay free).
- **A1 capacity / allowance**: "out of capacity" errors are common in busy regions; reports say the Always
  Free A1 allowance was cut to 2 OCPU / 12 GB in 2026 (enough here). Fallback: VM.Standard.E2.1.Micro (1 GB
  RAM) with the image built elsewhere.
- **Home region**: Always Free resources exist only in the home region chosen at sign-up.
- **Two firewalls**: Oracle's Ubuntu images also block ports with iptables inside the VM — open 80/443 there
  too (the setup script will).
- **Arm64**: build the Docker image for `linux/arm64` (fine: the server is plain Node.js; AR runs in the
  phone's browser).

### Access from the development sandbox
The sandbox cannot reach OCI APIs (network policy), and OCI requires each API request to be signed with the
owner's private key, which would then have to live inside the sandbox. So the plan is:
1. Engineering writes `deploy/oci/`: Terraform stack (VCN, subnet, gateway, security list, reserved IP, VM),
   cloud-init (Docker, firewall rules, unattended security updates, game + Caddy), and a GitHub Actions
   workflow (build arm64 image → push → deploy over SSH).
2. The owner applies it from OCI Cloud Shell (`terraform apply`) or uploads the stack to Resource Manager and
   clicks Apply, then adds one DNS record.
3. Updates deploy automatically from GitHub Actions using secrets stored in GitHub (SSH deploy key, host).

## Hardening checklist before a public link (task list)
- [ ] Code in a GitHub repository (decision D1).
- [ ] CI: typecheck + unit tests + build on every push; Playwright E2E on pull requests; deploy only after
      checks pass.
- [ ] Real client IP behind the proxy (`TRUST_PROXY` → `X-Forwarded-For` / platform header); per-IP limits on
      WebSocket connections and failed room-code joins (today the join-failure limit is per connection).
- [ ] Optional `ALLOWED_ORIGINS` check on the WebSocket upgrade (mandatory once cookies are used, phase 2).
- [ ] Pin SHA-256 checksums of the pose models downloaded at build time.
- [ ] On shutdown (deploy/restart) tell connected clients "server updating" so they show a clear message.
- [ ] Service-worker updates apply between matches, not during one; bump `VERSION` in `sw.js` per release.
- [ ] Slim runtime image (production dependencies only, no install scripts).
- [ ] Monitoring: platform logs + uptime check on `/healthz`.
- [ ] Runbook in this file for the chosen platform.
