# Deploy nexum with the Traefik overlay: pull latest, rebuild, restart.
#
# The traefik + www overlays are required - a plain `up` without the traefik
# overlay 404s the live site. Passing explicit -f flags also means the dev-only
# docker-compose.override.yml is deliberately NOT loaded.
#
# Self-updating: if `git pull` changes this script, it re-runs the pulled
# version once (see the guard below) so a deploy never runs stale logic.
#
# Stops on the first failure (a failed pull/build never reaches `up`), so a
# broken build never replaces the running site.
#
# Usage:  .\build-traefik.ps1
#   (first run may need:  Set-ExecutionPolicy -Scope Process RemoteSigned)

$ErrorActionPreference = 'Stop'

# Run from the script's own directory (repo root), regardless of cwd.
Set-Location -Path $PSScriptRoot

$compose = @('-f', 'docker-compose.yml', '-f', 'docker-compose.traefik.yml')

# docker-compose.www.yml adds the www.<DOMAIN> -> apex 301 redirect, and is
# included as it always has been. Set WWW_REDIRECT=0 (in the environment or
# .env) on an instance served from a subdomain: www.<subdomain> can't resolve,
# so its certificate order fails on every Traefik start. Same rule as
# build-traefik.sh.
$www = $env:WWW_REDIRECT
if ([string]::IsNullOrEmpty($www) -and (Test-Path .env)) {
    $line = Get-Content .env | Where-Object { $_ -match '^WWW_REDIRECT=' } | Select-Object -Last 1
    if ($line) { $www = ($line -replace '^WWW_REDIRECT=', '').Trim().Trim('"', "'") }
}
if ($www -eq '0') {
    Write-Host "==> www redirect: off (WWW_REDIRECT=0)" -ForegroundColor Cyan
} else {
    $compose += @('-f', 'docker-compose.www.yml')
}

# Opt-in: set PG_HOST_BIND to publish Postgres on the host (loopback by
# default - see docker-compose.dbhost.yml). Unset => Postgres stays internal to
# the compose network. Under a secrets manager, put PG_HOST_BIND in your secrets.
if (-not [string]::IsNullOrEmpty($env:PG_HOST_BIND)) {
    $compose += @('-f', 'docker-compose.dbhost.yml')
    Write-Host "==> PG_HOST_BIND=$($env:PG_HOST_BIND) set: publishing Postgres on the host" -ForegroundColor Cyan
}

# External commands (git/docker) don't throw on non-zero exit, so check
# $LASTEXITCODE after each and stop if it failed.
function Invoke-Step {
    param([string] $Label, [scriptblock] $Command)
    Write-Host "==> $Label" -ForegroundColor Cyan
    & $Command
    if ($LASTEXITCODE -ne 0) { throw "$Label failed (exit $LASTEXITCODE)" }
}

$before = git rev-parse HEAD
Invoke-Step '[1/4] git pull' { git pull }
$after = git rev-parse HEAD

# If this pull changed the deploy script itself, the copy running now is stale:
# PowerShell parsed the pre-pull version up front, so it would deploy with the
# OLD compose list / logic. Re-run the freshly-pulled version ONCE so a deploy
# always runs current code. NEXUM_DEPLOY_REEXECED guards against a loop. Same
# rule as build-traefik.sh.
if ($before -ne $after -and [string]::IsNullOrEmpty($env:NEXUM_DEPLOY_REEXECED)) {
    git diff --quiet $before $after -- (Split-Path -Leaf $PSCommandPath)
    if ($LASTEXITCODE -ne 0) {
        Write-Host '==> deploy script changed in this pull - re-running the updated version' -ForegroundColor Cyan
        $env:NEXUM_DEPLOY_REEXECED = '1'
        try { & $PSCommandPath @args } finally { Remove-Item Env:NEXUM_DEPLOY_REEXECED -ErrorAction SilentlyContinue }
        exit $LASTEXITCODE
    }
}

Invoke-Step '[2/4] docker compose build' { docker compose @compose build }
# up -d reconciles (only changed services are recreated); --remove-orphans also
# drops containers for services deleted from the compose files. Scoped to this
# compose project, so a separate stack (e.g. QA) is untouched.
Invoke-Step '[3/4] docker compose up -d' { docker compose @compose up -d --remove-orphans }

# Reclaim disk from images this build superseded. Dangling-only (no -a), so it
# never touches an in-use image. Called directly (not via Invoke-Step) so a
# non-zero exit is non-fatal and can't fail an otherwise-good deploy.
Write-Host '==> [4/4] prune dangling images and stale build cache' -ForegroundColor Cyan
docker image prune -f
# Build cache nothing has used for a week: old dependency installs from
# earlier lockfiles, a GB or two each, that no build will reuse. Cache a
# recent build touched is kept, so the next build stays fast. BUILD_CACHE_KEEP
# (in the environment or .env, e.g. 24h) keeps it for that long instead.
$keep = $env:BUILD_CACHE_KEEP
if ([string]::IsNullOrEmpty($keep) -and (Test-Path .env)) {
    $line = Get-Content .env | Where-Object { $_ -match '^BUILD_CACHE_KEEP=' } | Select-Object -Last 1
    if ($line) { $keep = ($line -replace '^BUILD_CACHE_KEEP=', '').Trim().Trim('"', "'") }
}
if ([string]::IsNullOrEmpty($keep)) {
    $keep = '168h'
} elseif ($keep -notmatch '^([0-9]+[hms])+$') {
    Write-Host "==> BUILD_CACHE_KEEP=$keep isn't a duration like 24h; keeping a week" -ForegroundColor Yellow
    $keep = '168h'
}
docker builder prune -f --filter "until=$keep"

Write-Host '==> done. Container status:' -ForegroundColor Green
docker compose @compose ps
