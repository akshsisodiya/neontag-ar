#!/usr/bin/env bash
# NeonTag AR: build and deploy a release on the OCI VM (also callable over SSH, e.g. from CI).
#
#   sudo neontag-deploy                 # deploy the newest commit of GIT_REF (from /etc/neontag/env); if that
#                                       # branch no longer exists (merged and deleted): main, with a warning
#   sudo neontag-deploy deploy <ref>    # deploy a branch, tag or commit (origin/<branch> is preferred)
#   sudo neontag-deploy rollback        # go back one release
#   sudo neontag-deploy start           # (re)start the current release (used at boot by neontag.service)
#   sudo neontag-deploy status          # current release, history, containers, health
#   sudo neontag-deploy refresh         # pull the newest caddy:2 image; restart Caddy only if it changed
#                                       # (weekly by neontag-refresh.timer; every deploy also pulls it)
#
# A release is one commit: the image neontag-ar:<12-char commit> is built ON THE VM (no registry) from
# "git archive <commit>", the checkout is moved to that commit (compose.yaml + Caddyfile come from it) and
# docker compose swaps the game container. If the new release does not become healthy, the previous one is
# started again automatically. The last 3 releases' images are kept for rollbacks (rollback reaches up to 2
# releases back); older ones are pruned, but never an image newer than the current release (one that was built
# or loaded with "docker load" and not deployed yet).
# Starting a new game container ends the matches running on the old one (rooms live in memory).
#
# Options:  --no-build  use an image that already exists (e.g. built elsewhere and loaded with "docker load"
#                       on a VM too small to build: see docs/deployment.md); fails if it is missing.
#                       On a VM with less than NEONTAG_MIN_BUILD_MEMORY_MB (1536) MB of memory (the E2.1.Micro
#                       fallback) the script never builds: it then works as if --no-build was given.
#           --force     redeploy even if the commit is already the current release.
# Environment overrides (tests): NEONTAG_APP_DIR (/opt/neontag), NEONTAG_ENV_FILE (/etc/neontag/env),
#   NEONTAG_STATE_DIR (/var/lib/neontag), NEONTAG_CADDY_GLOBAL_DIR (/etc/neontag/caddy),
#   NEONTAG_HEALTH_TIMEOUT (seconds, 180), NEONTAG_COMPOSE_OVERRIDE (extra compose file),
#   NEONTAG_MIN_BUILD_MEMORY_MB (1536; 0 = build whatever the memory).
set -euo pipefail

APP_DIR=${NEONTAG_APP_DIR:-/opt/neontag}
ENV_FILE=${NEONTAG_ENV_FILE:-/etc/neontag/env}
STATE_DIR=${NEONTAG_STATE_DIR:-/var/lib/neontag}
CADDY_GLOBAL_DIR=${NEONTAG_CADDY_GLOBAL_DIR:-/etc/neontag/caddy}
HEALTH_TIMEOUT=${NEONTAG_HEALTH_TIMEOUT:-180}
COMPOSE_OVERRIDE=${NEONTAG_COMPOSE_OVERRIDE:-}
MIN_BUILD_MEMORY_MB=${NEONTAG_MIN_BUILD_MEMORY_MB:-1536}
IMAGE=neontag-ar
KEEP_RELEASES=3
RELEASES_FILE="$STATE_DIR/releases" # one commit per line, oldest first; the last line is the current release

log() { printf '%s neontag-deploy: %s\n' "$(date -u +%Y-%m-%dT%H:%M:%SZ)" "$*" >&2; }
die() {
  log "ERROR: $*"
  exit 1
}

usage() {
  sed -n '2,/^set -euo/p' "$0" | sed -e '$d' -e 's/^# \{0,1\}//'
}

load_env() {
  [ -f "$ENV_FILE" ] || die "$ENV_FILE not found (written by the first-boot setup)"
  # KEY=value lines; only the keys below are used.
  SITE_ADDRESS=$(sed -n 's/^SITE_ADDRESS=//p' "$ENV_FILE" | tail -n 1)
  ACME_EMAIL=$(sed -n 's/^ACME_EMAIL=//p' "$ENV_FILE" | tail -n 1)
  GIT_REF=$(sed -n 's/^GIT_REF=//p' "$ENV_FILE" | tail -n 1)
  GIT_REF=${GIT_REF:-main}
  [ -n "$SITE_ADDRESS" ] || die "SITE_ADDRESS is empty in $ENV_FILE"
  export SITE_ADDRESS NEONTAG_CADDY_GLOBAL_DIR="$CADDY_GLOBAL_DIR"
}

