#!/usr/bin/env bash
# ==============================================================================
# Rental-P2P-MVP - Read-Only Production Status Script
# ==============================================================================
# Usage:
#   bash scripts/status.sh
#
# Displays active release, per-service container/image digests, health,
# restart counts, host CPU/RAM/disk, internal & public HTTP checks,
# available rollback targets, and log directory. Never prints secrets or PII.
# ==============================================================================

set -euo pipefail

APP_DIR="${RENTAL_APP_DIR:-/opt/Rental-P2P-MVP}"
SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
RESOLVER_SCRIPT="${SCRIPT_DIR}/lib/docker_image_resolver.py"
STATE_DIR="${RENTAL_DEPLOY_STATE_DIR:-${HOME}/rental-deploy}"
PUBLIC_BASE_URL="${RENTAL_PUBLIC_URL:-https://rental.thanquocthinh.id.vn}"

ACTIVE_RELEASE_FILE="${STATE_DIR}/state/active-release.json"
MANIFEST_DIR="${STATE_DIR}/manifests"
BACKUP_DIR="${STATE_DIR}/backups"
LOG_DIR="${STATE_DIR}/logs"

echo "=================================================================="
echo " Rental-P2P-MVP Production Status ($(date -u +"%Y-%m-%dT%H:%M:%SZ"))"
echo " Host: $(hostname) | App Dir: ${APP_DIR}"
echo "=================================================================="

echo ""
echo "1. Active Release"
if [ -f "${ACTIVE_RELEASE_FILE}" ]; then
  python3 - "${ACTIVE_RELEASE_FILE}" <<'PY'
import json, sys
d = json.load(open(sys.argv[1], encoding="utf-8"))
print(f"  Action          : {d.get('action', 'unknown')}")
print(f"  Commit / Target : {d.get('commitSha', 'unknown')}")
print(f"  Repository      : {d.get('repository', 'n/a')}")
print(f"  Deployed At     : {d.get('deployedAt', 'unknown')}")
print(f"  Compose Project : {d.get('composeProject', 'unknown')}")
print(f"  Pre-Backup ID   : {d.get('preDeployBackupId', 'none')}")
PY
else
  echo "  No active GHCR release recorded yet (pre-migration local runtime)."
fi

echo ""
echo "2. Containers, Health, Restarts & Image Digests"
python3 - "${RESOLVER_SCRIPT}" <<'PY'
import importlib.util, json, pathlib, subprocess, sys

resolver_path = sys.argv[1]
resolver = None
if pathlib.Path(resolver_path).is_file():
    spec = importlib.util.spec_from_file_location("docker_image_resolver", resolver_path)
    resolver = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(resolver)

services = [
    "rental_p2p_nginx",
    "rental_p2p_backend",
    "rental_p2p_worker",
    "rental_p2p_rabbitmq",
    "rental_p2p_cloudflared",
]

print(f"  {'CONTAINER':<24} {'STATE':<10} {'HEALTH':<10} {'RESTARTS':<9} {'PORTS':<10} IMAGE_DIGEST / ID")
for cname in services:
    p = subprocess.run(["docker", "inspect", cname], capture_output=True, text=True)
    if p.returncode != 0:
        print(f"  {cname:<24} {'MISSING':<10} {'-':<10} {'-':<9} {'-':<10} -")
        continue
    c = json.loads(p.stdout)[0]
    state = (c.get("State") or {}).get("Status", "?")
    health = ((c.get("State") or {}).get("Health") or {}).get("Status", "none")
    restarts = c.get("RestartCount", 0)
    ports = (c.get("NetworkSettings") or {}).get("Ports") or {}
    has_host_port = any(v for v in ports.values() if v)
    port_flag = "PUBLISHED!" if has_host_port else "internal"
    img_id = c.get("Image", "")
    manifest_digest = ((c.get("ImageManifestDescriptor") or {}).get("digest") or "")
    digest_display = manifest_digest or img_id[:19]
    if resolver is not None:
        info = resolver.resolve_container_image(cname)
        img = info.get("image") or {}
        rd = img.get("repoDigests") or []
        if rd:
            digest_display = rd[0]
        elif info.get("resolved") and info.get("resolvedRef"):
            suffix = manifest_digest[:19] if manifest_digest else img_id[:19]
            digest_display = f"{info['resolvedRef']} ({suffix})"
    else:
        pi = subprocess.run(["docker", "image", "inspect", img_id], capture_output=True, text=True)
        if pi.returncode == 0 and pi.stdout.strip():
            img = json.loads(pi.stdout)[0]
            rd = img.get("RepoDigests") or []
            if rd:
                digest_display = rd[0]
            else:
                tags = img.get("RepoTags") or []
                digest_display = f"{tags[0] if tags else 'local'} ({img_id[:19]})"
    print(f"  {cname:<24} {state:<10} {health:<10} {str(restarts):<9} {port_flag:<10} {digest_display}")
