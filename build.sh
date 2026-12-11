#!/usr/bin/env bash
#
# Local/dev build: pull latest, rebuild, restart — WITHOUT the Traefik overlay.
#
# Runs bare `docker compose`, so it loads docker-compose.yml +
# docker-compose.override.yml (the dev override). It does NOT route through
# Traefik, so this is for LOCAL / dev use — for the live site use
# ./build-traefik.sh (a plain `up` without the overlay 404s the live site).
#
# `set -e` stops before `up` if `git pull` or `build` fails.
#
# Usage:  ./build.sh
set -euo pipefail

# Wrapped in main() so a `git pull` that updates this file mid-run can't make
# bash misread the not-yet-executed lines (already parsed before main runs).
main() {
  cd "$(dirname "$0")"

  echo "==> [1/4] git pull"
  git pull

  echo "==> [2/4] docker compose build"
  docker compose build

  echo "==> [3/4] docker compose up -d"
  # up -d reconciles (only changed services are recreated); --remove-orphans
  # also drops containers for services deleted from the compose files.
  docker compose up -d --remove-orphans

  # Reclaim disk from images this build superseded. Dangling-only (no -a), so it
  # never touches an image a container is using; non-fatal so a prune hiccup
  # can't fail an otherwise-good build.
  echo "==> [4/4] prune dangling images and stale build cache"
  docker image prune -f || true
  # Build cache nothing has used for a week: old dependency installs from
  # earlier lockfiles, a GB or two each, that no build will reuse. Cache a
  # recent build touched is kept, so the next build stays fast. BUILD_CACHE_KEEP
  # (in the environment or .env, e.g. 24h) keeps it for that long instead.
  local keep="${BUILD_CACHE_KEEP:-$(sed -n 's/^BUILD_CACHE_KEEP=//p' .env 2>/dev/null | tail -1 | tr -d "\"'\r")}"
  if [[ -z "${keep}" ]]; then
    keep=168h
  elif [[ ! "${keep}" =~ ^([0-9]+[hms])+$ ]]; then
    echo "==> BUILD_CACHE_KEEP=${keep} isn't a duration like 24h; keeping a week"
    keep=168h
  fi
  docker builder prune -f --filter "until=${keep}" || true

  echo "==> done. Container status:"
  docker compose ps
}

main "$@"
