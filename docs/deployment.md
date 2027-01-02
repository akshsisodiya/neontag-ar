# Deployment

The game is called Light Ops. The Render service, its address and the names in `deploy/oci/` keep the old name `neontag` (ADR-0045).

- Status: **platform chosen — Render, free plan, Singapore**, at `https://<name>.onrender.com` (decisions
  D2/D3/D4, [ADR-0026](decisions/0026-render-free-singapore.md), which supersedes ADR-0025). Config:
  [`render.yaml`](../render.yaml). The owner connects it once: [Render runbook](#render-runbook).
- Alternative, built and validated but not used (Oracle had no free capacity): Oracle Cloud Always Free in
  Mumbai ([ADR-0025](decisions/0025-oci-always-free-mumbai-sslip.md), [`deploy/oci/`](../deploy/oci),
  [Oracle runbook](#runbook-oracle-cloud-alternative)).
- The Android app is released as an APK after each deploy that brings something new: [`docs/release.md`](release.md).
- How to run locally and test on phones without a server: see the README ("Testing on phones").

## What is being deployed
- One Node.js process (`node dist/server/index.mjs`) serves the built PWA (`dist/client`) and the game
  WebSocket at `/ws` on the same port (default 8787). Configuration: `PORT`, `HOST`, `STATIC_DIR`,
  `HTTPS=1` / `--https`, `TLS_CERT`, `TLS_KEY`, `TRUST_PROXY`, `CLIENT_IP_HEADER` ([below](#client-addresses-behind-a-proxy)) (see `node dist/server/index.mjs --help`).
  **Never set `NEONTAG_TEST_HOOKS`** in production (Render, Oracle Cloud): it enables the E2E-only bonus
  overrides `BONUS_FIRST_MS`, `BONUS_INTERVAL_MS` and `BONUS_FORCE_REWARD` (ADR-0034); the server logs a warning
  at startup when it is set.
- Rooms are kept in memory → run **exactly one instance**; restarts end all matches.
- Needs: trusted HTTPS in front (camera, service worker, install), WebSocket support, health check
  `GET /healthz` (JSON, no-store). Its `commit` comes from `RENDER_GIT_COMMIT`, which Render sets itself (`null` elsewhere); the Android
  release waits for it (ADR-0042).
- Load: phones do the AR work; the server relays small messages. First visit downloads ~15 MB per phone
  (pose model + person detector + compressed WASM + app), then the service worker caches it — 100 testers ≈ 1.5 GB.

### Client addresses behind a proxy
Limits per address (ADR-0046) need the player's address, not the proxy's. `render.yaml` and `deploy/oci/compose.yaml` set it:

| Hosting | `TRUST_PROXY` | `CLIENT_IP_HEADER` |
|---|---|---|
| Render (Cloudflare in front) | `1` | `cf-connecting-ip` |
| Oracle Cloud (Caddy in front) | `1` | — |
| Cloudflare quick tunnel to a laptop | `private` | `cf-connecting-ip` |
| Fly.io (from its documentation, not tried) | `1` | `fly-client-ip` |
| No proxy, `npm run lan`, `npm run dev` | — | — |

A wrong or missing value does not lock players out: an address that is not clearly a player's is not limited. Never set `CLIENT_IP_HEADER` to a header that the
proxy does not write itself: players could then fake their address.

**Check a live server** (after the first deploy with these settings, and after every change of the hosting):
1. `npm run check:client-address -- https://neontag-ar.onrender.com` (in a Claude Code cloud session put `NODE_USE_ENV_PROXY=1` in front). It has to end with "Good".
2. Open `https://neontag-ar.onrender.com/healthz?client` on two phones, one on Wi-Fi and one on mobile data. The eight characters after `group` have to be different. They are
   not an address and change with every restart, so a screenshot is safe.

If the script says that the server does not know client addresses: Render → service `neontag-ar` → **Environment**. `TRUST_PROXY` = `1` and
`CLIENT_IP_HEADER` = `cf-connecting-ip` have to be there. If not, add both and press **Save, rebuild, and deploy**.

## Render runbook
About 10 minutes, then 5–10 minutes for the first build. Render's menus change from time to time: if a label
differs, look for the closest match.

### 1. Create the Render account (once)
Open https://dashboard.render.com/register and sign up **with GitHub** (simplest: Render can then see the
repository). The free plan needs no payment card.

### 2. Create the service from the Blueprint
1. Dashboard → **New** → **Blueprint**.
2. Connect GitHub if asked, and give Render access to the repository `akshsisodiya/neontag-ar` (all
   repositories, or only this one).
3. Pick `akshsisodiya/neontag-ar`, branch **main**. Render reads `render.yaml` and shows one web service,
   `neontag-ar` (Docker, **Free**, **Singapore**). Give the Blueprint a name (e.g. `neontag`) → **Apply** /
   **Deploy Blueprint**.
4. Open the service → **Logs** (or **Events**): the first build installs, downloads the pose models, builds
   the app and starts the server (5–10 min). It is live when the log shows the server listening and the
   status turns **Live**.
5. The address is at the top of the service page: `https://neontag-ar.onrender.com` (or with a suffix if the
   name was taken). **This address is what players install**: keep the service (do not delete it), or the
   installed app breaks.

### 3. Check it works
1. `https://<name>.onrender.com/healthz` shows `{"ok":true,...}`, with the running git commit in `commit`.
2. On a phone: open the address in **Chrome** (Android) or **Safari** (iPhone), allow the camera, play a
   practice round, then **Install app** / **Add to Home Screen**.
3. With two phones: create a room on one, join it with the code on the other.

### 4. Living with the free plan
- **Sleep**: after 15 minutes without visitors the service sleeps. The next visit wakes it in about 30–60 s:
  the app opens at once from the phone's cache, and it connects as soon as the server is up. Open the address
  a minute before a play session.
- **Matches end** on every sleep, deploy or restart (rooms are in memory). At a deploy the app says that the server is updating; players create a new room.
- **Updates**: every push or merge to `main` redeploys automatically (and ends running matches). To deploy by
  hand: service → **Manual Deploy** → **Deploy latest commit**.
- **Rollback**: service → **Events** → pick an earlier successful deploy → **Rollback**. A rollback is just
  another deploy (the Android app stays as it is: `docs/release.md`, "Taking a release back"): players get it through "Update available", like any release. A release that crashes before the
  app starts cannot show that prompt; the boot-rescue script in `index.html` (ADR-0032) then switches to the newer
  deploy by itself at the player's next open (a few seconds on the splash screen). Players whose page is still
  open on the broken build reload or reopen the app once.
- **Logs**: service → **Logs**.
- **Limits**: 512 MB RAM, 0.1 CPU, 750 free instance hours per month for the workspace (enough for one
  service). One service only: do not create a second copy of the Blueprint.
- **Always on**: change `plan: free` to `plan: starter` (about $7/month) in `render.yaml` and push, or change
  the instance type in the service's **Settings**. The address stays the same.
- **Custom domain** (optional, avoids reinstalling if you ever move hosts): service → **Settings** → **Custom
  Domains** → add it and create the DNS record Render shows.

### 5. Tear down
Service → **Settings** → **Delete Web Service** (and delete the Blueprint). **The address stops working and
installed apps break.**

## The setup on Oracle Cloud (alternative)
```
phones ──HTTPS / WSS (443, HTTP/3 on UDP 443)──▶ reserved public IP  <a-b-c-d>.sslip.io
                                                   │  OCI security list: 80, 443 (+UDP 443) from anywhere,
                                                   │  22 only from admin_cidr
                                                   ▼
                     VM.Standard.A1.Flex (Arm, 1 OCPU / 6 GB, Ubuntu 24.04), Oracle's iptables opened for 80/443
                     ┌───────────────────────── docker compose (project "neontag") ─────────────────────────┐
                     │  caddy (caddy:2): automatic Let's Encrypt certificate, HTTP→HTTPS, HTTP/3, HSTS,      │
                     │                   X-Forwarded-For, WebSocket proxy ──▶ game:8787                      │
                     │  game (neontag-ar:<commit>): internal network only, no published port, read-only fs   │
                     └───────────────────────────────────────────────────────────────────────────────────────┘
```
| File | What it does |
|---|---|
| `deploy/oci/terraform/` | Terraform stack: VCN, public subnet, internet gateway, route table, security list, the VM, the reserved public IP. `schema.yaml` = the Resource Manager form; `terraform.tfvars.example` = the variables for Cloud Shell. |
| `deploy/oci/cloud-init.yaml` | First boot: swap, unattended security upgrades, firewall, Docker, clone of the repository to `/opt/neontag` at `git_ref`, `/etc/neontag/env`, first deploy (skipped on a VM with less than 1.5 GB of memory: E2.1.Micro fallback), `neontag.service`. Log: `/var/log/neontag-bootstrap.log`. |
| `deploy/oci/deploy.sh` | On the VM (`sudo neontag-deploy`): build `neontag-ar:<commit>` from git, swap with docker compose, wait for `/healthz`, roll back automatically on failure; `rollback`, `start`, `status`; keeps the last 3 releases' images (and any image newer than the current release, e.g. one loaded but not deployed yet). |
| `deploy/oci/compose.yaml`, `deploy/oci/caddy/Caddyfile` | The two containers and the HTTPS proxy. |
| `deploy/oci/neontag.service` | systemd unit: starts the current release at boot. |
| `deploy/oci/neontag-refresh.{service,timer}` | Weekly (Monday 21:40 UTC = Tuesday 03:10 IST): pulls the newest `caddy:2` image and recreates Caddy only if it changed. |
| `/etc/neontag/env` (on the VM) | `SITE_ADDRESS`, `ACME_EMAIL`, `GIT_REF`. Written at first boot; edit by hand to change. |

**How the VM learns its hostname.** The reserved IP can only be attached once the VM exists, so it cannot be
written into the VM's first-boot script without a dependency cycle. The VM therefore starts without a public
IP, Terraform attaches the reserved IP right after, and the first-boot script waits for internet access (only
possible once the IP is attached), asks three IP echo services for its public IPv4 and sets
`SITE_ADDRESS=<a-b-c-d>.sslip.io` (e.g. 203.0.113.7 → `203-0-113-7.sslip.io`).

**The installed app is tied to the hostname, and the hostname to the reserved IP.** Do not destroy the stack
(or the reserved IP) while testers use the app. Moving to a custom domain later (`site_address`) is a new
origin: players reinstall the app.

## Runbook: Oracle Cloud (alternative)
Times are rough. "Console" = https://cloud.oracle.com after signing in. Oracle renames menu items from time
to time: if a label differs, use the console's search bar.

### 1. Create the Oracle Cloud account (once)
1. Open https://signup.cloud.oracle.com, choose **Free Tier** sign-up, enter the account details.
2. **Home region: India West (Mumbai).** This cannot be changed later, and Always Free resources exist only
   in the home region. (If the account already exists with another home region, use that region instead:
   set `region` accordingly; latency from India will be higher.)
3. Verify the card (Oracle places a small temporary authorization; Always Free use is not charged).
4. Wait for the "account is ready" e-mail, then sign in to the Console.

### 2. Upgrade to Pay-As-You-Go and set a budget alert (once, ~10 min)
Oracle may **reclaim idle Always Free VMs** (CPU, network and memory under 20 % over 7 days — a game server
idles most of the time). Pay-As-You-Go accounts are not reclaimed, and Always Free resources stay free.
1. Console → ☰ → **Billing & Cost Management** → **Upgrade and Manage Payment** → **Upgrade to Pay As You
   Go** → confirm the card. Approval can take minutes to a day.
2. Console → ☰ → **Billing & Cost Management** → **Budgets** → **Create Budget**: compartment = the root
   (tenancy), schedule **monthly**, amount **1** (in the account's currency); add an alert rule: type
   **Actual spend**, threshold **1 %** (or an absolute 0.01), e-mail recipients = your address. Any charge
   then sends an e-mail.

### 3. Collect what the stack needs (~5 min)
1. **Tenancy OCID**: Console → profile icon (top right) → **Tenancy: <name>** → **OCID** → Copy.
   The **compartment** can simply be the root compartment: use the same OCID.
2. **SSH key** on your computer. macOS / Linux (or Git Bash / WSL on Windows):
   ```bash
   ssh-keygen -t ed25519 -f ~/.ssh/neontag -C neontag-admin     # press Enter twice (or set a passphrase)
   cat ~/.ssh/neontag.pub                                         # the PUBLIC key: one line "ssh-ed25519 AAAA..."
   ```
   Windows PowerShell (5.1 does not expand `~` for programs such as `ssh-keygen`; use `$HOME\.ssh\neontag`):
   ```powershell
   ssh-keygen -t ed25519 -f $HOME\.ssh\neontag -C neontag-admin
   Get-Content $HOME\.ssh\neontag.pub
   ```
   Keep `~/.ssh/neontag` (the private key) on your computer only. On Windows PowerShell, write
   `$HOME\.ssh\neontag` wherever this runbook (or the stack's `ssh_command` output) says `~/.ssh/neontag`.
3. **Your public IP** (only it may use SSH): open https://checkip.amazonaws.com and write it as
   `203.0.113.7/32`. Home and mobile connections often change their IP; when SSH stops answering, update
   `admin_cidr` and apply again (step 4: it only changes the firewall rule).

### 4. Create everything (~5 min of clicking, then 10–20 min of waiting)
> Until the pull request that adds `deploy/oci/` is merged into `main`, deploy that branch: clone with
> `-b <branch>` in option A and set `git_ref = "<branch>"` (A) / *Branch, tag or commit* (B). The VM checks the
> branch out before its first deploy. After the merge (and the branch's deletion), `sudo neontag-deploy` warns
> and deploys `main` instead; make `main` the default then (step 7).

**Option A — Cloud Shell (Terraform, quickest).** Console → top bar **Developer tools** icon (`>_`) →
**Cloud Shell** (it is already signed in as you and has `git` and `terraform`):
```bash
git clone https://github.com/akshsisodiya/neontag-ar.git
cd neontag-ar/deploy/oci/terraform
cp terraform.tfvars.example terraform.tfvars
nano terraform.tfvars          # fill in tenancy_ocid, compartment_ocid, ssh_public_key, admin_cidr; Ctrl+O, Ctrl+X
                               # (echo $OCI_TENANCY in Cloud Shell usually prints the tenancy OCID)
terraform init
terraform apply                # review the plan (about 8 resources), type "yes"
terraform output               # game_url, healthz_url, public_ip, ssh_command (assumes the key ~/.ssh/neontag)
```
The Terraform **state** (which resources exist) is the file `terraform.tfstate` in that folder of your Cloud
Shell home directory. It is needed to update or delete the stack later: keep the folder, and download a copy
(Cloud Shell menu ⚙ → **Download** → `neontag-ar/deploy/oci/terraform/terraform.tfstate`). Cloud Shell home
directories are deleted after 6 months without use.

If `terraform plan` fails with an authentication or configuration error in Cloud Shell (the stack expects
Cloud Shell's own sign-in, which was not tested from this repository), point the provider at Cloud Shell's OCI
CLI configuration and try again:
```bash
echo "$OCI_CLI_CONFIG_FILE $OCI_CLI_PROFILE"     # Cloud Shell's config file and profile (if set)
export OCI_CONFIG_FILE=${OCI_CLI_CONFIG_FILE:-$HOME/.oci/config}
export TF_VAR_config_file_profile=${OCI_CLI_PROFILE:-DEFAULT}   # the provider's config_file_profile
terraform plan
```
If it still fails, use option B (Resource Manager needs no sign-in setup).

**Option B — Resource Manager (managed Terraform, keeps the state for you).**
1. On https://github.com/akshsisodiya/neontag-ar: **Code** → **Download ZIP** (or the zip of the branch).
2. Console → ☰ → **Developer Services** → **Resource Manager** → **Stacks** → **Create stack** →
   **My configuration** → **.Zip file** → upload the zip → **Working directory**:
   `neontag-ar-main/deploy/oci/terraform` (the folder name inside the zip) → newest Terraform version offered →
   **Next**.
3. Fill in the form: compartment (the root), SSH public key (paste the `.pub` line), *SSH allowed from*
   (`<your IP>/32`); optional: certificate e-mail. Leave the rest. **Next** → tick **Run apply** → **Create**.
4. The apply job runs for a few minutes. Afterwards: stack → **Application information** (or the job's
   **Outputs**) shows the game URL, the IP and the SSH command (it assumes the key from step 3,
   `~/.ssh/neontag`; change the `-i` path if your key is elsewhere).
Later changes: stack → **Edit** → **Edit stack** (variables) → **Apply**. Delete: **Destroy**, then delete the stack.

**"Out of capacity" / "Out of host capacity"** (Always Free Arm VMs are often sold out in busy regions):
- Just retry later (capacity changes during the day; early morning IST often works). The network part is
  already created; a new apply only retries the VM: run `terraform apply` again (Cloud Shell) or stack →
  **Apply** (Resource Manager). Cloud Shell ends sessions after about 20 minutes without keyboard input (and
  after 24 hours at most), even while a command runs, so a retry loop such as
  `until terraform apply -auto-approve; do sleep 300; done` only keeps going while you keep the tab in use
  (press a key now and then); do not leave it unattended for hours. Resource Manager's **Apply** keeps no
  session open: start one, check back later, repeat.
- Pay-As-You-Go accounts (step 2) are reported to get Arm capacity more easily.
- Mumbai has a single availability domain; in a region with several, set `availability_domain_number = 2` or `3`.
- Keep 1 OCPU / 6 GB (the default); asking for less does not help much.
- **Fallback: `instance_shape = "VM.Standard.E2.1.Micro"`** (x86, 1 GB RAM, Always Free) with
  `swap_size_gb = 4`. 1 GB is too little to build the image, so on a VM with less than 1.5 GB of memory the
  first boot only sets up the server and does not build: its log ends with "done (setup only, waiting for an
  image)", and `neontag-deploy` refuses to build there. Build the image on your computer (Docker Desktop) and
  load it on the VM (on Windows run this in Git Bash or WSL: PowerShell 5.1 corrupts binary data in pipes):
  ```bash
  git clone https://github.com/akshsisodiya/neontag-ar.git && cd neontag-ar   # add -b <branch> before the merge
  SHA=$(git rev-parse HEAD); TAG=${SHA:0:12}                     # the commit to deploy (must be on GitHub)
  docker buildx build --platform linux/amd64 -t neontag-ar:$TAG --load .
  docker save neontag-ar:$TAG | gzip | ssh -i ~/.ssh/neontag ubuntu@<public_ip> 'gunzip | sudo docker load'
  ssh -i ~/.ssh/neontag ubuntu@<public_ip> sudo neontag-deploy deploy $SHA --no-build
  ```
  Repeat for every update (`--no-build` uses the loaded image; a loaded image is kept until it is deployed). When Arm
  capacity becomes available later, switch: set `instance_shape = "VM.Standard.A1.Flex"` (Cloud Shell: in
  `terraform.tfvars`; Resource Manager: Edit stack) and apply. The plan must say
  `oci_core_instance.game must be replaced` (a change between the x86 and the Arm shape always rebuilds the VM;
  OCI cannot change it in place). The new VM runs a fresh first boot (step 5); the reserved IP — and therefore
  the URL — moves to it. If A1 is still out of capacity, the apply fails after the old VM is gone: retry as
  above, or set the shape back to E2.1.Micro and apply to get the fallback again.

### 5. First boot: wait and watch (~10–20 minutes)
The VM installs updates and Docker, clones the repository and builds the image (the build takes several
minutes on 1 OCPU). Follow it (the IP is `public_ip` from the outputs):
```bash
ssh -i ~/.ssh/neontag ubuntu@<public_ip>
sudo tail -f /var/log/neontag-bootstrap.log      # ends with "done: https://<a-b-c-d>.sslip.io"
                                                  # (E2.1.Micro: "done (setup only, waiting for an image)")
cloud-init status --long                          # "status: done" when finished; errors are listed here
sudo less /var/log/cloud-init-output.log          # everything cloud-init printed
```
SSH refuses at first? The VM may still be booting (1–2 min), or your IP is not `admin_cidr`.
If the bootstrap log says "waiting for internet access" for more than a few minutes, check in the Console that
the reserved public IP is attached to the VM (Compute → Instances → the VM → **Attached VNICs** → the VNIC →
**IPv4 Addresses**).

**If the first boot failed.** The first-boot script runs once. If its log ends with an `ERROR:` line — e.g.
"no internet access after 30 minutes" (the reserved IP was attached late or not at all), "could not discover
the public IP" (the IP echo services did not answer), an apt or git download error, or "the first deploy
failed" — fix the cause (attach the IP: apply the stack again) and run the script again; it skips the steps
already done:
```bash
sudo /usr/local/sbin/neontag-bootstrap
```
If the IP echo services keep failing, write the settings file yourself (the script keeps an existing one) and
run it again — `public_ip` from the outputs with dashes; add `GIT_REF=<branch>` if you deploy a branch other
than `main`, and `ACME_EMAIL=<address>` if you want the ZeroSSL fallback:
```bash
echo "SITE_ADDRESS=<a-b-c-d>.sslip.io" | sudo tee /etc/neontag/env
sudo /usr/local/sbin/neontag-bootstrap
```

### 6. Check it works
1. `https://<a-b-c-d>.sslip.io/healthz` in a browser (or `curl`) shows `{"ok":true,"rooms":0,...}`.
2. On a phone: open `https://<a-b-c-d>.sslip.io` in **Chrome** (Android) or **Safari** (iPhone), allow the
   camera, play a practice round, then **Install app** / **Add to Home Screen** (README → "Testing on phones").
3. With two phones: create a room on one, join with the code on the other.
If the browser shows a certificate error in the first minutes: Caddy may still be getting the certificate —
see "Certificate problems" below.

### 7. Update to a new version
Every deploy ends running matches (rooms are in memory): deploy between play sessions.
```bash
ssh -i ~/.ssh/neontag ubuntu@<public_ip>
sudo neontag-deploy                         # newest commit of GIT_REF (main); no-op if already deployed
sudo neontag-deploy deploy <branch|tag|commit>
```
`GIT_REF` (in `/etc/neontag/env`) is the branch the stack's `git_ref` named. If that branch no longer exists
(deployed before its pull request was merged, then deleted), `sudo neontag-deploy` logs a warning and deploys
`main`. Make `main` the default after the merge:
```bash
sudo sed -i 's/^GIT_REF=.*/GIT_REF=main/' /etc/neontag/env
```
It fetches, builds `neontag-ar:<commit>` (a few minutes), swaps the game container, waits until `/healthz`
answers through Caddy's network and **rolls back automatically** if the new version does not become healthy
(the command then fails with "still running <old commit>"). Phones pick up the new app version after they
close and reopen it (service worker). CI can run the same command over SSH later.

### 8. Roll back
```bash
sudo neontag-deploy rollback               # back one release (repeat once more to go 2 back; the last 3 are kept)
sudo neontag-deploy status                 # current release, release history, containers, health
```

### 9. Logs, status, restarts
```bash
sudo neontag-deploy status
sudo docker compose -p neontag ps
sudo docker compose -p neontag logs -f --tail 100 game     # game server
sudo docker compose -p neontag logs -f --tail 100 caddy    # HTTPS / certificates
systemctl status neontag                                   # boot-time start of the current release
```
- Containers restart automatically after a crash and after a reboot (`restart: unless-stopped` +
  `neontag.service`). Any restart of the game container **ends running matches**; players then see their
  session expire and create a new room.
- Security updates install daily — Ubuntu's and Docker Engine's (Docker's apt repository is allowed in
  unattended-upgrades; Docker runs with live-restore, so a Docker update does not stop the containers). If one
  needs a reboot (kernel), the VM reboots at 03:00 IST.
- Caddy (the internet-facing proxy): every deploy pulls the newest `caddy:2` image, and `neontag-refresh.timer`
  does it weekly (Tuesday ~03:10 IST); Caddy is recreated only when the image changed, which ends running
  matches. By hand: `sudo neontag-deploy refresh`. Check the timer: `systemctl list-timers neontag-refresh`.
  The game image's base (Node.js) is refreshed on every deploy (`docker build --pull`): deploy now and then
  even without code changes, e.g. `sudo neontag-deploy --force`.
- `sudo reboot` is safe at any time between matches.
- Caddy does not write access logs (no client IPs stored). To debug, do not edit the Caddyfile in
  `/opt/neontag` (every deploy, rollback and `start` resets the checkout); add a site snippet on the host:
  ```bash
  sudo mkdir -p /etc/neontag/caddy/site
  echo log | sudo tee /etc/neontag/caddy/site/debug.caddy      # access log to: docker compose -p neontag logs caddy
  sudo neontag-deploy start                                     # reloads Caddy (no restart, matches keep running)
  sudo rm /etc/neontag/caddy/site/debug.caddy && sudo neontag-deploy start   # when done
  ```

### 10. Change settings
- **Certificate e-mail, hostname, default branch**: `sudo nano /etc/neontag/env` (`ACME_EMAIL`,
  `SITE_ADDRESS`, `GIT_REF`), then `sudo neontag-deploy start`.
- **SSH address range** (`admin_cidr`), shape, etc.: change the variable and apply again (Cloud Shell:
  `terraform apply`; Resource Manager: Edit stack → Apply). A shape change between Arm (A1) and x86 (E2)
  replaces the VM (step 4, fallback); OCPUs / memory change in place (OCI restarts the VM, ending matches).
  Changes to `ssh_public_key` or the first-boot
  script only apply to a new VM: `terraform apply -replace=oci_core_instance.game` (Resource Manager:
  terminate the VM in the Console — Compute → Instances → the VM → Terminate, boot volume included — then
  Apply the stack). Replacing the VM keeps the reserved IP and
  the URL but ends matches and takes a fresh first boot; Caddy then requests a new certificate.

### 11. Certificate problems
Caddy requests the certificate for `<a-b-c-d>.sslip.io` from **Let's Encrypt** on first start and renews it
by itself. sslip.io names share Let's Encrypt's limits (sslip.io is not on the Public Suffix List, although
Let's Encrypt has raised its limits for it). If `sudo docker compose -p neontag logs caddy` shows Let's
Encrypt refusing (e.g. "too many certificates" / rate limit):
1. Set `ACME_EMAIL=<your address>` in `/etc/neontag/env` and run `sudo neontag-deploy start`. With an e-mail,
   Caddy also tries **ZeroSSL**, which needs the e-mail to create its account (it then sends expiry notices).
2. Wait: Caddy retries with back-off by itself.
Do not delete the `neontag_caddy_data` Docker volume: it holds the certificate and the ACME account, and
re-requesting counts against the limits.

### 12. Backups and cost
- **No backups needed**: the server keeps no data (rooms are in memory; the code is on GitHub). Everything is
  recreated by the stack + first boot. Only the Caddy volume (certificate) is worth keeping, and it is
  re-obtained automatically if lost.
- **Cost**: the A1 VM (Always Free allowance, reported as 2 OCPU / 12 GB per tenancy in 2026; this uses
  1 / 6; more OCPUs or memory than the allowance are billed), the 50 GB boot volume (200 GB free), the VCN and 10 TB/month of outbound data are Always Free.
  OCI lists no charge for a reserved public IPv4 address — re-check the OCI price list and keep the budget
  alert from step 2. Expected bill: 0.

### 13. Tear down
**This releases the reserved IP: the URL stops working for good and installed apps break.**
- Cloud Shell: `cd ~/neontag-ar/deploy/oci/terraform && terraform destroy` (needs the state file).
- Resource Manager: stack → **Destroy** → then **More actions → Delete stack**.
- Check Console → Compute → Instances and Networking → Reserved public IPs that nothing is left.

### Troubleshooting
| Symptom | Check |
|---|---|
| Page does not load at all | `curl -I http://<public_ip>` from your computer: no answer → security list (stack) or in-VM firewall (`sudo iptables -L INPUT -n --line-numbers` must show ACCEPT for 80/443 before the REJECT); `sudo neontag-deploy status` |
| Certificate error | Caddy log (section 11); DNS: `nslookup <a-b-c-d>.sslip.io` must return the public IP |
| `/healthz` fails, page loads | `sudo docker compose -p neontag logs game` |
| Camera does not start | The URL must be `https://`; on iPhone use Safari; see README → Troubleshooting |
| Deploy fails while building | Usually a download during `npm ci` (pose models): run it again; the old release keeps running |
| After running `iptables-restore` by hand the site is down | It flushes Docker's FORWARD rules: `sudo systemctl restart docker` (puts them back; live-restore keeps the containers and matches running). `netfilter-persistent start/restart` (also run by an automatic upgrade of that package) does this restart by itself (`/etc/systemd/system/netfilter-persistent.service.d/neontag-docker.conf`). Never `netfilter-persistent save` while Docker runs |
| First boot stopped with `ERROR:` in `/var/log/neontag-bootstrap.log` | Runbook step 5, "If the first boot failed": `sudo /usr/local/sbin/neontag-bootstrap` |

## Gotchas
- **Idle reclamation**: Oracle may reclaim Always Free VMs whose CPU and network (and memory on A1) stay under
  20% over 7 days — a game server idles most of the time. Upgrade the account to Pay-As-You-Go (Always Free
  resources stay free). Runbook step 2.
- **A1 capacity / allowance**: "out of capacity" errors are common in busy regions; reports say the Always
  Free A1 allowance was cut to 2 OCPU / 12 GB in 2026 (enough here: the default is 1 / 6). The stack accepts up
  to 4 OCPU / 24 GB, but anything above the tenancy's free allowance is billed on a Pay-As-You-Go account.
  Fallback: VM.Standard.E2.1.Micro (1 GB RAM) with the image built elsewhere (runbook step 4); switching
  between the Arm and the x86 shape rebuilds the VM.
- **Home region**: Always Free resources exist only in the home region chosen at sign-up.
- **Two firewalls**: the OCI security list (Terraform) and Oracle's iptables rules inside the Ubuntu image
  (`/etc/iptables/rules.v4`: REJECT in INPUT and FORWARD). The first boot opens 80/443 (+UDP 443) in INPUT.
  Docker-published ports pass through FORWARD, where Docker inserts its own rules ahead of Oracle's REJECT each
  time it starts.
- **Arm64**: the image is built on the VM itself, so it is native `linux/arm64` (the server is plain Node.js;
  AR runs in the phone's browser). An arm64 build was verified under QEMU in the development sandbox.
- **No public IP at the very start of first boot**: expected (see "How the VM learns its hostname").

## Access from the development sandbox
The sandbox cannot reach OCI APIs (network policy), and OCI requires each API request to be signed with the
owner's private key, which would then have to live inside the sandbox. So engineering writes and validates
`deploy/oci/` (terraform validate with the oracle/oci provider, cloud-init schema, shellcheck, arm64 image
build, the compose stack run locally with Caddy), and the owner applies it (runbook). Later, CI can deploy by
running `sudo neontag-deploy deploy <commit>` over SSH with a deploy key stored as a GitHub secret.

## Other options (for reference; see ADR-0012 and ADR-0026)
| Option | Cost (researched 2026-12-18) | Good for |
|---|---|---|
| Laptop + Cloudflare quick tunnel (`cloudflared tunnel --url http://localhost:8787`) | Free | Ad-hoc phone tests |
| Render Starter (Docker, `render.yaml`) | ~$7/month | Least effort; always on; auto-deploy from GitHub |
| Render free (**chosen**, ADR-0026) | $0 | Sleeps after 15 min idle, ~30–60 s to wake, restarts wipe rooms |
| Fly.io | ~$2.19/month smallest machine in base regions | Cheap always-on; no free tier; more setup |
Not needed on OCI: load balancer (the free one is capped at 10 Mbps — too slow for ~10 MB first loads),
Functions / API Gateway (no long-lived WebSockets), Kubernetes (overkill), Container Registry (images are built
on the VM).

## Hardening checklist before a public link
- [x] Code in a GitHub repository (decision D1).
- [ ] CI: typecheck + unit tests + build on every push; Playwright E2E on pull requests; deploy only after
      checks pass (no workflow yet; deploy target: `neontag-deploy` over SSH).
- [x] Real client address behind the proxy (`TRUST_PROXY`, #3) and limits per address on connections, new rooms and
      wrong room codes (#5, ADR-0046). After the first deploy run the check above.
- [ ] Optional `ALLOWED_ORIGINS` check on the WebSocket upgrade (mandatory once cookies are used, phase 2).
- [ ] Pin SHA-256 checksums of the pose models downloaded at build time.
- [x] On shutdown (deploy/restart) the app tells players that the server is updating (close code 1012, #22, ADR-0046).
- [x] Service-worker updates wait for the player: "Update available" outside matches, applied on tap
      (ADR-0028, which replaced "no `skipWaiting`"), and the cache version is stamped on every build (ADR-0015,
      ADR-0022). **Rollback caution:** do not roll back to a build older than ADR-0028 (it has no
      `SKIP_WAITING` handler): players' Update button would only reload and the banner would keep coming back
      until they close every tab / the app. If such a rollback is unavoidable, tell players to close and reopen
      the app.
- [x] Slim runtime image (production dependencies only, no install scripts, non-root user).
- [ ] Monitoring: logs (`docker compose logs`) and the container health check exist; no external uptime check
      on `/healthz` or alert yet (any free uptime monitor can poll `https://<a-b-c-d>.sslip.io/healthz`).
- [x] Runbook in this file for the chosen platform.
- [x] HTTPS with automatic certificates, HSTS, SSH only from `admin_cidr` with a key, unattended security
      updates (Ubuntu + Docker Engine), Caddy image refreshed on every deploy and weekly, legacy instance
      metadata endpoints off, game container without published port, internet access or write access to its
      filesystem.
