# Rental P2P MVP — Production CI/CD & Deployment Guide (GitHub Actions + GHCR)

> **Official Production Workflow (`VERIFIED` on 2026-12-06):**  
> Registry-based deployment via **GitHub Actions + GHCR + `docker-compose.registry.yml` + `scripts/deploy.sh`** is the official production release workflow on `rental-vps` (`/opt/Rental-P2P-MVP`).  
> **Do NOT build Docker images directly on `rental-vps` for normal releases.** The legacy root `/opt/Rental-P2P-MVP/deploy.sh` (untracked on VPS) is deprecated for normal releases; `docker-compose.prod.yml` is retained strictly for legacy/emergency recovery.
>
> **Status labels used in this document:**
> - **VERIFIED**: Observed and verified on production VPS `rental-vps` (`/opt/Rental-P2P-MVP`) and GitHub Actions.
> - **IMPLEMENTED IN REPO**: Present in repository; not yet executed live on production.
> - **TODO**: Not yet executed or still pending verification (e.g., live rollback drill).
> - **OUT OF SCOPE (MVP)**: Explicitly deferred by project owner (database backup automation and staging environment).

---

## 1. Verified Production Baseline (`2026-12-06`)

| Item | Verified State | Status |
| --- | --- | --- |
| Active release | `ef582f4bc131c8064b6e32d822a71e6bcb8fb250` (`2026-12-06T07:58:03Z`) | **VERIFIED** |
| Pre-deployment backup | `20261206T075724Z-pre-ef582f4` (`snapshot.json` status: `VALID`) | **VERIFIED** |
| Backend container (`rental_p2p_backend`) | `healthy`, image ID `2e35d71ad16d` | **VERIFIED** |
| Nginx container (`rental_p2p_nginx`) | `running`, image ID `713ec5e7691d` | **VERIFIED** |
| Worker container (`rental_p2p_worker`) | `running`, image ID `60eb03a013d3` | **VERIFIED** |
| Infrastructure services (`rabbitmq`, `cloudflared`) | Untouched, no restart, existing runtime preserved | **VERIFIED** |
| GitHub Actions CI & Release Manifest | `CI` and `Build & Publish Docker Images` PASS; private GHCR pull verified on VPS | **VERIFIED** |
| Release state, manifests, backups & logs | Stored outside Git at `~/rental-deploy/` | **VERIFIED** |
| Partial/failed snapshot rejection | Previous failed snapshot rejected as non-valid rollback target | **VERIFIED** |
| Live rollback execution (`scripts/rollback.sh`) | Script implemented and unit-tested; **no live production rollback executed yet** | **TODO** |
| Database backup automation & staging env | Deferred during MVP per project owner decision | **OUT OF SCOPE (MVP)** |

---

## 2. CI/CD Architecture (`VERIFIED`)

Production builds run on GitHub-hosted Ubuntu runners. `rental-vps` (2 vCPU / 4 GB RAM) performs only authenticated GHCR pull, pre-deploy snapshot backup, `--no-build --no-deps` recreation, healthcheck/smoke tests, and rollback.

```mermaid
flowchart LR
    DEV[Local Dev / Feature Branch] -->|PR to dev or main| CI[GitHub Actions: CI<br/>.github/workflows/ci.yml]
    CI -->|Backend unit tests<br/>Frontend Vite build<br/>Worker syntax<br/>ShellCheck & Compose| MERGE[Merge to main<br/>Canonical Repo]
    MERGE -->|Push to main or<br/>workflow_dispatch| REL[GitHub Actions: Build & Publish<br/>.github/workflows/release-images.yml]
    REL -->|Verify exact commit<br/>Build linux/amd64 images| GHCR[(Private GHCR<br/>ghcr.io/owner/rental-*)]
    REL -->|After all 3 images succeed| MAN[Atomic Release Manifest<br/>GHCR package + Actions artifact]
    ADMIN[Project Owner<br/>SSH via Google Cloud IAP] -->|Manual CD| VPS[Google Cloud VPS: rental-vps<br/>/opt/Rental-P2P-MVP]
    GHCR -->|docker pull by @sha256 digest| VPS
    MAN -->|Extract release-manifest.json| VPS
```

