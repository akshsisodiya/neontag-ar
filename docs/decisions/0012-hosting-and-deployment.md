# ADR-0012: Hosting and deployment
- Status: Proposed — waiting for decisions D2 (hosting), D3 (region), D4 (domain) in `docs/STATUS.md`
- Date: 2026-12-18
- Decided by: product owner (pending)

## Context
Requirements: trusted HTTPS (camera, service worker, install), WebSocket support, exactly one server
instance (rooms in memory, ADR-0006), a health check at `/healthz`, ~10 MB first download per phone (then
cached). Server CPU and memory needs are small: phones do the AR work.

## Options
| Option | Cost (researched 2026-12-18) | Notes |
|---|---|---|
| Laptop + Cloudflare quick tunnel | Free, no account | Ad-hoc phone tests; link dies with the laptop |
| Render, Starter instance | ~$7/month | Managed, auto-deploy from GitHub, `render.yaml` + Dockerfile provided |
| Render, free instance | $0 | Sleeps after 15 min idle (~1 min to wake); restarts wipe rooms; Render: not for production |
| Fly.io | ~$2.19/month smallest machine (base regions) | No free tier; card required; more setup |
| Railway Hobby | $5/month incl. $5 usage | Metered |
| Oracle Cloud Always Free VM + Caddy | $0 (domain extra) | Most setup; owner manages a VM; details below |

Prices come mostly from third-party write-ups and provider pages; re-check before committing.

## Oracle Cloud (OCI) shape, if chosen
Arm VM (A1 Flex, 1 OCPU / 6 GB, Ubuntu) running the game container and Caddy (automatic Let's Encrypt
HTTPS); VCN with public subnet, internet gateway, route table, security list (80/443 open, 22 from the
owner's IP); optional reserved public IP; a domain pointing at the VM; optional Resource Manager (Terraform),
Cloud Shell, Container Registry, Monitoring + Notifications. Not needed: load balancer (free one is capped at
10 Mbps), Functions / API Gateway, Kubernetes. See `docs/deployment.md` for gotchas.

## Access constraint
The development sandbox cannot reach OCI APIs (network policy), and OCI signs every API request with the
owner's private key, which would have to live inside the sandbox. Therefore deployments are prepared as code
and applied by the owner (OCI Cloud Shell or Resource Manager); later updates deploy from GitHub Actions with
secrets stored in GitHub.

## Proposed decision
Render Starter for the least effort, or Oracle Cloud Always Free (Pay-As-You-Go account to avoid idle
reclamation) for $0 hosting with more setup. Either way: one instance, region near the testers, and a custom
domain chosen before install links are shared widely.