compose() {
  local files=(-f "$APP_DIR/deploy/oci/compose.yaml") current
  # compose.yaml needs TAG; outside start_release it is the current release.
  if [ -z "${TAG:-}" ]; then
    current=$(current_release)
    export TAG=${current:0:12}
    TAG=${TAG:-none}
  fi
  if [ -n "$COMPOSE_OVERRIDE" ]; then files+=(-f "$COMPOSE_OVERRIDE"); fi
  docker compose --project-directory "$APP_DIR/deploy/oci" --env-file "$ENV_FILE" "${files[@]}" "$@"
}

git_app() { git -C "$APP_DIR" "$@"; }

tag_of() { printf '%s\n' "${1:0:12}"; }

current_release() {
  if [ -s "$RELEASES_FILE" ]; then tail -n 1 "$RELEASES_FILE"; fi
}

previous_release() {
  if [ "$(wc -l < "$RELEASES_FILE")" -ge 2 ]; then tail -n 2 "$RELEASES_FILE" | head -n 1; fi
}

image_exists() { docker image inspect "$IMAGE:$(tag_of "$1")" >/dev/null 2>&1; }

# When an image tag arrived on this machine (built, loaded with "docker load" or tagged), in seconds since
# 1970; the image's creation time if Docker does not record that; 0 if unknown.
image_added() {
  local when
  when=$(docker image inspect --format '{{.Metadata.LastTagTime}}' "$IMAGE:$1" 2>/dev/null) || when=""
  when=${when% UTC}
  if [ -n "$when" ] && [[ $when != 0001-* ]] && date -d "$when" +%s 2>/dev/null; then return 0; fi
  when=$(docker image inspect --format '{{.Created}}' "$IMAGE:$1" 2>/dev/null) || when=""
  if [ -n "$when" ] && date -d "$when" +%s 2>/dev/null; then return 0; fi
  echo 0
}

# True when this machine has too little memory to build the image (npm ci + Vite need more than 1 GB).
low_memory() {
  local mem
  mem=$(awk '/^MemTotal:/ { print int($2 / 1024) }' /proc/meminfo 2>/dev/null || echo 0)
  [ "${mem:-0}" -gt 0 ] && [ "$mem" -lt "$MIN_BUILD_MEMORY_MB" ]
}

# Records $1 as the current release (moved to the end if it was already in the list).
push_release() {
  local tmp
  tmp=$(mktemp)
  { grep -vx "$1" "$RELEASES_FILE" 2>/dev/null || true; printf '%s\n' "$1"; } > "$tmp"
  mv "$tmp" "$RELEASES_FILE"
}

pop_release() {
  local tmp
  tmp=$(mktemp)
  sed '$d' "$RELEASES_FILE" > "$tmp"
  mv "$tmp" "$RELEASES_FILE"
}

# Resolves a branch / tag / commit to a full commit id, preferring the remote branch.
resolve_ref() {
  local ref=$1 sha
  for candidate in "origin/$ref" "$ref"; do
    if sha=$(git_app rev-parse --verify --quiet "$candidate^{commit}"); then
      printf '%s\n' "$sha"
      return 0
    fi
  done
  return 1
}

# Optional Caddy global options (ACME e-mail) from /etc/neontag/env.
write_caddy_globals() {
  install -d -m 0755 "$CADDY_GLOBAL_DIR"
  if [ -n "$ACME_EMAIL" ]; then
    printf 'email %s\n' "$ACME_EMAIL" > "$CADDY_GLOBAL_DIR/acme-email.caddy"
  else
    rm -f "$CADDY_GLOBAL_DIR/acme-email.caddy"
  fi
}

build_image() {
  local sha=$1 tag
  tag=$(tag_of "$sha")
  if image_exists "$sha"; then
    log "image $IMAGE:$tag already built"
    return 0
  fi
  [ "${NO_BUILD:-0}" = 1 ] && die "image $IMAGE:$tag is missing and --no-build was given"
  if low_memory; then
    die "image $IMAGE:$tag is missing and this VM has too little memory to build it: build it elsewhere" \
      "and load it with 'docker load' (docs/deployment.md, runbook step 4, E2.1.Micro fallback)"
  fi
  log "building $IMAGE:$tag (several minutes on 1 OCPU)"
  # The build context is an export of the commit (tracked files only, .dockerignore applies), so the checkout
  # stays on the running release until the swap.
  local ctx rc=0
  ctx=$(mktemp -d /var/tmp/neontag-build.XXXXXX)
  git_app archive --format=tar "$sha" | tar -x -C "$ctx"
  docker build --pull --tag "$IMAGE:$tag" --label "org.opencontainers.image.revision=$sha" "$ctx" || rc=$?
  rm -rf "$ctx"
  return "$rc"
}

