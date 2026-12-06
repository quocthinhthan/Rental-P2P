#!/usr/bin/env bash
# ==============================================================================
# Rental-P2P-MVP - Production Registry-Based Deployment Script
# ==============================================================================
# Usage:
#   bash scripts/deploy.sh --check
#   bash scripts/deploy.sh --release <FULL_40_CHAR_COMMIT_SHA> [options]
#
# Options:
#   --check                       Run pre-flight checks only (no changes)
#   --release <FULL_COMMIT_SHA>   Deploy a specific completed release manifest
#   --manifest <PATH>             Use a local release-manifest.json file
#   --owner <GHCR_OWNER>          Lowercase GHCR owner (overrides GHCR_OWNER env)
#   --services <svc1,svc2>        Optional explicit subset of app services (backend,nginx,worker)
#   --allow-non-prod-host         Allow running outside hostname 'rental-vps'
#   --yes                         Skip interactive confirmation prompt (for tmux/nohup after review)
#   -h, --help                    Show help
#
# Security & safety guarantees:
# - Never builds Docker images on the VPS (--no-build)
# - Never runs git reset --hard, docker compose down, or docker prune
# - Never touches RabbitMQ persistent volume, MongoDB, Cloudinary, or .env.prod secrets
# - Never prints secret values
# - Stores locks, manifests, backups, state, and logs outside the Git repository
# ==============================================================================

set -euo pipefail

APP_DIR="${RENTAL_APP_DIR:-/opt/Rental-P2P-MVP}"
SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
RESOLVER_SCRIPT="${SCRIPT_DIR}/lib/docker_image_resolver.py"
EXPECTED_HOSTNAME="${RENTAL_EXPECTED_HOSTNAME:-rental-vps}"
STATE_DIR="${RENTAL_DEPLOY_STATE_DIR:-${HOME}/rental-deploy}"
COMPOSE_FILE="${APP_DIR}/docker-compose.registry.yml"
ENV_FILE="${APP_DIR}/.env.prod"
PUBLIC_BASE_URL="${RENTAL_PUBLIC_URL:-https://rental.thanquocthinh.id.vn}"
MIN_FREE_DISK_KB="${RENTAL_MIN_FREE_DISK_KB:-2097152}" # 2 GiB

LOCK_DIR="${STATE_DIR}/locks"
MANIFEST_DIR="${STATE_DIR}/manifests"
BACKUP_DIR="${STATE_DIR}/backups"
RELEASE_STATE_DIR="${STATE_DIR}/state"
LOG_DIR="${STATE_DIR}/logs"
LOCK_FILE="${LOCK_DIR}/deploy.lock"
ACTIVE_RELEASE_FILE="${RELEASE_STATE_DIR}/active-release.json"
HISTORY_FILE="${RELEASE_STATE_DIR}/history.jsonl"

MODE=""
RELEASE_SHA=""
MANIFEST_PATH=""
GHCR_OWNER_ARG="${GHCR_OWNER:-}"
EXPLICIT_SERVICES=""
ALLOW_NON_PROD_HOST="false"
AUTO_YES="false"
TMP_MANIFEST_CID=""

cleanup() {
  if [ -n "${TMP_MANIFEST_CID:-}" ]; then
    docker rm -f "${TMP_MANIFEST_CID}" >/dev/null 2>&1 || true
    TMP_MANIFEST_CID=""
  fi
}
trap cleanup EXIT

REQUIRED_ENV_VARS=(
  JWT_SECRET
  MONGO_URI
  FRONTEND_URL
  CLOUDFLARE_TUNNEL_TOKEN
  RABBITMQ_URI
  RABBITMQ_DEFAULT_USER
  RABBITMQ_DEFAULT_PASS
  CLOUDINARY_CLOUD_NAME
  CLOUDINARY_API_KEY
  CLOUDINARY_API_SECRET
  EMAIL_HOST
  EMAIL_PORT
  EMAIL_USER
  EMAIL_PASS
)

APP_SERVICES=(backend nginx worker)

usage() {
  sed -n '2,25p' "$0"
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

require_cmd() {
  command -v "$1" >/dev/null 2>&1 || fail "Missing required command: $1"
}

parse_args() {
  if [ "$#" -eq 0 ]; then
    usage
    exit 1
  fi

  while [ "$#" -gt 0 ]; do
    case "$1" in
      --check)
        MODE="check"
        shift
        ;;
      --release)
        [ "$#" -ge 2 ] || fail "--release requires a full 40-char commit SHA"
        MODE="deploy"
        RELEASE_SHA="$2"
        shift 2
        ;;
      --manifest)
        [ "$#" -ge 2 ] || fail "--manifest requires a file path"
        MANIFEST_PATH="$2"
        shift 2
        ;;
      --owner)
        [ "$#" -ge 2 ] || fail "--owner requires a GHCR owner name"
        GHCR_OWNER_ARG="$2"
        shift 2
        ;;
      --services)
        [ "$#" -ge 2 ] || fail "--services requires a comma-separated list (backend,nginx,worker)"
        EXPLICIT_SERVICES="$2"
        shift 2
        ;;
      --allow-non-prod-host)
        ALLOW_NON_PROD_HOST="true"
        shift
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

  if [ -z "${MODE}" ]; then
    fail "Specify either --check or --release <FULL_COMMIT_SHA>"
  fi
}