### Security Invariants Preserved (`VERIFIED`)
- Manual CD only via Google Cloud IAP SSH; no GitHub Actions SSH access, no self-hosted runner, no GCP service accounts in GitHub.
- No production secrets in GitHub Actions, Docker build arguments, image layers, or frontend bundles.
- All 5 containers remain internal on `app-network` behind Cloudflare Tunnel `rentalhub-production` with zero host ports published.
- `rabbitmq` (`rabbitmq-data`) and `cloudflared` use `pull_policy: missing` and are never recreated by `scripts/deploy.sh` or `scripts/rollback.sh`.

---

## 3. Git Branch Convention & Workflows (`VERIFIED`)

- Feature/fix branches → PR to `dev` (runs `CI`).
- Release promotion → PR from `dev` to `main` (runs `CI`).
- Merge to `main` on the canonical repository (verified via Repository Variable `CANONICAL_REPOSITORY`) → runs `Build & Publish Docker Images` (`.github/workflows/release-images.yml`).
- Public Vite build variables (`PROD_REACT_APP_API_URL`, `PROD_REACT_APP_SOCKET_URL`, `PROD_REACT_APP_EKYC_MIRROR_LIVENESS`) contain public non-sensitive values only.
- All third-party Actions in `.github/workflows/{ci,release-images}.yml` are pinned to upstream-verified 40-char commit SHAs.
- Publishing uses GitHub's built-in `GITHUB_TOKEN` (`contents: read`, `packages: write` only on build/manifest jobs).

---

## 4. Standard Production Operations (Quick Reference)

### Check status & release logs
```bash
cd /opt/Rental-P2P-MVP
bash scripts/status.sh
ls -lt ~/rental-deploy/logs/
```
State and logs live outside Git at `~/rental-deploy/` (`state/active-release.json`, `state/history.jsonl`, `manifests/`, `backups/`, `logs/`, `locks/`).

### Deploy a new release (`VERIFIED`)
```bash
cd /opt/Rental-P2P-MVP
git fetch origin && git pull --ff-only origin main
bash scripts/deploy.sh --check
# Run inside tmux so SSH disconnects cannot interrupt deployment
tmux new -s deploy
cd /opt/Rental-P2P-MVP
bash scripts/deploy.sh --release <FULL_40_CHAR_COMMIT_SHA>
```
- `scripts/deploy.sh` verifies `docker-compose.registry.yml` and `nginx/nginx.tunnel.conf` checksums against the release manifest, pulls all 3 digest-pinned images before recreating any container, resolves & post-tag verifies running images (compatible with Docker Engine 29 containerd image store via `scripts/lib/docker_image_resolver.py`), writes an atomic `status: "complete"` snapshot, recreates only changed app services (`--no-build --no-deps`), and records `active-release.json` only after `nginx -t`, internal `/api/items/categories`, zero-published-port check, and public HTTPS checks pass.
- **Legacy files:** Do **not** use untracked root `/opt/Rental-P2P-MVP/deploy.sh` for normal releases. Keep `docker-compose.prod.yml` only for legacy/emergency recovery.

### Rollback procedure (`IMPLEMENTED IN REPO` — live rollback execution `TODO`)
```bash
cd /opt/Rental-P2P-MVP
bash scripts/rollback.sh --list
bash scripts/rollback.sh --release <PREVIOUS_FULL_SHA_OR_VALID_BACKUP_ID>
```
- `scripts/rollback.sh` accepts only complete/valid snapshots (e.g. `20261206T075724Z-pre-ef582f4`), cached GHCR manifests, or legacy local tags (`rollback-pre-c6bb6c1`), and rejects partial/failed snapshots.
- **Database limitation:** Application rollback does **not** revert MongoDB Atlas data/schema migrations and never modifies `.env.prod` secrets (`EKYC_ENCRYPTION_KEY`, `EKYC_HMAC_SECRET`, `JWT_SECRET`), Cloudinary, or `rabbitmq-data`. If a release flags `"breakingMigration": true`, `rollback.sh` blocks automatic rollback.

---

## 5. GHCR Token Expiration & Rotation

VPS pulls from private GHCR packages using a read-only token scoped strictly to `read:packages` (never `write:packages` or `repo`).

