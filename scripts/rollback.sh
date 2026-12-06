#!/usr/bin/env bash
# ==============================================================================
# Rental-P2P-MVP - Production Rollback Script
# ==============================================================================
# Usage:
#   bash scripts/rollback.sh --list
#   bash scripts/rollback.sh --release <FULL_COMMIT_SHA | BACKUP_ID | LOCAL_TAG> [options]
#
# Supports rolling back to:
#   1. Any GHCR release manifest (40-char commit SHA)
#   2. Any pre-deploy local snapshot backup created by deploy.sh (e.g. 20261206T...-pre-xxxxxxx)
#   3. Legacy pre-GHCR local rollback tags (e.g. rollback-pre-c6bb6c1)
#
# Safety guarantees:
# - Never rebuilds images on the VPS
# - Never modifies .env.prod, EKYC_ENCRYPTION_KEY, EKYC_HMAC_SECRET, JWT_SECRET
# - Never touches MongoDB, Cloudinary, or RabbitMQ persistent volumes
# - Blocks rollback if a manifest flags breakingMigration=true unless explicitly overridden
# ==============================================================================

set -euo pipefail

APP_DIR="${RENTAL_APP_DIR:-/opt/Rental-P2P-MVP}"
SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
RESOLVER_SCRIPT="${SCRIPT_DIR}/lib/docker_image_resolver.py"
STATE_DIR="${RENTAL_DEPLOY_STATE_DIR:-${HOME}/rental-deploy}"
COMPOSE_FILE="${APP_DIR}/docker-compose.registry.yml"
ENV_FILE="${APP_DIR}/.env.prod"
PUBLIC_BASE_URL="${RENTAL_PUBLIC_URL:-https://rental.thanquocthinh.id.vn}"

LOCK_DIR="${STATE_DIR}/locks"
MANIFEST_DIR="${STATE_DIR}/manifests"
BACKUP_DIR="${STATE_DIR}/backups"
RELEASE_STATE_DIR="${STATE_DIR}/state"
LOG_DIR="${STATE_DIR}/logs"
LOCK_FILE="${LOCK_DIR}/deploy.lock"
ACTIVE_RELEASE_FILE="${RELEASE_STATE_DIR}/active-release.json"
HISTORY_FILE="${RELEASE_STATE_DIR}/history.jsonl"

MODE=""
TARGET_RELEASE=""
MANIFEST_PATH=""
AUTO_YES="false"

usage() {
  sed -n '2,22p' "$0"
}

log() {
  printf '[%s] %s\n' "$(date -u +"%Y-%m-%dT%H:%M:%SZ")" "$*"
}

warn() {
  printf '[%s] [WARN] %s\n' "$(date -u +"%Y-%m-%dT%H:%M:%SZ")" "$*" >&2
}

fail() {
  printf '[%s] [ERROR] %s\n' "$(date -u +"%Y-%m-%dT%H:%M:%SZ")" "$*" >&2
  exit 1
}

parse_args() {
  if [ "$#" -eq 0 ]; then
    usage
    exit 1
  fi
  while [ "$#" -gt 0 ]; do
    case "$1" in
      --list)
        MODE="list"
        shift
        ;;
      --release)
        [ "$#" -ge 2 ] || fail "--release requires a commit SHA, backup ID, or legacy rollback tag"
        MODE="rollback"
        TARGET_RELEASE="$2"
        shift 2
        ;;
      --manifest)
        [ "$#" -ge 2 ] || fail "--manifest requires a file path"
        MANIFEST_PATH="$2"
        shift 2
        ;;
      --yes)
        AUTO_YES="true"
        shift
        ;;
      -h|--help)
        usage
        exit 0
        ;;
      *)
        fail "Unknown argument: $1"
        ;;
    esac
  done
  [ -n "${MODE}" ] || fail "Specify either --list or --release <TARGET>"
}

detect_compose_project() {
  local detected=""
  for cname in rental_p2p_rabbitmq rental_p2p_cloudflared rental_p2p_backend rental_p2p_nginx rental_p2p_worker; do
    if docker inspect "${cname}" >/dev/null 2>&1; then
      detected="$(docker inspect --format '{{index .Config.Labels "com.docker.compose.project"}}' "${cname}" 2>/dev/null || true)"
      if [ -n "${detected}" ]; then
        printf '%s' "${detected}"
        return 0
      fi
    fi
  done
  basename "${APP_DIR}" | tr '[:upper:]' '[:lower:]'
}