setup_state_dirs() {
  mkdir -p "${LOCK_DIR}" "${MANIFEST_DIR}" "${BACKUP_DIR}" "${RELEASE_STATE_DIR}" "${LOG_DIR}"
}

acquire_lock() {
  exec 9>"${LOCK_FILE}"
  if ! flock -n 9; then
    fail "Another deployment or rollback is currently in progress (lock: ${LOCK_FILE})."
  fi
  printf '%s pid=%s mode=%s\n' "$(date -u +"%Y-%m-%dT%H:%M:%SZ")" "$$" "${MODE}" >&9
}

check_environment() {
  log "Checking host environment, directory, and Docker access..."
  require_cmd docker
  require_cmd python3
  require_cmd flock
  require_cmd curl
  require_cmd df
  require_cmd free

  local current_host
  current_host="$(hostname -s 2>/dev/null || hostname)"
  if [ "${current_host}" != "${EXPECTED_HOSTNAME}" ]; then
    if [ "${ALLOW_NON_PROD_HOST}" = "true" ]; then
      warn "Running on hostname '${current_host}' (expected '${EXPECTED_HOSTNAME}') due to --allow-non-prod-host."
    else
      fail "Unexpected hostname '${current_host}' (expected '${EXPECTED_HOSTNAME}'). Pass --allow-non-prod-host only if intentional."
    fi
  fi

  [ -d "${APP_DIR}" ] || fail "Deployment directory not found: ${APP_DIR}"
  [ -f "${COMPOSE_FILE}" ] || fail "Registry Compose file not found: ${COMPOSE_FILE}"
  [ -f "${ENV_FILE}" ] || fail "Production env file not found: ${ENV_FILE}"
  [ -f "${RESOLVER_SCRIPT}" ] || fail "Image resolver helper not found: ${RESOLVER_SCRIPT}"

  docker info >/dev/null 2>&1 || fail "Cannot communicate with Docker daemon. Check docker group / permissions."
  docker compose version >/dev/null 2>&1 || fail "Docker Compose v2 plugin is required."

  local free_kb
  free_kb="$(df -Pk "${APP_DIR}" | awk 'NR==2 {print $4}')"
  if [ "${free_kb}" -lt "${MIN_FREE_DISK_KB}" ]; then
    fail "Insufficient free disk space on ${APP_DIR}: $((free_kb / 1024)) MiB available, require at least $((MIN_FREE_DISK_KB / 1024)) MiB."
  fi
  log "Disk space OK: $((free_kb / 1024)) MiB free on ${APP_DIR}."

  local mem_summary
  mem_summary="$(free -m | awk '/^Mem:/ {printf "RAM total=%sMiB avail=%sMiB", $2, $7} /^Swap:/ {printf " | Swap total=%sMiB free=%sMiB", $2, $4}')"
  log "Host memory: ${mem_summary}"
}

check_env_file_vars() {
  log "Checking required environment variable names in ${ENV_FILE} (values are never printed)..."
  python3 - "${ENV_FILE}" "${REQUIRED_ENV_VARS[@]}" <<'PY'
import pathlib, sys

env_path = pathlib.Path(sys.argv[1])
required = sys.argv[2:]
present = {}

for raw in env_path.read_text(encoding="utf-8").splitlines():
    line = raw.strip()
    if not line or line.startswith("#") or "=" not in line:
        continue
    k, v = line.split("=", 1)
    k = k.strip()
    v = v.strip().strip('"').strip("'")
    present[k] = bool(v)

missing = [k for k in required if not present.get(k, False)]
if missing:
    print("Missing or empty required env vars:", ", ".join(missing), file=sys.stderr)
    sys.exit(1)

print(f"Verified {len(required)} required env variables are non-empty.")
PY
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

infer_ghcr_owner() {
  if [ -n "${GHCR_OWNER_ARG}" ]; then
    printf '%s' "${GHCR_OWNER_ARG}" | tr '[:upper:]' '[:lower:]'
    return 0
  fi
  if [ -f "${ACTIVE_RELEASE_FILE}" ]; then
    local from_state
    from_state="$(python3 - "${ACTIVE_RELEASE_FILE}" <<'PY'
import json, sys
try:
    d = json.load(open(sys.argv[1], encoding="utf-8"))
    repo = d.get("repository", "")
    if "/" in repo:
        print(repo.split("/", 1)[0].lower())
except Exception:
    pass
PY
)"
    if [ -n "${from_state}" ]; then
      printf '%s' "${from_state}"
      return 0
    fi
  fi
  return 1
}