# Security updates for the internet-facing proxy: pulls the newest caddy:2 (the game image is rebuilt from
# its own updated base image on every deploy). Best effort: a failed pull keeps the current Caddy image.
pull_caddy() {
  compose pull --quiet caddy || log "warning: could not pull the Caddy image; keeping the current one"
}

game_healthy() {
  compose exec -T caddy wget -q -T 5 -O /dev/null http://game:8787/healthz >/dev/null 2>&1
}

# Moves the checkout to $1 and starts that release; returns non-zero if it does not become healthy.
start_release() {
  local sha=$1 tag deadline
  tag=$(tag_of "$sha")
  git_app -c advice.detachedHead=false checkout --quiet --force --detach "$sha"
  write_caddy_globals
  export TAG=$tag
  log "starting release $tag"
  if ! compose up --detach --remove-orphans --wait --wait-timeout "$HEALTH_TIMEOUT"; then
    log "release $tag did not start healthy"
    compose ps >&2 || true
    compose logs --tail 50 game >&2 || true
    return 1
  fi
  # Picks up Caddyfile / ACME e-mail changes; a no-op when the configuration is unchanged.
  compose exec -T caddy caddy reload --config /etc/caddy/Caddyfile --adapter caddyfile >/dev/null 2>&1 ||
    log "warning: caddy reload failed (see: docker compose logs caddy)"
  deadline=$((SECONDS + 60))
  until game_healthy; do
    if [ "$SECONDS" -ge "$deadline" ]; then
      log "release $tag: /healthz through Caddy's network did not answer"
      return 1
    fi
    sleep 2
  done
  log "release $tag is healthy"
  check_public_https
}

# End-to-end check through Caddy over HTTPS on this machine. Only a warning: right after the first start
# the certificate may still be on its way (it then works a minute later).
check_public_https() {
  if curl -fsS --max-time 10 -o /dev/null --noproxy '*' --resolve "$SITE_ADDRESS:443:127.0.0.1" "https://$SITE_ADDRESS/healthz" 2>/dev/null; then
    log "https://$SITE_ADDRESS/healthz answers"
  else
    log "note: https://$SITE_ADDRESS/healthz does not answer yet (certificate still being issued?)"
  fi
}

prune_images() {
  local keep tag current_tag current_added current_id
  keep=$(tail -n "$KEEP_RELEASES" "$RELEASES_FILE" 2>/dev/null | cut -c1-12 || true)
  current_tag=$(tag_of "$(current_release)")
  current_added=$(image_added "$current_tag")
  current_id=$(docker image inspect --format '{{.Id}}' "$IMAGE:$current_tag" 2>/dev/null || true)
  while read -r tag; do
    # Only release images (12-hex-digit commit tags); other tags are left alone.
    [[ $tag =~ ^[0-9a-f]{12}$ ]] || continue
    grep -qx "$tag" <<<"$keep" && continue
    # An image that arrived after the current release's image was built or loaded for a deploy that has not
    # happened yet (e.g. "docker load" before "deploy --no-build"): keep it.
    # A tag of the very image the current release runs frees no space either.
    if [ "$(image_added "$tag")" -gt "$current_added" ]; then
      log "keeping $IMAGE:$tag (newer than the current release, not deployed yet)"
    elif [ -n "$current_id" ] && [ "$(docker image inspect --format '{{.Id}}' "$IMAGE:$tag" 2>/dev/null)" = "$current_id" ]; then
      continue
    else
      log "removing old image $IMAGE:$tag"
      docker image rm "$IMAGE:$tag" >/dev/null || true
    fi
  done < <(docker image ls "$IMAGE" --format '{{.Tag}}')
  # Trim the history to the releases that still have an image.
  if [ -s "$RELEASES_FILE" ]; then
    local tmp
    tmp=$(mktemp)
    tail -n "$KEEP_RELEASES" "$RELEASES_FILE" > "$tmp"
    mv "$tmp" "$RELEASES_FILE"
  fi
  docker image prune --force >/dev/null || true
  docker builder prune --force --filter until=168h >/dev/null 2>&1 || true
}

