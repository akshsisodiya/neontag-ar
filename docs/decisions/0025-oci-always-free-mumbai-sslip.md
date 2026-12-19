# ADR-0025: Host on Oracle Cloud Always Free in Mumbai, served at an sslip.io hostname of a reserved IP
- Status: Superseded by ADR-0026 (Oracle had no free capacity in Mumbai; `deploy/oci/` kept as an alternative)
- Date: 2026-12-18
- Decided by: product owner (D2 hosting, D3 region, D4 domain; issues #14, #15, #16); engineering (how)
- Supersedes: ADR-0012 (hosting and deployment, proposed)

## Context
ADR-0012 listed the hosting options and waited for three owner decisions. The requirements are unchanged:
trusted HTTPS (camera, service worker, install), WebSockets, exactly one server instance (rooms in memory,
ADR-0006), `GET /healthz`, ~10 MB first download per phone. The development sandbox cannot reach OCI APIs and
must not hold the owner's OCI keys, so the deployment is prepared as code and applied by the owner (issue #19).

## Decision
Owner decisions (2026-12-18):
- **D2 hosting**: Oracle Cloud Infrastructure (OCI) **Always Free**.
- **D3 region**: **India West (Mumbai), `ap-mumbai-1`**, which must be the tenancy's home region (Always Free
  resources exist only there).
- **D4 domain**: the free **sslip.io** hostname of a **reserved public IP**: `https://<a-b-c-d>.sslip.io`
  (dashes form, e.g. `203-0-113-7.sslip.io` resolves to 203.0.113.7). No domain to buy, no DNS to manage.

Architecture (engineering), all in `deploy/oci/`, runbook in `docs/deployment.md`:
- **Terraform stack** (`terraform/`), usable from OCI Cloud Shell and as a Resource Manager stack
  (`schema.yaml` gives the form): VCN, public subnet, internet gateway, route table, security list (TCP 80/443
  and UDP 443 from anywhere, TCP 22 only from `admin_cidr`), one `VM.Standard.A1.Flex` (1 OCPU / 6 GB, Ubuntu
  24.04 aarch64, newest image looked up per shape, 50 GB boot volume) and a **reserved public IP** attached to
  the VM's primary private IP. No credentials or state in the repository.
- **How the VM learns its hostname without a dependency cycle**: the VM is created without a public IP;
  Terraform then attaches the reserved IP (it needs the VM's private IP, so the IP cannot be passed into the
  VM's `user_data` without a cycle). cloud-init waits until the VM can reach the internet (only possible once
  the reserved IP is attached), asks three IP echo services for its public IPv4 (answers must agree) and writes
  `SITE_ADDRESS=<a-b-c-d>.sslip.io` to `/etc/neontag/env`. A `site_address` variable overrides it (custom
  domain later). Replacing the VM moves the reserved IP to the new VM, so the hostname stays.
- **cloud-init** (`cloud-init.yaml`): swap file, daily unattended security upgrades including Docker's apt
  repository (reboot at 03:00 IST only when an update needs it; Docker runs with live-restore), TCP 80/443 +
  UDP 443 opened in Oracle's in-VM iptables rules (persisted in `/etc/iptables/rules.v4`; Docker-published
  ports traverse FORWARD, where Docker inserts its own rules ahead of Oracle's REJECT, and a reload of
  `rules.v4` by netfilter-persistent restarts Docker to put them back), Docker Engine + compose plugin from
  Docker's apt repository, the public repository cloned to `/opt/neontag` and moved to the stack's `git_ref`
  (so a branch can be deployed before its pull request is merged), first deploy (skipped on a VM with less
  than 1.5 GB of memory, where the owner loads an image built elsewhere), `neontag.service` to start the
  current release at boot, `neontag-refresh.timer` to update the Caddy image weekly. apt waits for the dpkg
  lock (apt-daily often runs during first boot).