fetch_or_locate_manifest() {
  if [ -n "${MANIFEST_PATH}" ]; then
    [ -f "${MANIFEST_PATH}" ] || fail "Specified manifest file not found: ${MANIFEST_PATH}"
    cp "${MANIFEST_PATH}" "${MANIFEST_DIR}/${RELEASE_SHA}.json"
    MANIFEST_PATH="${MANIFEST_DIR}/${RELEASE_SHA}.json"
    return 0
  fi

  if [ -f "${MANIFEST_DIR}/${RELEASE_SHA}.json" ]; then
    MANIFEST_PATH="${MANIFEST_DIR}/${RELEASE_SHA}.json"
    log "Using cached release manifest: ${MANIFEST_PATH}"
    return 0
  fi

  local owner
  owner="$(infer_ghcr_owner || true)"
  if [ -z "${owner}" ]; then
    fail "Release manifest not found locally at ${MANIFEST_DIR}/${RELEASE_SHA}.json and GHCR owner is unknown. Pass --owner <canonical-owner-lowercase> or --manifest <path>."
  fi

  local manifest_img="ghcr.io/${owner}/rental-release-manifest:${RELEASE_SHA}"
  log "Pulling release manifest package ${manifest_img}..."
  docker pull --platform linux/amd64 "${manifest_img}" >/dev/null \
    || fail "Failed to pull release manifest ${manifest_img}. Ensure GHCR login is configured and the release workflow completed."

  local tmp_file="${MANIFEST_DIR}/${RELEASE_SHA}.json.tmp"
  TMP_MANIFEST_CID="$(docker create --platform linux/amd64 "${manifest_img}" /noop 2>/dev/null || docker create "${manifest_img}")"
  docker cp "${TMP_MANIFEST_CID}:/release-manifest.json" "${tmp_file}" \
    || fail "Failed to extract /release-manifest.json from ${manifest_img}"
  mv "${tmp_file}" "${MANIFEST_DIR}/${RELEASE_SHA}.json"
  docker rm -f "${TMP_MANIFEST_CID}" >/dev/null 2>&1 || true
  TMP_MANIFEST_CID=""
  MANIFEST_PATH="${MANIFEST_DIR}/${RELEASE_SHA}.json"
  log "Extracted release manifest to ${MANIFEST_PATH}"
}

validate_manifest() {
  log "Validating release manifest ${MANIFEST_PATH} for commit ${RELEASE_SHA}..."
  python3 - "${MANIFEST_PATH}" "${RELEASE_SHA}" <<'PY'
import json, re, sys

path, expected_sha = sys.argv[1], sys.argv[2]
if not re.fullmatch(r"[0-9a-f]{40}", expected_sha):
    print(f"Invalid commit SHA '{expected_sha}': must be 40 lowercase hex chars.", file=sys.stderr)
    sys.exit(1)

data = json.load(open(path, encoding="utf-8"))
if data.get("schemaVersion") != 1:
    print("Unsupported manifest schemaVersion.", file=sys.stderr)
    sys.exit(1)
if data.get("status") != "complete":
    print(f"Manifest status is '{data.get('status')}', expected 'complete'. Refusing incomplete release.", file=sys.stderr)
    sys.exit(1)
if data.get("commitSha") != expected_sha:
    print(f"Manifest commitSha '{data.get('commitSha')}' does not match requested '{expected_sha}'.", file=sys.stderr)
    sys.exit(1)
if data.get("architecture") != "linux/amd64":
    print(f"Manifest architecture '{data.get('architecture')}' does not match required 'linux/amd64'.", file=sys.stderr)
    sys.exit(1)

images = data.get("images", {})
for svc in ("backend", "nginx", "worker"):
    entry = images.get(svc)
    if not isinstance(entry, dict):
        print(f"Missing image entry for service '{svc}'.", file=sys.stderr)
        sys.exit(1)
    ref = entry.get("reference", "")
    digest = entry.get("digest", "")
    if not ref.startswith("ghcr.io/") or "@sha256:" not in ref or not digest.startswith("sha256:"):
        print(f"Invalid immutable image reference for '{svc}': {ref}", file=sys.stderr)
        sys.exit(1)

print("Release manifest validation PASSED.")
PY
}