list_targets() {
  echo "=== Active Release ==="
  if [ -f "${ACTIVE_RELEASE_FILE}" ]; then
    python3 - "${ACTIVE_RELEASE_FILE}" <<'PY'
import json, sys
d = json.load(open(sys.argv[1], encoding="utf-8"))
print(f"  Commit/Target : {d.get('commitSha', 'unknown')}")
print(f"  Deployed At   : {d.get('deployedAt', 'unknown')}")
print(f"  Pre-Backup ID : {d.get('preDeployBackupId', 'none')}")
PY
  else
    echo "  (No active GHCR release recorded yet — running legacy local images)"
  fi

  echo ""
  echo "=== Cached GHCR Release Manifests (${MANIFEST_DIR}) ==="
  if [ -d "${MANIFEST_DIR}" ] && compgen -G "${MANIFEST_DIR}/*.json" >/dev/null; then
    for mf in "${MANIFEST_DIR}"/*.json; do
      python3 - "${mf}" <<'PY'
import json, sys
d = json.load(open(sys.argv[1], encoding="utf-8"))
print(f"  {d.get('commitSha')}  builtAt={d.get('builtAt')}  breakingMigration={d.get('breakingMigration', False)}")
PY
    done
  else
    echo "  (none)"
  fi

  echo ""
  echo "=== Local Pre-Deploy Snapshots (${BACKUP_DIR}) ==="
  if [ -d "${BACKUP_DIR}" ] && compgen -G "${BACKUP_DIR}/*/snapshot.json" >/dev/null; then
    for sf in "${BACKUP_DIR}"/*/snapshot.json; do
      python3 - "${sf}" <<'PY'
import json, sys
d = json.load(open(sys.argv[1], encoding="utf-8"))
svcs = d.get("services", {})
status = d.get("status", "legacy")
complete = (status in ("complete", "legacy")) and all(
    (svcs.get(s) or {}).get("present") and ((svcs.get(s) or {}).get("rollbackTag") or (svcs.get(s) or {}).get("resolvedImageRef"))
    for s in ("backend", "nginx", "worker")
)
flag = "VALID" if complete else "INCOMPLETE"
b_id = ((svcs.get("backend") or {}).get("manifestDigest") or (svcs.get("backend") or {}).get("imageId", ""))[:19]
n_id = ((svcs.get("nginx") or {}).get("manifestDigest") or (svcs.get("nginx") or {}).get("imageId", ""))[:19]
w_id = ((svcs.get("worker") or {}).get("manifestDigest") or (svcs.get("worker") or {}).get("imageId", ""))[:19]
print(f"  {d.get('backupId')}  [{flag}]  createdAt={d.get('createdAt')}  backend={b_id} nginx={n_id} worker={w_id}")
PY
    done
  else
    echo "  (none)"
  fi

  echo ""
  echo "=== Legacy Local Rollback Docker Images ==="
  docker images --format '  {{.Repository}}:{{.Tag}}  id={{.ID}}  created={{.CreatedAt}}' | grep -E 'rollback-pre-|rental-rollback-' || echo "  (none found)"
}

check_breaking_migration_guard() {
  if [ -f "${ACTIVE_RELEASE_FILE}" ]; then
    local active_manifest
    active_manifest="$(python3 - "${ACTIVE_RELEASE_FILE}" <<'PY'
import json, sys
d = json.load(open(sys.argv[1], encoding="utf-8"))
print(d.get("manifestPath", ""))
PY
)"
    if [ -n "${active_manifest}" ] && [ -f "${active_manifest}" ]; then
      local is_breaking
      is_breaking="$(python3 - "${active_manifest}" <<'PY'
import json, sys
d = json.load(open(sys.argv[1], encoding="utf-8"))
print("true" if d.get("breakingMigration") else "false")
PY
)"
      if [ "${is_breaking}" = "true" ]; then
        fail "BLOCKER: Active release flags breakingMigration=true. Application rollback cannot automatically revert database schema/data changes. Execute the documented database recovery plan first."
      fi
    fi
  fi
}

resolve_target_images() {
  TARGET_KIND=""
  TARGET_COMPOSE_FILE="${COMPOSE_FILE}"
  TARGET_MANIFEST_USED=""
  TARGET_BACKEND_REF=""
  TARGET_NGINX_REF=""
  TARGET_WORKER_REF=""

  # Case 1: Explicit --manifest or cached GHCR manifest by 40-char SHA
  local candidate_manifest="${MANIFEST_PATH}"
  if [ -z "${candidate_manifest}" ] && [ -f "${MANIFEST_DIR}/${TARGET_RELEASE}.json" ]; then
    candidate_manifest="${MANIFEST_DIR}/${TARGET_RELEASE}.json"
  fi

  if [ -n "${candidate_manifest}" ] && [ -f "${candidate_manifest}" ]; then
    TARGET_KIND="ghcr-manifest"
    TARGET_MANIFEST_USED="${candidate_manifest}"
    TARGET_BACKEND_REF="$(python3 -c "import json,sys; print(json.load(open(sys.argv[1]))['images']['backend']['reference'])" "${candidate_manifest}")"
    TARGET_NGINX_REF="$(python3 -c "import json,sys; print(json.load(open(sys.argv[1]))['images']['nginx']['reference'])" "${candidate_manifest}")"
    TARGET_WORKER_REF="$(python3 -c "import json,sys; print(json.load(open(sys.argv[1]))['images']['worker']['reference'])" "${candidate_manifest}")"
    # Verify disk Compose & Nginx config match the target release manifest checksums
    local nginx_conf_name
    nginx_conf_name="$(awk -F= '/^NGINX_CONF_FILE=/{print $2; exit}' "${ENV_FILE}" | tr -d '"' | tr -d "'" || true)"
    nginx_conf_name="${nginx_conf_name:-nginx.tunnel.conf}"
    python3 - "${candidate_manifest}" "${APP_DIR}" "${nginx_conf_name}" <<'PY'
import hashlib, json, pathlib, sys
manifest_path, app_dir, nginx_conf_name = sys.argv[1:4]
data = json.load(open(manifest_path, encoding="utf-8"))
checksums = data.get("configChecksums") or {}
mismatches = []
for rel_path, expected in checksums.items():
    if rel_path.startswith("nginx/") and rel_path != f"nginx/{nginx_conf_name}":
        continue
    full = pathlib.Path(app_dir) / rel_path
    if not full.is_file() or hashlib.sha256(full.read_bytes()).hexdigest() != expected:
        mismatches.append(rel_path)
if mismatches:
    print("Config parity check FAILED for rollback target:", ", ".join(mismatches), file=sys.stderr)
    print(f"Sync those files to commit {data.get('commitSha')} before running rollback.", file=sys.stderr)
    sys.exit(1)
PY
    return 0
  fi

  # Case 2: Pre-deploy local snapshot backup ID
  local snapshot_file="${BACKUP_DIR}/${TARGET_RELEASE}/snapshot.json"
  if [ -f "${snapshot_file}" ]; then
    TARGET_KIND="local-snapshot"
    if [ -f "${BACKUP_DIR}/${TARGET_RELEASE}/docker-compose.registry.yml" ]; then
      TARGET_COMPOSE_FILE="${BACKUP_DIR}/${TARGET_RELEASE}/docker-compose.registry.yml"
    fi
    eval "$(python3 - "${snapshot_file}" <<'PY'
import json, shlex, sys
d = json.load(open(sys.argv[1], encoding="utf-8"))
status = d.get("status")
if status is not None and status != "complete":
    print(f"Refusing partial/incomplete snapshot '{d.get('backupId')}' (status={status}).", file=sys.stderr)
    sys.exit(1)
svcs = d.get("services", {})
for svc, var in (("backend", "TARGET_BACKEND_REF"), ("nginx", "TARGET_NGINX_REF"), ("worker", "TARGET_WORKER_REF")):
    s = svcs.get(svc) or {}
    if not s.get("present"):
        print(f"Refusing partial snapshot '{d.get('backupId')}': service '{svc}' is missing.", file=sys.stderr)
        sys.exit(1)
    ref = s.get("rollbackTag") or s.get("resolvedImageRef") or ""
    if not ref:
        print(f"Refusing partial snapshot '{d.get('backupId')}': service '{svc}' has no verified rollbackTag or resolvedImageRef.", file=sys.stderr)
        sys.exit(1)
    print(f"{var}={shlex.quote(ref)}")
PY
)" || fail "Snapshot '${TARGET_RELEASE}' is incomplete and cannot be used as a rollback target."
    return 0
  fi

  # Case 3: Legacy pre-GHCR local Docker tag (e.g. rollback-pre-c6bb6c1)
  local found_any="false"
  for svc in backend nginx worker; do
    local matched
    matched="$(docker images --format '{{.Repository}}:{{.Tag}}' | grep -E "(^|/|_|-)${svc}:${TARGET_RELEASE}$" | head -n 1 || true)"
    if [ -n "${matched}" ]; then
      found_any="true"
      case "${svc}" in
        backend) TARGET_BACKEND_REF="${matched}" ;;
        nginx) TARGET_NGINX_REF="${matched}" ;;
        worker) TARGET_WORKER_REF="${matched}" ;;
      esac
    else
      # Fallback to verified running image for services unchanged in that legacy release (e.g. worker)
      local cur_img=""
      if [ -f "${RESOLVER_SCRIPT}" ]; then
        cur_img="$(python3 "${RESOLVER_SCRIPT}" resolve-container "rental_p2p_${svc}" 2>/dev/null | python3 -c 'import json,sys; d=json.loads(sys.stdin.read() or "{}"); print(d.get("resolvedRef",""))' || true)"
      fi
      case "${svc}" in
        backend) TARGET_BACKEND_REF="${cur_img}" ;;
        nginx) TARGET_NGINX_REF="${cur_img}" ;;
        worker) TARGET_WORKER_REF="${cur_img}" ;;
      esac
    fi
  done

  if [ "${found_any}" = "true" ]; then
    TARGET_KIND="legacy-local-tag"
    return 0
  fi

  fail "Could not resolve rollback target '${TARGET_RELEASE}'. Run 'bash scripts/rollback.sh --list' to see available targets."
}

ensure_target_images_available() {
  local ref
  for ref in "${TARGET_BACKEND_REF}" "${TARGET_NGINX_REF}" "${TARGET_WORKER_REF}"; do
    [ -n "${ref}" ] || fail "One or more target rollback image references are empty."
    if docker image inspect "${ref}" >/dev/null 2>&1; then
      log "Verified local image present: ${ref}"
    elif [[ "${ref}" == ghcr.io/* ]]; then
      log "Pulling rollback image from GHCR: ${ref}"
      docker pull --platform linux/amd64 "${ref}" \
        || fail "Failed to pull rollback image ${ref}. Aborting without modifying running containers."
    else
      fail "Required local rollback image not found: ${ref}. Refusing to rebuild on VPS."
    fi
  done
}

verify_after_rollback() {
  log "Waiting for backend healthcheck after rollback..."
  local elapsed=0
  while [ "${elapsed}" -lt 90 ]; do
    local b_health n_status w_status
    b_health="$(docker inspect --format '{{if .State.Health}}{{.State.Health.Status}}{{else}}none{{end}}' rental_p2p_backend 2>/dev/null || echo missing)"
    n_status="$(docker inspect --format '{{.State.Status}}' rental_p2p_nginx 2>/dev/null || echo missing)"
    w_status="$(docker inspect --format '{{.State.Status}}' rental_p2p_worker 2>/dev/null || echo missing)"
    if [ "${b_health}" = "healthy" ] && [ "${n_status}" = "running" ] && [ "${w_status}" = "running" ]; then
      break
    fi
    sleep 3
    elapsed=$((elapsed + 3))
  done

  docker exec rental_p2p_nginx nginx -t >/dev/null 2>&1 || fail "Post-rollback nginx -t failed."
  docker exec rental_p2p_backend node -e "fetch('http://127.0.0.1:' + (process.env.PORT || 5000) + '/api/items/categories').then(async (r) => { if (!r.ok) process.exit(1); await r.json(); }).catch(() => process.exit(1))" \
    || fail "Post-rollback internal backend API check failed."

  local published_ports
  published_ports="$(docker ps --filter 'name=rental_p2p_' --format '{{.Names}} {{.Ports}}' | grep -E '0\.0\.0\.0:|:::' || true)"
  [ -z "${published_ports}" ] || fail "SECURITY INVARIANT VIOLATION: Published host ports detected after rollback: ${published_ports}"

  local home_code api_code
  home_code="$(curl -sS -o /dev/null -w '%{http_code}' --max-time 15 "${PUBLIC_BASE_URL}/" || echo "000")"
  api_code="$(curl -sS -o /dev/null -w '%{http_code}' --max-time 15 "${PUBLIC_BASE_URL}/api/items/categories" || echo "000")"
  [ "${home_code}" = "200" ] || fail "Post-rollback public homepage returned HTTP ${home_code}."
  [ "${api_code}" = "200" ] || fail "Post-rollback public categories API returned HTTP ${api_code}."
  log "PASS: Post-rollback healthcheck and smoke tests succeeded (homepage=200, categories=200)."
}

main() {
  parse_args "$@"
  mkdir -p "${LOCK_DIR}" "${MANIFEST_DIR}" "${BACKUP_DIR}" "${RELEASE_STATE_DIR}" "${LOG_DIR}"

  if [ "${MODE}" = "list" ]; then
    list_targets
    exit 0
  fi

  exec 9>"${LOCK_FILE}"
  flock -n 9 || fail "Another deployment or rollback is currently in progress (lock: ${LOCK_FILE})."

  local ts
  ts="$(date -u +"%Y%m%dT%H%M%SZ")"
  local log_file="${LOG_DIR}/rollback-${ts}.log"
  # Close lock fd 9 in tee subprocess so it never holds deploy.lock
  exec > >(exec 9>&-; tee -a "${log_file}") 2>&1

  [ -f "${COMPOSE_FILE}" ] || fail "Missing ${COMPOSE_FILE}"
  [ -f "${ENV_FILE}" ] || fail "Missing ${ENV_FILE}"

  check_breaking_migration_guard
  resolve_target_images
  ensure_target_images_available

  local project
  project="$(detect_compose_project)"

  echo ""
  echo "================ ROLLBACK SCOPE ================"
  echo "  Compose project : ${project}"
  echo "  Target release  : ${TARGET_RELEASE} (${TARGET_KIND})"
  if [ -n "${TARGET_MANIFEST_USED}" ]; then
    echo "  Manifest file   : ${TARGET_MANIFEST_USED}"
  fi
  echo "  Backend image   : ${TARGET_BACKEND_REF}"
  echo "  Nginx image     : ${TARGET_NGINX_REF}"
  echo "  Worker image    : ${TARGET_WORKER_REF}"
  echo "  Untouched       : rabbitmq, cloudflared, .env.prod secrets, MongoDB, Cloudinary"
  echo "  NOTE            : Application rollback does NOT revert database migrations."
  echo "================================================"
  echo ""

  if [ "${AUTO_YES}" != "true" ]; then
    read -r -p "Proceed with production rollback? Type 'ROLLBACK' to confirm: " confirm
    if [ "${confirm}" != "ROLLBACK" ]; then
      log "Rollback cancelled by operator."
      exit 0
    fi
  fi

  # Protect in-flight rollback from SSH disconnect (SIGHUP) after confirmation
  trap '' HUP

  local rb_env_file="${RELEASE_STATE_DIR}/rollback-${ts}.env"
  {
    printf 'BACKEND_IMAGE_REF=%s\n' "${TARGET_BACKEND_REF}"
    printf 'NGINX_IMAGE_REF=%s\n' "${TARGET_NGINX_REF}"
    printf 'WORKER_IMAGE_REF=%s\n' "${TARGET_WORKER_REF}"
  } > "${rb_env_file}"
  chmod 600 "${rb_env_file}"

  log "Applying rollback via Docker Compose (--no-build --no-deps) using ${TARGET_COMPOSE_FILE}..."
  docker compose -p "${project}" -f "${TARGET_COMPOSE_FILE}" --project-directory "${APP_DIR}" \
    --env-file "${ENV_FILE}" --env-file "${rb_env_file}" \
    up -d --no-build --no-deps backend nginx worker

  verify_after_rollback

  python3 - "${ACTIVE_RELEASE_FILE}" "${HISTORY_FILE}" "${TARGET_RELEASE}" "${TARGET_KIND}" "${project}" "${TARGET_BACKEND_REF}" "${TARGET_NGINX_REF}" "${TARGET_WORKER_REF}" "${TARGET_MANIFEST_USED}" <<'PY'
import datetime, json, pathlib, sys
active_path, history_path, target, kind, project, b_ref, n_ref, w_ref, manifest_path = sys.argv[1:10]
now = datetime.datetime.now(datetime.timezone.utc).strftime("%Y-%m-%dT%H:%M:%SZ")
record = {
    "schemaVersion": 1,
    "deployedAt": now,
    "action": "rollback",
    "rollbackKind": kind,
    "composeProject": project,
    "commitSha": target,
    "images": {
        "backend": {"reference": b_ref},
        "nginx": {"reference": n_ref},
        "worker": {"reference": w_ref},
    },
}
if manifest_path:
    record["manifestPath"] = manifest_path
pathlib.Path(active_path).write_text(json.dumps(record, indent=2) + "\n", encoding="utf-8")
with pathlib.Path(history_path).open("a", encoding="utf-8") as fh:
    fh.write(json.dumps(record) + "\n")
PY

  log "=== ROLLBACK SUCCEEDED to ${TARGET_RELEASE} (log: ${log_file}) ==="
}

main "$@"