- **Build on the VM, no registry**: `deploy.sh` builds `neontag-ar:<12-char commit>` from `git archive` of the
  commit on the VM itself (native arm64, no QEMU), so there is no registry account, no credentials and no
  CI-to-cloud secret. `deploy.sh rollback` goes back one release; a deploy that does not become healthy rolls
  back automatically; the last three releases' images are kept (rollback reaches two releases back), and an
  image that arrived after the current release's (built or loaded, not deployed yet) is never pruned. A plain
  `deploy` follows `GIT_REF`; when that branch no longer exists (merged and deleted) it warns and deploys `main`.
- **Caddy** (official image) in front of the game container (`compose.yaml`, `caddy/Caddyfile`): automatic
  HTTPS from Let's Encrypt, HTTP/3, WebSocket proxying, HSTS, `X-Forwarded-For` set to the real client (ready
  for `TRUST_PROXY`, #3). With the optional `acme_email`, Caddy's default issuers become Let's Encrypt and then
  ZeroSSL, a fallback in case Let's Encrypt refuses the shared sslip.io domain. The game container has no
  published port, no internet access, a read-only root filesystem and no capabilities. The `caddy:2` image is
  pulled again on every deploy and weekly, so the internet-facing proxy gets security fixes. The VM's legacy
  (unauthenticated) instance metadata endpoints are turned off.
- The account is upgraded to **Pay-As-You-Go** (Always Free resources stay free; a budget alert is set) so
  Oracle does not reclaim the idle VM.

## Alternatives considered
- **Render / Fly.io / Railway** (ADR-0012): simpler, but cost money for an always-on instance; the owner chose $0.
- **Custom domain**: a stable name independent of the provider, but costs money and DNS work; possible later
  through `site_address` (at the price below).
- **Platform hostnames / Cloudflare quick tunnel**: not available on a plain VM / URL changes on every restart.
- **Passing the reserved IP into cloud-init**: needs the IP before the VM exists; creating an unattached
  reserved IP first and attaching it after the VM exists means one resource changing twice (two applies or an
  extra script step). An IP echo at boot is simple and also works after the VM is replaced.
- **Instance metadata for the public IP**: OCI's instance metadata service reports only private addresses;
  querying the OCI API from the VM would need instance principals (dynamic group + policy).
- **Registry (OCIR / GHCR) + CI-built arm64 images**: faster deploys, but needs registry credentials and an
  arm64 build in CI (QEMU or arm runners). Building on the 1-OCPU VM takes a few minutes, acceptable for a POC.
  CI can later call `deploy.sh` over SSH.
- **Free load balancer** for TLS: capped at 10 Mbps, too slow for ~10 MB first loads.
- **Caddy with host networking**: avoids Docker's FORWARD path, but then the game must publish a port on the
  host; bridge networking with an internal network keeps the game reachable only from Caddy.

## Consequences
- $0 hosting with no domain to buy; the owner manages one VM (runbook in `docs/deployment.md`).
- **The installed PWA is tied to the hostname, which is tied to the reserved IP.** Keep the reserved IP (do not
  destroy the stack) while testers use the app. Moving to a custom domain later means a new origin: players
  reinstall the app (and lose its local storage). Decide before sharing install links widely.
- sslip.io is a third-party DNS service: if it is down, new visitors cannot resolve the name (installed apps
  still need DNS to reach `/ws`). sslip.io is not on the Public Suffix List, so certificates for all sslip.io
  names share Let's Encrypt's per-domain limits (raised for sslip.io); the ZeroSSL fallback needs `acme_email`.
- Behind Caddy every connection comes from Caddy's address, so per-IP limits remain impossible until
  `TRUST_PROXY` (#3) reads `X-Forwarded-For`.
- A deploy, a rollback, a reboot for a kernel update or a VM restart ends running matches (rooms in memory).
- Always Free A1 capacity in Mumbai can be exhausted ("Out of capacity"): the runbook covers retries and the
  E2.1.Micro fallback (too small to build the image itself; the image is then built elsewhere and loaded).
  Switching between the Arm and the x86 shape rebuilds the VM (Terraform replaces it; OCI cannot change a VM's
  CPU architecture in place).
- The weekly Caddy update ends running matches when a new Caddy image is out (Caddy is recreated; scheduled at
  night, India time). Docker updates do not (live-restore keeps the containers running).
- ADR-0012 is superseded; `render.yaml` stays for ad-hoc tests and as an alternative.