validate_release_configs_match_manifest() {
  local nginx_conf_name
  nginx_conf_name="$(awk -F= '/^NGINX_CONF_FILE=/{print $2; exit}' "${ENV_FILE}" | tr -d '"' | tr -d "'" || true)"
  nginx_conf_name="${nginx_conf_name:-nginx.tunnel.conf}"
  log "Verifying local Compose and Nginx configs (${nginx_conf_name}) match release manifest checksums..."
  python3 - "${MANIFEST_PATH}" "${APP_DIR}" "${nginx_conf_name}" <<'PY'
import hashlib, json, pathlib, sys

manifest_path, app_dir, nginx_conf_name = sys.argv[1:4]
data = json.load(open(manifest_path, encoding="utf-8"))
checksums = data.get("configChecksums") or {}
if not checksums:
    print("Manifest has no configChecksums; skipping checksum parity check.")
    sys.exit(0)

mismatches = []
for rel_path, expected in checksums.items():
    if rel_path.startswith("nginx/") and rel_path != f"nginx/{nginx_conf_name}":
        continue
    full = pathlib.Path(app_dir) / rel_path
    if not full.is_file():
        mismatches.append(f"{rel_path}: missing on disk")
        continue
    actual = hashlib.sha256(full.read_bytes()).hexdigest()
    if actual != expected:
        mismatches.append(f"{rel_path}: disk={actual[:12]} != release={expected[:12]}")

if mismatches:
    print("Config parity check FAILED (VPS files do not match target release commit):", file=sys.stderr)
    for m in mismatches:
        print(f"  - {m}", file=sys.stderr)
    print(f"Sync repository to commit {data.get('commitSha')} before deploying.", file=sys.stderr)
    sys.exit(1)

print("Config parity check PASSED (Compose and Nginx configs match target release commit).")
PY
}

get_manifest_field() {
  python3 - "${MANIFEST_PATH}" "$1" <<'PY'
import json, sys
data = json.load(open(sys.argv[1], encoding="utf-8"))
cur = data
for part in sys.argv[2].split("."):
    cur = cur[part]
print(cur)
PY
}

# Resolve canonical digest info for a local image or containerd image store entry
inspect_image_digests_json() {
  local target="$1"
  python3 "${RESOLVER_SCRIPT}" inspect-image "${target}"
}

