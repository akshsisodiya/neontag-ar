# ADR-0026: Host on Render's free plan in Singapore, at an onrender.com address
- Status: Accepted
- Date: 2026-12-19
- Decided by: product owner (D2 hosting, D3 region, D4 domain, changed); engineering (region, how)
- Supersedes: ADR-0025 (Oracle Cloud Always Free in Mumbai)

## Context
ADR-0025 chose Oracle Cloud Always Free. The first `terraform apply` failed with "Out of capacity": Oracle had
no free Arm VMs in Mumbai, which is common and can last days. The owner chose to host elsewhere and picked
Render's free plan (compared in ADR-0012). The requirements are unchanged: trusted HTTPS, WebSockets, exactly
one instance (rooms in memory), `/healthz`.

## Decision
- **D2 hosting: Render, free plan**, one Docker web service created from `render.yaml` (Blueprint), built from
  the repository's `Dockerfile`, health check `/healthz`, automatic deploy on every push to `main`.
- **D3 region: Singapore** (`region: singapore`), the closest Render region to India (Render offers Oregon,
  Ohio, Virginia, Frankfurt, Singapore).
- **D4 domain: the service's `https://<name>.onrender.com` address** (`neontag-ar.onrender.com` if the name
  is free).
- `deploy/oci/` stays in the repository, unchanged, as a tested alternative ($0 and always on once Oracle has
  capacity; runbook kept in `docs/deployment.md`).

## Alternatives considered
- **Keep retrying Oracle** (Pay-As-You-Go upgrade, repeated applies): $0 and always on, but no server until
  capacity appears.
- **Oracle's x86 E2.1.Micro**: available, but 1 GB is too little to build the image on the VM; every update
  would be built on the owner's computer.
- **Render Starter (~$7/month)** or **Fly.io (~$2/month)**: always on; not wanted yet. Starter is one line
  (`plan: starter`) away and keeps the URL.
- **Google Cloud e2-micro**: free only in US regions (far from India) and 1 GB.

## Consequences
- Free web services (per Render's documentation, 2026-12): 512 MB RAM, 0.1 CPU, 750 free instance hours per
  workspace per month (enough for one service), spin down after 15 minutes without inbound traffic; the next
  request wakes the service in about 30–60 s. A sleep, deploy or restart ends all running matches (rooms are
  in memory); players then create a new room. Not verified here: whether an open WebSocket alone keeps the
  service awake (matches send messages continuously, so active play does).
- The phone keeps the app itself in its service-worker cache, so after a wake-up only the game connection
  waits; the client reconnects with back-off on its own.
- Render terminates TLS and proxies WebSockets; behind it every client appears with Render's proxy address
  until `TRUST_PROXY` (#3) reads `X-Forwarded-For`.
- The installed app is tied to the onrender.com address: moving to Oracle or a custom domain later means
  players reinstall. A custom domain on Render (paid domain, free to attach) would avoid that.
- Builds run on Render from GitHub, so the development sandbox needs no access to Render; the owner connects
  the repository once. `render.com` is not reachable from the sandbox, so Render's documentation was checked
  through Render's own repositories on GitHub (render-oss/skills, render-oss/sdk).