When the token nears expiration or `docker pull` returns `unauthorized` / `denied`:
1. Generate a new GitHub token with **ONLY `read:packages`** and set a rotation reminder.
2. Re-authenticate on `rental-vps` as `thinhskyduck`:
   ```bash
   read -rsp "GHCR read-only token: " GHCR_RO_TOKEN; echo
   printf '%s' "$GHCR_RO_TOKEN" | docker login ghcr.io -u <github-username> --password-stdin
   unset GHCR_RO_TOKEN
   ```
3. Revoke the expired/previous token on GitHub after confirming `bash scripts/deploy.sh --check` and image pulls succeed.

---

## 6. Build Caching, Secret Management & Retention

- **Build caching (`VERIFIED`):** GitHub Actions `setup-node` npm cache, BuildKit `--mount=type=cache,target=/root/.npm` in all 3 Dockerfiles, Buildx GHA layer cache (`type=gha`), and tightened `.dockerignore` files excluding `.env*`, keys, backups, `mobile/`, `docs/`, and unrelated workspaces.
- **Secret management (`VERIFIED`):** Production secrets remain exclusively in `/opt/Rental-P2P-MVP/.env.prod` (`chmod 600`). Never rotate `EKYC_ENCRYPTION_KEY` or `EKYC_HMAC_SECRET` without a re-encryption plan.
- **Retention:** `deploy.sh` and `rollback.sh` never auto-prune images or volumes. Retain recent GHCR releases and `20261206T075724Z-pre-ef582f4` until manual cleanup is explicitly approved.

---

## 7. Migration Incidents & Resolutions (`2026-12-06`)

| Incident | Root Cause | Resolution | Status |
| --- | --- | --- | --- |
| **ShellCheck CI failure** | `SC2259` in `scripts/deploy.sh` (`docker image inspect ... \| python3 - <<'PY'` caused heredoc to override piped stdin); `SC2034` unused `TARGET_MANIFEST_USED` in `scripts/rollback.sh`; `SC2076` quoted regex in `=~`. | Replaced pipe+heredoc with `subprocess.run` inside Python; persisted `TARGET_MANIFEST_USED` as `manifestPath` in rollback state/summary; replaced `=~` with `case`. | **VERIFIED (CI PASS)** |
| **Invalid pinned GitHub Actions SHAs** | `docker/setup-buildx-action`, `docker/login-action`, and `docker/build-push-action` SHAs in `release-images.yml` returned 404 on upstream repos during commit `89284d7`. | Audited all `uses:` refs via `git ls-remote --tags` + upstream `action.yml` HTTP 200 verification; pinned `setup-buildx-action@8d2750c...` (`v3.12.0`), `login-action@c94ce9f...` (`v3.7.0`), `build-push-action@10e90e3...` (`v6.19.2`). | **VERIFIED (Release PASS)** |
| **Containerd running-image backup failure** | On Docker Engine 29.10.0 (`containerd` snapshotter), `docker tag` on Worker container `.Image` (`sha256:fe1ee267...`) failed with `No such image` because the local image was indexed by OCI index ID (`sha256:1d541df2...`) with platform manifest `sha256:62ec1144...`. | Added `scripts/lib/docker_image_resolver.py` (verifies candidate local refs against full platform manifest digest without blindly falling back to `:latest`/`Config.Image`), added post-tag verification, atomic complete `snapshot.json`, partial snapshot rejection in `rollback.sh`, and 8 regression tests (`scripts/tests/test_docker_image_resolver.py`). | **VERIFIED on VPS (`ef582f4`)** |

---

## 8. Troubleshooting

| Symptom | Check | Action |
| --- | --- | --- |
| `release-images.yml` fails in `verify-gate` | `CANONICAL_REPOSITORY` variable or branch | Confirm `CANONICAL_REPOSITORY` matches `owner/repo` and run on `main`. |
| `deploy.sh` fails pulling from GHCR | Token expiration / `read:packages` scope | Re-run `docker login ghcr.io` with a valid read-only token (Section 5). |
| `deploy.sh` fails config parity check | VPS files behind target release commit | Run `git fetch origin && git pull --ff-only origin main` (or checkout target commit's Compose/Nginx files). |
| `deploy.sh` fails healthcheck after recreate | `docker logs --tail 100 rental_p2p_backend` & `~/rental-deploy/logs/` | Execute `bash scripts/rollback.sh --release <BACKUP_ID>` printed by the script. |
| `deploy.sh` reports lock held | `cat ~/rental-deploy/locks/deploy.lock` | Wait for active deploy to complete before taking action. |