snapshot_and_backup_production() {
  local backup_id="$1"
  local bdir="${BACKUP_DIR}/${backup_id}"
  mkdir -p "${bdir}"
  log "Snapshotting live production state and tagging rollback images into ${bdir}..."

  local nginx_conf_name
  nginx_conf_name="$(awk -F= '/^NGINX_CONF_FILE=/{print $2; exit}' "${ENV_FILE}" | tr -d '"' | tr -d "'" || true)"
  nginx_conf_name="${nginx_conf_name:-nginx.tunnel.conf}"
  local nginx_conf_path="${APP_DIR}/nginx/${nginx_conf_name}"
  local nginx_conf_sha=""
  if [ -f "${nginx_conf_path}" ]; then
    cp "${nginx_conf_path}" "${bdir}/${nginx_conf_name}"
    nginx_conf_sha="$(sha256sum "${nginx_conf_path}" | awk '{print $1}')"
  fi

  cp "${COMPOSE_FILE}" "${bdir}/docker-compose.registry.yml"
  if [ -f "${APP_DIR}/docker-compose.prod.yml" ]; then
    cp "${APP_DIR}/docker-compose.prod.yml" "${bdir}/docker-compose.prod.yml"
  fi

  # Resolve, tag, and post-tag verify every running application container image
  # NOTE: Docker repository names must be lowercase; keep backup_id in the tag segment.
  local svc cname resolved_json resolved_ref match_method c_img_id m_digest c_plat rollback_tag
  for svc in "${APP_SERVICES[@]}"; do
    cname="rental_p2p_${svc}"
    if docker inspect "${cname}" >/dev/null 2>&1; then
      if ! resolved_json="$(python3 "${RESOLVER_SCRIPT}" resolve-container "${cname}")"; then
        fail "Failed to resolve a verified local image for running container ${cname}. Aborting backup (no partial snapshot will be recorded)."
      fi
      resolved_ref="$(python3 -c 'import json,sys; print(json.loads(sys.argv[1]).get("resolvedRef",""))' "${resolved_json}")"
      match_method="$(python3 -c 'import json,sys; print(json.loads(sys.argv[1]).get("matchMethod",""))' "${resolved_json}")"
      c_img_id="$(python3 -c 'import json,sys; print(json.loads(sys.argv[1]).get("containerImageId",""))' "${resolved_json}")"
      m_digest="$(python3 -c 'import json,sys; print(json.loads(sys.argv[1]).get("manifestDigest",""))' "${resolved_json}")"
      c_plat="$(python3 -c 'import json,sys; print(json.loads(sys.argv[1]).get("platform","linux/amd64"))' "${resolved_json}")"
      [ -n "${resolved_ref}" ] || fail "Resolved image reference for ${cname} is empty. Aborting backup."

      rollback_tag="rental-rollback-${svc}:${backup_id}"
      docker tag "${resolved_ref}" "${rollback_tag}" \
        || fail "Failed to tag ${resolved_ref} as ${rollback_tag} for ${cname}."

      if ! python3 "${RESOLVER_SCRIPT}" verify-tag "${rollback_tag}" "${c_img_id}" "${m_digest}" "${c_plat}" >/dev/null; then
        fail "Post-tag verification FAILED for ${rollback_tag} (container ${cname}). Aborting before writing snapshot."
      fi
      log "Tagged & verified backup image for ${svc}: ${rollback_tag} <- ${resolved_ref} (method=${match_method}, manifest=${m_digest:-n/a})"
    fi
  done

  local git_head=""
  git_head="$(git -C "${APP_DIR}" rev-parse HEAD 2>/dev/null || echo unknown)"

  python3 - "${bdir}/snapshot.json" "${backup_id}" "${COMPOSE_PROJECT}" "${nginx_conf_name}" "${nginx_conf_sha}" "${ACTIVE_RELEASE_FILE}" "${git_head}" "${RESOLVER_SCRIPT}" <<'PY'
import datetime, importlib.util, json, os, pathlib, sys

out_path, backup_id, project, nginx_conf, nginx_sha, active_file, git_head, resolver_path = sys.argv[1:9]

spec = importlib.util.spec_from_file_location("docker_image_resolver", resolver_path)
resolver = importlib.util.module_from_spec(spec)
spec.loader.exec_module(resolver)

services = {}
for svc in ("backend", "nginx", "worker", "rabbitmq", "cloudflared"):
    cname = f"rental_p2p_{svc}"
    info = resolver.resolve_container_image(cname)
    if not info.get("present"):
        services[svc] = {"present": False}
        continue

    is_app = svc in ("backend", "nginx", "worker")
    if is_app and not info.get("resolved"):
        print(f"Snapshot aborted: unresolved running image for app service {svc}", file=sys.stderr)
        sys.exit(1)

    img = info.get("image") or {}
    rollback_tag = f"rental-rollback-{svc}:{backup_id}" if is_app else ""
    services[svc] = {
        "present": True,
        "containerName": cname,
        "status": info.get("status", ""),
        "startedAt": info.get("startedAt", ""),
        "health": info.get("health", "none"),
        "restartCount": info.get("restartCount", 0),
        "configImage": info.get("configImage", ""),
        "imageId": info.get("containerImageId", ""),
        "manifestDigest": info.get("manifestDigest", ""),
        "resolvedImageRef": info.get("resolvedRef", ""),
        "resolutionMethod": info.get("matchMethod", ""),
        "indexId": img.get("id", ""),
        "repoDigests": img.get("repoDigests") or [],
        "repoTags": img.get("repoTags") or [],
        "ociRevision": img.get("revision", ""),
        "rollbackTag": rollback_tag,
    }

prev_active = None
if pathlib.Path(active_file).is_file():
    try:
        prev_active = json.loads(pathlib.Path(active_file).read_text(encoding="utf-8"))
    except Exception:
        prev_active = None

snapshot = {
    "schemaVersion": 1,
    "status": "complete",
    "backupId": backup_id,
    "createdAt": datetime.datetime.now(datetime.timezone.utc).strftime("%Y-%m-%dT%H:%M:%SZ"),
    "composeProject": project,
    "repoGitHeadAtSnapshot": git_head,
    "nginxConfFile": nginx_conf,
    "nginxConfSha256": nginx_sha,
    "previousActiveRelease": prev_active,
    "services": services,
}
tmp_out = f"{out_path}.tmp"
pathlib.Path(tmp_out).write_text(json.dumps(snapshot, indent=2) + "\n", encoding="utf-8")
os.replace(tmp_out, out_path)
PY
  log "Snapshot written to ${bdir}/snapshot.json"
}

pull_release_images() {
  local ref
  for svc in "${APP_SERVICES[@]}"; do
    ref="$(get_manifest_field "images.${svc}.reference")"
    log "Pulling ${svc} image: ${ref}"
    docker pull --platform linux/amd64 "${ref}" \
      || fail "Failed to pull ${svc} image ${ref}. Aborting before modifying any running container."
  done
  log "All release images pulled successfully."
}