cmd_deploy() {
  local ref=${1:-} sha current
  log "fetching $(git_app remote get-url origin)"
  git_app fetch --quiet --prune --tags origin
  if [ -z "$ref" ]; then
    # The default branch from /etc/neontag/env. A branch deployed before its pull request was merged is
    # usually deleted after the merge: then deploy main instead of failing.
    ref=$GIT_REF
    if ! sha=$(resolve_ref "$ref") && [ "$ref" != main ] && sha=$(resolve_ref main); then
      log "warning: GIT_REF=$ref (in $ENV_FILE) no longer exists (merged and deleted?): deploying main instead"
      log "warning: to make main the default, run: sudo sed -i 's/^GIT_REF=.*/GIT_REF=main/' $ENV_FILE"
      ref=main
    fi
  fi
  sha=$(resolve_ref "$ref") || die "unknown branch, tag or commit: $ref"
  current=$(current_release)
  if [ "$sha" = "$current" ] && [ "${FORCE:-0}" != 1 ] && game_healthy; then
    log "release $(tag_of "$sha") ($ref) is already deployed and healthy (use --force to redeploy)"
    return 0
  fi
  build_image "$sha"
  pull_caddy
  if start_release "$sha"; then
    push_release "$sha"
    prune_images
    log "deployed $(tag_of "$sha") ($ref)"
    return 0
  fi
  if [ -n "$current" ] && [ "$current" != "$sha" ] && image_exists "$current"; then
    log "rolling back to $(tag_of "$current")"
    start_release "$current" || die "rollback to $(tag_of "$current") failed too: check 'docker compose logs'"
    die "deploy of $(tag_of "$sha") failed; still running $(tag_of "$current")"
  fi
  die "deploy of $(tag_of "$sha") failed and there is no previous release to go back to"
}

cmd_rollback() {
  local current previous
  current=$(current_release)
  previous=$(previous_release)
  [ -n "$previous" ] || die "no previous release recorded (see: neontag-deploy status)"
  image_exists "$previous" || die "the image of the previous release $(tag_of "$previous") is gone"
  log "rolling back from $(tag_of "$current") to $(tag_of "$previous")"
  if start_release "$previous"; then
    pop_release
    log "rolled back to $(tag_of "$previous")"
    return 0
  fi
  log "previous release did not become healthy; starting $(tag_of "$current") again"
  start_release "$current" || true
  die "rollback failed"
}

cmd_start() {
  local current
  current=$(current_release)
  if [ -z "$current" ]; then
    if low_memory; then
      log "no release yet, and this VM is too small to build one: load an image and run" \
        "'neontag-deploy deploy <commit> --no-build' (docs/deployment.md, runbook step 4)"
      return 0
    fi
    log "no release yet: deploying $GIT_REF"
    cmd_deploy
    return
  fi
  start_release "$current"
}

cmd_refresh() {
  local current
  current=$(current_release)
  if [ -z "$current" ]; then
    # E.g. a low-memory VM still waiting for its first loaded image: nothing to refresh yet (not a failure).
    log "no release yet: nothing to refresh"
    return 0
  fi
  pull_caddy
  # Recreates Caddy only when its image changed (that drops open WebSocket connections: matches end);
  # the game container is left alone.
  export TAG
  TAG=$(tag_of "$current")
  compose up --detach --no-deps --wait --wait-timeout "$HEALTH_TIMEOUT" caddy
  docker image prune --force >/dev/null || true
  log "Caddy is up to date"
}

cmd_status() {
  local current
  current=$(current_release)
  echo "site:     https://$SITE_ADDRESS"
  echo "current:  ${current:-none}"
  echo "releases (oldest first):"
  sed 's/^/  /' "$RELEASES_FILE" 2>/dev/null || true
  echo "checkout: $(git_app rev-parse HEAD 2>/dev/null || echo none)"
  if [ -n "$current" ]; then
    TAG=$(tag_of "$current") compose ps
  fi
  if game_healthy; then echo "health:   ok"; else echo "health:   NOT OK"; fi
}

main() {
  local cmd=deploy args=()
  NO_BUILD=0
  FORCE=0
  while [ $# -gt 0 ]; do
    case $1 in
      -h | --help | help)
        usage
        return 0
        ;;
      --no-build) NO_BUILD=1 ;;
      --force) FORCE=1 ;;
      deploy | rollback | start | status | refresh) cmd=$1 ;;
      -*) die "unknown option: $1" ;;
      *) args+=("$1") ;;
    esac
    shift
  done
  [ "$(id -u)" -eq 0 ] || die "run as root (sudo)"
  command -v docker >/dev/null || die "docker is not installed"
  [ -d "$APP_DIR/.git" ] || die "$APP_DIR is not a git checkout"
  load_env
  install -d -m 0755 "$STATE_DIR"
  touch "$RELEASES_FILE"

  # One deploy at a time.
  exec 9>"$STATE_DIR/deploy.lock"
  flock -n 9 || die "another deploy is running"

  case $cmd in
    deploy) cmd_deploy "${args[@]}" ;;
    rollback) cmd_rollback ;;
    start) cmd_start ;;
    status) cmd_status ;;
    refresh) cmd_refresh ;;
  esac
}

# The whole script is parsed before main runs, so checking out another commit (which may change this
# file) cannot confuse the running shell.
main "$@"
exit $?