PY

echo ""
echo "3. Host Resources (CPU / RAM / Disk)"
uptime 2>/dev/null | sed 's/^/  Load: /' || true
free -h 2>/dev/null | sed 's/^/  /' || true
df -h "${APP_DIR}" 2>/dev/null | sed 's/^/  /' || true

echo ""
echo "4. Internal & Public HTTP Checks"
if docker exec rental_p2p_nginx nginx -t >/dev/null 2>&1; then
  echo "  [PASS] nginx -t"
else
  echo "  [FAIL] nginx -t"
fi

if docker exec rental_p2p_backend node -e "fetch('http://127.0.0.1:' + (process.env.PORT || 5000) + '/').then((r) => process.exit(r.ok ? 0 : 1)).catch(() => process.exit(1))" >/dev/null 2>&1; then
  echo "  [PASS] Internal backend GET /"
else
  echo "  [FAIL] Internal backend GET /"
fi

if docker exec rental_p2p_backend node -e "fetch('http://127.0.0.1:' + (process.env.PORT || 5000) + '/api/items/categories').then(async (r) => { if (!r.ok) process.exit(1); await r.json(); }).catch(() => process.exit(1))" >/dev/null 2>&1; then
  echo "  [PASS] Internal backend GET /api/items/categories (JSON)"
else
  echo "  [FAIL] Internal backend GET /api/items/categories"
fi

HOME_CODE="$(curl -sS -o /dev/null -w '%{http_code}' --max-time 10 "${PUBLIC_BASE_URL}/" 2>/dev/null || echo "000")"
API_CODE="$(curl -sS -o /dev/null -w '%{http_code}' --max-time 10 "${PUBLIC_BASE_URL}/api/items/categories" 2>/dev/null || echo "000")"
echo "  Public GET ${PUBLIC_BASE_URL}/ -> HTTP ${HOME_CODE}"
echo "  Public GET ${PUBLIC_BASE_URL}/api/items/categories -> HTTP ${API_CODE}"

echo ""
echo "5. Available Rollback Targets"
echo "  Cached GHCR manifests (${MANIFEST_DIR}):"
if [ -d "${MANIFEST_DIR}" ] && compgen -G "${MANIFEST_DIR}/*.json" >/dev/null; then
  ls -1t "${MANIFEST_DIR}"/*.json | head -n 10 | sed 's/^/    /'
else
  echo "    (none)"
fi

echo "  Pre-deploy local snapshots (${BACKUP_DIR}):"
if [ -d "${BACKUP_DIR}" ] && compgen -G "${BACKUP_DIR}/*/snapshot.json" >/dev/null; then
  ls -1dt "${BACKUP_DIR}"/* | head -n 10 | sed 's/^/    /'
else
  echo "    (none)"
fi

echo "  Legacy local rollback tags:"
docker images --format '    {{.Repository}}:{{.Tag}} ({{.ID}})' | grep -E 'rollback-pre-|rental-rollback-' || echo "    (none)"

echo ""
echo "6. Release Logs Location"
echo "  ${LOG_DIR}"
if [ -d "${LOG_DIR}" ] && compgen -G "${LOG_DIR}/*.log" >/dev/null; then
  ls -1t "${LOG_DIR}"/*.log | head -n 5 | sed 's/^/    /'
fi