determine_changed_services() {
  if [ -n "${EXPLICIT_SERVICES}" ]; then
    IFS=',' read -r -a CHANGED_SERVICES <<< "${EXPLICIT_SERVICES}"
    for s in "${CHANGED_SERVICES[@]}"; do
      case "${s}" in
        backend|nginx|worker) ;;
        *) fail "Invalid service in --services: '${s}'. Only backend,nginx,worker are allowed." ;;
      esac
    done
    return 0
  fi

  CHANGED_SERVICES=()
  local svc cname target_ref target_digest pulled_info running_container_info match
  for svc in "${APP_SERVICES[@]}"; do
    cname="rental_p2p_${svc}"
    target_ref="$(get_manifest_field "images.${svc}.reference")"
    target_digest="$(get_manifest_field "images.${svc}.digest")"

    if ! docker inspect "${cname}" >/dev/null 2>&1; then
      CHANGED_SERVICES+=("${svc}")
      continue
    fi

    pulled_info="$(inspect_image_digests_json "${target_ref}")"
    running_container_info="$(python3 "${RESOLVER_SCRIPT}" resolve-container "${cname}" 2>/dev/null || echo '{}')"

    match="$(python3 - "${running_container_info}" "${pulled_info}" "${target_digest}" <<'PY'
import json, sys
c = json.loads(sys.argv[1])
p = json.loads(sys.argv[2])
target_digest = sys.argv[3]
r = c.get("image") or {}
running_manifest = c.get("manifestDigest") or ""
running_ids = {x for x in (c.get("containerImageId"), r.get("id")) if x}
running_digests = {x for x in (running_manifest, r.get("descriptorDigest")) if x}
running_digests.update(r.get("manifestDigests") or [])

pulled_digests = {x for x in (target_digest, p.get("descriptorDigest")) if x}
pulled_digests.update(p.get("manifestDigests") or [])

# Match by local config/image Id, containerd manifest/descriptor digest, or RepoDigests
if p.get("id") and p["id"] in running_ids:
    print("SAME")
    sys.exit(0)
if running_digests & pulled_digests:
    print("SAME")
    sys.exit(0)
for d in r.get("repoDigests") or []:
    if d.endswith("@" + target_digest):
        print("SAME")
        sys.exit(0)
print("CHANGED")
PY
)"
    if [ "${match}" = "CHANGED" ]; then
      CHANGED_SERVICES+=("${svc}")
    else
      log "Service '${svc}' already runs target image digest (${target_digest}); skipping recreation."
    fi
  done

  # Also include nginx if bind-mounted Nginx config changed compared to active release
  local nginx_conf_name nginx_conf_path current_nginx_sha prev_nginx_sha
  nginx_conf_name="$(awk -F= '/^NGINX_CONF_FILE=/{print $2; exit}' "${ENV_FILE}" | tr -d '"' | tr -d "'" || true)"
  nginx_conf_name="${nginx_conf_name:-nginx.tunnel.conf}"
  nginx_conf_path="${APP_DIR}/nginx/${nginx_conf_name}"
  if [ -f "${nginx_conf_path}" ] && [ -f "${ACTIVE_RELEASE_FILE}" ]; then
    current_nginx_sha="$(sha256sum "${nginx_conf_path}" | awk '{print $1}')"
    prev_nginx_sha="$(python3 -c "import json,sys; print(json.load(open(sys.argv[1])).get('nginxConfSha256',''))" "${ACTIVE_RELEASE_FILE}" 2>/dev/null || true)"
    if [ -n "${prev_nginx_sha}" ] && [ "${current_nginx_sha}" != "${prev_nginx_sha}" ]; then
      case " ${CHANGED_SERVICES[*]} " in
        *" nginx "*) ;;
        *)
          log "Detected change in bind-mounted Nginx config (${nginx_conf_name}); scheduling nginx recreation."
          CHANGED_SERVICES+=("nginx")
          ;;
      esac
    fi
  fi
}

wait_for_health() {
  local max_wait=90
  local elapsed=0

  log "Waiting for backend healthcheck and container stability..."
  while [ "${elapsed}" -lt "${max_wait}" ]; do
    local b_status b_health n_status w_status
    b_status="$(docker inspect --format '{{.State.Status}}' rental_p2p_backend 2>/dev/null || echo missing)"
    b_health="$(docker inspect --format '{{if .State.Health}}{{.State.Health.Status}}{{else}}none{{end}}' rental_p2p_backend 2>/dev/null || echo missing)"
    n_status="$(docker inspect --format '{{.State.Status}}' rental_p2p_nginx 2>/dev/null || echo missing)"
    w_status="$(docker inspect --format '{{.State.Status}}' rental_p2p_worker 2>/dev/null || echo missing)"

    if [ "${b_status}" = "running" ] && [ "${b_health}" = "healthy" ] && [ "${n_status}" = "running" ] && [ "${w_status}" = "running" ]; then
      log "All application containers are running and backend is healthy."
      return 0
    fi
    sleep 3
    elapsed=$((elapsed + 3))
  done

  warn "Timed out waiting for healthy state (backend=${b_status:-?}/${b_health:-?}, nginx=${n_status:-?}, worker=${w_status:-?})."
  return 1
}

verify_deployment() {
  log "Running post-deploy verification checks..."

  # 1. Nginx configuration test
  docker exec rental_p2p_nginx nginx -t >/dev/null 2>&1 \
    || { warn "Nginx config test failed."; return 1; }
  log "PASS: nginx -t"

  # 2. Internal backend root & categories API check
  docker exec rental_p2p_backend node -e "fetch('http://127.0.0.1:' + (process.env.PORT || 5000) + '/api/items/categories').then(async (r) => { if (!r.ok) process.exit(1); await r.json(); }).catch(() => process.exit(1))" \
    || { warn "Internal backend /api/items/categories check failed."; return 1; }
  log "PASS: internal backend /api/items/categories (HTTP 200 JSON)"

  # 3. Verify zero host ports published
  local published_ports
  published_ports="$(docker ps --filter 'name=rental_p2p_' --format '{{.Names}} {{.Ports}}' | grep -E '0\.0\.0\.0:|:::' || true)"
  if [ -n "${published_ports}" ]; then
    warn "SECURITY INVARIANT VIOLATION: Published host ports detected: ${published_ports}"
    return 1
  fi
  log "PASS: zero host ports published"

  # 4. Public HTTP checks through Cloudflare Tunnel
  local home_code api_code
  home_code="$(curl -sS -o /dev/null -w '%{http_code}' --max-time 15 "${PUBLIC_BASE_URL}/" || echo "000")"
  if [ "${home_code}" != "200" ]; then
    warn "Public homepage check returned HTTP ${home_code} (expected 200)."
    return 1
  fi
  log "PASS: public homepage ${PUBLIC_BASE_URL}/ -> HTTP 200"

  api_code="$(curl -sS -o /dev/null -w '%{http_code}' --max-time 15 "${PUBLIC_BASE_URL}/api/items/categories" || echo "000")"
  if [ "${api_code}" != "200" ]; then
    warn "Public categories API check returned HTTP ${api_code} (expected 200)."
    return 1
  fi
  log "PASS: public API ${PUBLIC_BASE_URL}/api/items/categories -> HTTP 200"
}

record_active_release() {
  local backup_id="$1"
  local deployed_services_csv="$2"
  local nginx_conf_name nginx_conf_sha=""
  nginx_conf_name="$(awk -F= '/^NGINX_CONF_FILE=/{print $2; exit}' "${ENV_FILE}" | tr -d '"' | tr -d "'" || true)"
  nginx_conf_name="${nginx_conf_name:-nginx.tunnel.conf}"
  if [ -f "${APP_DIR}/nginx/${nginx_conf_name}" ]; then
    nginx_conf_sha="$(sha256sum "${APP_DIR}/nginx/${nginx_conf_name}" | awk '{print $1}')"
  fi
  python3 - "${MANIFEST_PATH}" "${ACTIVE_RELEASE_FILE}" "${HISTORY_FILE}" "${backup_id}" "${deployed_services_csv}" "${COMPOSE_PROJECT}" "${nginx_conf_sha}" <<'PY'
import datetime, json, pathlib, sys

manifest_path, active_path, history_path, backup_id, svc_csv, project, nginx_sha = sys.argv[1:8]
manifest = json.loads(pathlib.Path(manifest_path).read_text(encoding="utf-8"))
now = datetime.datetime.now(datetime.timezone.utc).strftime("%Y-%m-%dT%H:%M:%SZ")

record = {
    "schemaVersion": 1,
    "deployedAt": now,
    "action": "deploy",
    "composeProject": project,
    "commitSha": manifest["commitSha"],
    "repository": manifest["repository"],
    "architecture": manifest["architecture"],
    "manifestPath": manifest_path,
    "preDeployBackupId": backup_id,
    "nginxConfSha256": nginx_sha,
    "deployedServices": [s for s in svc_csv.split(",") if s],
    "images": manifest["images"],
}
pathlib.Path(active_path).write_text(json.dumps(record, indent=2) + "\n", encoding="utf-8")
with pathlib.Path(history_path).open("a", encoding="utf-8") as fh:
    fh.write(json.dumps(record) + "\n")
PY
  log "Recorded active release ${RELEASE_SHA} in ${ACTIVE_RELEASE_FILE}."
}

main() {
  parse_args "$@"
  setup_state_dirs
  acquire_lock

  local ts
  ts="$(date -u +"%Y%m%dT%H%M%SZ")"
  local log_file="${LOG_DIR}/deploy-${ts}.log"
  # Close lock fd 9 in tee subprocess so it never holds deploy.lock
  exec > >(exec 9>&-; tee -a "${log_file}") 2>&1

  log "=== Rental P2P Deployment (${MODE}) | Log: ${log_file} ==="
  check_environment
  check_env_file_vars

  COMPOSE_PROJECT="$(detect_compose_project)"
  log "Detected Docker Compose project name: ${COMPOSE_PROJECT}"

  if [ "${MODE}" = "check" ]; then
    log "Validating ${COMPOSE_FILE} with placeholder image references (no secrets printed)..."
    NGINX_IMAGE_REF="ghcr.io/check/rental-nginx@sha256:0000000000000000000000000000000000000000000000000000000000000000" \
    BACKEND_IMAGE_REF="ghcr.io/check/rental-backend@sha256:0000000000000000000000000000000000000000000000000000000000000000" \
    WORKER_IMAGE_REF="ghcr.io/check/rental-worker@sha256:0000000000000000000000000000000000000000000000000000000000000000" \
    docker compose -p "${COMPOSE_PROJECT}" -f "${COMPOSE_FILE}" --env-file "${ENV_FILE}" config -q
    log "PRE-FLIGHT CHECK PASSED. No changes were made."
    exit 0
  fi

  fetch_or_locate_manifest
  validate_manifest
  validate_release_configs_match_manifest

  local release_env_file="${RELEASE_STATE_DIR}/release-${RELEASE_SHA}.env"
  {
    printf 'BACKEND_IMAGE_REF=%s\n' "$(get_manifest_field "images.backend.reference")"
    printf 'NGINX_IMAGE_REF=%s\n' "$(get_manifest_field "images.nginx.reference")"
    printf 'WORKER_IMAGE_REF=%s\n' "$(get_manifest_field "images.worker.reference")"
  } > "${release_env_file}"
  chmod 600 "${release_env_file}"

  log "Validating Compose configuration with target release images..."
  docker compose -p "${COMPOSE_PROJECT}" -f "${COMPOSE_FILE}" --env-file "${ENV_FILE}" --env-file "${release_env_file}" config -q

  pull_release_images
  determine_changed_services

  if [ "${#CHANGED_SERVICES[@]}" -eq 0 ]; then
    log "All application services (backend, nginx, worker) already match release ${RELEASE_SHA}. Nothing to recreate."
    exit 0
  fi

  local changed_csv
  changed_csv="$(IFS=','; echo "${CHANGED_SERVICES[*]}")"
  echo ""
  echo "================ DEPLOYMENT SCOPE ================"
  echo "  Compose project : ${COMPOSE_PROJECT}"
  echo "  Target release  : ${RELEASE_SHA}"
  echo "  Services to update : ${changed_csv}"
  echo "  Services untouched : rabbitmq, cloudflared (and unchanged app services)"
  echo "  Backend image   : $(get_manifest_field "images.backend.reference")"
  echo "  Nginx image     : $(get_manifest_field "images.nginx.reference")"
  echo "  Worker image    : $(get_manifest_field "images.worker.reference")"
  echo "=================================================="
  echo ""

  if [ "${AUTO_YES}" != "true" ]; then
    read -r -p "Proceed with production deployment? Type 'DEPLOY' to confirm: " confirm
    if [ "${confirm}" != "DEPLOY" ]; then
      log "Deployment cancelled by operator."
      exit 0
    fi
  fi

  # Protect in-flight deployment from SSH disconnect (SIGHUP) after confirmation
  trap '' HUP

  local backup_id="${ts}-pre-${RELEASE_SHA:0:7}"
  snapshot_and_backup_production "${backup_id}"

  log "Deploying services (${changed_csv}) with --no-build --no-deps..."
  if ! docker compose -p "${COMPOSE_PROJECT}" -f "${COMPOSE_FILE}" \
       --env-file "${ENV_FILE}" --env-file "${release_env_file}" \
       up -d --no-build --no-deps "${CHANGED_SERVICES[@]}"; then
    warn "Docker Compose deployment failed!"
    echo ""
    echo ">>> ROLLBACK INSTRUCTIONS:"
    echo "    bash scripts/rollback.sh --release ${backup_id}"
    exit 1
  fi

  if ! wait_for_health || ! verify_deployment; then
    warn "Post-deploy verification FAILED! Active release state was NOT updated."
    echo ""
    echo ">>> ROLLBACK INSTRUCTIONS:"
    echo "    bash scripts/rollback.sh --release ${backup_id}"
    echo "    (Inspect logs: docker logs --tail 100 rental_p2p_backend ; ${log_file})"
    exit 1
  fi

  record_active_release "${backup_id}" "${changed_csv}"
  log "=== DEPLOYMENT SUCCEEDED for release ${RELEASE_SHA} ==="
}

main "$@"
