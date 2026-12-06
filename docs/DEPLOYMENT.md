# Rental P2P MVP — Production CI/CD & Deployment Guide (GitHub Actions + GHCR)

> **Status labels used in this document:**
> - **VERIFIED**: Observed and verified on production VPS `rental-vps` (`/opt/Rental-P2P-MVP`).
> - **IMPLEMENTED IN REPO**: Workflows, Compose config, scripts, and docs committed/prepared locally in this repository; **not yet deployed on production**.
> - **TODO**: Pending project owner configuration, first workflow run, or production migration.
> - **PROPOSED**: Future improvement outside current MVP scope.

---

## 1. CI/CD Architecture (`IMPLEMENTED IN REPO`)

Production builds are offloaded from the 2 vCPU / 4 GB RAM VPS to GitHub-hosted Ubuntu runners. The VPS performs only image pull, healthchecked recreation, verification, and rollback.

```mermaid
flowchart LR
    DEV[Local Dev / Feature Branch] -->|PR to dev or main| CI[GitHub Actions: CI<br/>.github/workflows/ci.yml]
    CI -->|Backend unit tests<br/>Frontend Vite build<br/>Worker syntax<br/>Scripts & Compose check| MERGE[Merge to main<br/>Canonical Repo]
    MERGE -->|Push to main or<br/>workflow_dispatch| REL[GitHub Actions: Build & Publish<br/>.github/workflows/release-images.yml]
    REL -->|Verify exact commit<br/>Build linux/amd64 images| GHCR[(GitHub Container Registry<br/>ghcr.io/owner/rental-*)]
    REL -->|After all 3 images succeed| MAN[Atomic Release Manifest<br/>GHCR package + Actions artifact]
    ADMIN[Project Owner<br/>SSH via Google Cloud IAP] -->|Manual CD| VPS[Google Cloud VPS: rental-vps<br/>/opt/Rental-P2P-MVP]
    GHCR -->|docker pull by @sha256 digest| VPS
    MAN -->|Extract release-manifest.json| VPS
```

### Security Invariants Preserved (`VERIFIED` on VPS)
- No GitHub Actions SSH access to VPS; no self-hosted runner on production.
- No GCP service accounts or IAM keys stored in GitHub.
- No production secrets in GitHub Actions, Docker build arguments, image layers, or frontend bundles.
- All 5 production containers remain internal on `app-network` behind Cloudflare Tunnel `rentalhub-production` with zero host ports published.
- RabbitMQ (`rabbitmq-data`) and Cloudflared keep their existing VPS runtime images (`pull_policy: missing`).

---

## 2. Git Branch Convention

- Feature/fix branches → Pull Request into `dev` (triggers `CI`).
- Release promotion → Pull Request from `dev` into `main` (triggers `CI`).
- Merge to `main` on the **confirmed canonical repository** → triggers `Build & Publish Docker Images` (`release-images.yml`).
- Never push production releases directly from forks or unconfirmed mirror repositories.

> **Audit Note (`TODO`):** Local Git remote currently points to `Thinhskyduck/Rental-P2P-MVP`, while recent merge commits reference `quocthinhthan/*`. The project owner must explicitly confirm the canonical GitHub repository and set the repository variable `CANONICAL_REPOSITORY` before the first release run.

---

## 3. GitHub Actions Setup (`TODO` by Project Owner)

In the canonical GitHub repository, navigate to **Settings → Secrets and variables → Actions → Variables** and create:

| Variable Name | Required | Example Value | Notes |
| --- | --- | --- | --- |
| `CANONICAL_REPOSITORY` | **Yes** | `<owner>/Rental-P2P-MVP` | Hard gate: `release-images.yml` refuses to publish if unset or mismatched. |
| `PROD_REACT_APP_API_URL` | Optional | `https://rental.thanquocthinh.id.vn/api` | Public URL only (defaults to this value). |
| `PROD_REACT_APP_SOCKET_URL` | Optional | `https://rental.thanquocthinh.id.vn` | Public URL only (defaults to this value). |
| `PROD_REACT_APP_EKYC_MIRROR_LIVENESS` | Optional | `false` | Public boolean flag (defaults to `false`). |

**Do NOT add production secrets** (`MONGO_URI`, `JWT_SECRET`, `EKYC_ENCRYPTION_KEY`, `EKYC_HMAC_SECRET`, `CLOUDFLARE_TUNNEL_TOKEN`, `VIETTEL_AI_TOKEN`, `EMAIL_PASS`, etc.) to GitHub Actions Secrets. They remain exclusively in `/opt/Rental-P2P-MVP/.env.prod` on `rental-vps`.

### Workflows Overview (`IMPLEMENTED IN REPO`)
1. `.github/workflows/ci.yml`:
   - Triggers on PR to `dev`/`main` and push to `dev`.
   - Runs isolated backend `npm test` (in-memory mocks, no DB/RabbitMQ/Viettel AI), frontend `npm run build`, worker `node --check worker.js`, shell syntax (`bash -n` + `shellcheck`), YAML validation, and `docker compose config -q`.
   - Third-party actions are pinned to full 40-char commit SHAs.
2. `.github/workflows/release-images.yml` (`Build & Publish Docker Images`):
   - Triggers on push to `main` and manual `workflow_dispatch`.
   - Verifies canonical repo + `refs/heads/main`, then runs tests/build on the **exact** commit SHA.
   - Builds `linux/amd64` images with Buildx + GitHub Actions cache and pushes:
     - `ghcr.io/<canonical-owner-lowercase>/rental-backend:<FULL_SHA>`
     - `ghcr.io/<canonical-owner-lowercase>/rental-nginx:<FULL_SHA>`
     - `ghcr.io/<canonical-owner-lowercase>/rental-worker:<FULL_SHA>`
   - Refuses to overwrite an existing tag if its OCI `revision` label does not match `GITHUB_SHA`.
   - Only after all 3 images succeed, publishes the atomic release manifest both as an Actions artifact (`release-manifest-<FULL_SHA>`) and as an OCI package `ghcr.io/<canonical-owner-lowercase>/rental-release-manifest:<FULL_SHA>`.

---

## 4. GHCR Package Permissions & Read-Only VPS Credentials (`TODO`)

- **Publishing from Actions:** Uses GitHub's built-in `GITHUB_TOKEN` with `contents: read` and `packages: write` (no PAT required).
- **Pulling from VPS (`rental-vps`):**
  - If GHCR packages are **private** (recommended for MVP), create a **Fine-grained Personal Access Token** (or classic PAT scoped strictly to `read:packages` only) under the canonical owner account:
    1. GitHub → Settings → Developer settings → Personal access tokens → Tokens (classic) → Generate new token.
    2. Select **ONLY** `read:packages` (do NOT grant `write:packages`, `repo`, or `delete:packages`).
    3. Set an expiration date and record a rotation reminder.
  - On `rental-vps`, log in once as the deployment user (`thinhskyduck`):
    ```bash
    read -rsp "GHCR read-only token: " GHCR_RO_TOKEN; echo
    printf '%s' "$GHCR_RO_TOKEN" | docker login ghcr.io -u <github-username> --password-stdin
    unset GHCR_RO_TOKEN
    ```
  - Ensure each package (`rental-backend`, `rental-nginx`, `rental-worker`, `rental-release-manifest`) is linked to the canonical repository under **Package settings → Manage Actions access**.

---

## 5. First-Time Workflow Run & Production Migration (`TODO`)

1. Confirm canonical repository URL on both local and `rental-vps` (`git remote -v`).
2. Configure `CANONICAL_REPOSITORY` in GitHub Actions Variables.
3. Push/merge this CI/CD implementation into `dev` (verify `CI` passes), then merge into `main` (verify `Build & Publish Docker Images` passes and produces `release-manifest-<FULL_SHA>`).
4. On `rental-vps` (via Google Cloud IAP SSH):
   - Leave the existing untracked `/opt/Rental-P2P-MVP/deploy.sh` untouched until registry deployment is verified.
   - Pull the repo updates (`git fetch origin && git pull --ff-only origin main`).
   - Log in to GHCR with the read-only token.
   - Run pre-flight check (read-only):
     ```bash
     cd /opt/Rental-P2P-MVP
     bash scripts/deploy.sh --check
     ```
   - Inspect live status before first migration:
     ```bash
     bash scripts/status.sh
     ```
   - Deploy the first GHCR release inside `tmux` (so SSH disconnects cannot interrupt it):
     ```bash
     tmux new -s deploy
     cd /opt/Rental-P2P-MVP
     bash scripts/deploy.sh --owner <canonical-owner-lowercase> --release <FULL_40_CHAR_COMMIT_SHA>
     ```
   - `deploy.sh` automatically snapshots the **currently running `c6bb6c1` production runtime** (`b89a29ded3c3`, `b9bdc1a38087`, and current worker) into `~/rental-deploy/backups/<BACKUP_ID>/snapshot.json` and lowercase local tags `rental-rollback-{backend,nginx,worker}:<BACKUP_ID>` before recreating containers. (Note: the pre-existing `rollback-pre-c6bb6c1` tags represent the older release *before* `c6bb6c1`, not the current `c6bb6c1` runtime.)

---

## 6. Deploying a New Release

```bash
cd /opt/Rental-P2P-MVP
bash scripts/deploy.sh --check
bash scripts/deploy.sh --release <FULL_40_CHAR_COMMIT_SHA>
```

- Using `nohup` (after reviewing scope):
  ```bash
  nohup bash scripts/deploy.sh --release <FULL_40_CHAR_COMMIT_SHA> --yes > ~/rental-deploy/logs/nohup-deploy.out 2>&1 &
  tail -f ~/rental-deploy/logs/nohup-deploy.out
  ```
- Only services whose actual image digest changed are recreated (`--no-build --no-deps`). `rabbitmq` and `cloudflared` are never touched.
- Active release state is written to `~/rental-deploy/state/active-release.json` **only after** `nginx -t`, internal `/api/items/categories`, zero-published-port check, and public HTTPS checks all pass.

---

## 7. Rollback Procedure

List all available rollback targets (GHCR manifests, pre-deploy snapshots, and legacy `rollback-pre-c6bb6c1` tags):

```bash
cd /opt/Rental-P2P-MVP
bash scripts/rollback.sh --list
```

Roll back to a previous GHCR release, pre-deploy snapshot ID, or legacy pre-GHCR tag:

```bash
# Example 1: Roll back to a previous GHCR commit SHA
bash scripts/rollback.sh --release <PREVIOUS_FULL_COMMIT_SHA>

# Example 2: Roll back to the pre-deploy snapshot created right before a failed deploy (e.g. c6bb6c1 runtime)
bash scripts/rollback.sh --release <BACKUP_ID>

# Example 3: Roll back to older pre-c6bb6c1 legacy local images (only if reverting past c6bb6c1)
bash scripts/rollback.sh --release rollback-pre-c6bb6c1
```

### Database Rollback Limitations
- **Application rollback does NOT roll back MongoDB Atlas data or schema migrations.**
- `rollback.sh` never modifies MongoDB, Cloudinary, RabbitMQ `rabbitmq-data`, or `.env.prod` secrets (`EKYC_ENCRYPTION_KEY`, `EKYC_HMAC_SECRET`, `JWT_SECRET`).
- If a release includes a backward-incompatible migration, set `"breakingMigration": true` in the release manifest; `rollback.sh` will refuse automatic rollback and report a blocker so you can execute a manual MongoDB restore/forward-fix first.

---

## 8. Secret Management

- All runtime secrets live only in `/opt/Rental-P2P-MVP/.env.prod` (`chmod 600`), ignored by `.gitignore` and `.dockerignore`.
- `deploy.sh` checks that required variable names exist and are non-empty without ever printing their values.
- `EKYC_ENCRYPTION_KEY` and `EKYC_HMAC_SECRET` must **never** be rotated blindly without a data re-encryption plan, as existing `IdentityProfile` records depend on them.

---

## 9. Build Caching & Optimization (`IMPLEMENTED IN REPO`)

- **GitHub Actions `setup-node` cache:** Caches npm downloads per `package-lock.json` for `backend`, `frontend`, and `notification-worker`.
- **Docker BuildKit cache mounts:** All three Dockerfiles use `# syntax=docker/dockerfile:1.7` and `RUN --mount=type=cache,target=/root/.npm npm ci ...` to accelerate dependency installation across builds.
- **GitHub Actions Buildx cache:** `cache-from: type=gha,scope=rental-<svc>` / `cache-to: type=gha,mode=max,scope=rental-<svc>` caches Docker layers per service on GitHub runners.
- **Shrunk build contexts:** Root `.dockerignore` excludes `frontend/`, `notification-worker/`, `mobile/`, `docs/`, `nginx/`, `scripts/`, backups, and key/env files so `backend/Dockerfile` only sends `backend/` and `swagger.yaml`.
- **Unchanged business dependencies:** `package-lock.json`, Node.js `24-bookworm-slim`, `nginx:stable-alpine`, and CKEditor were not upgraded or replaced.

---

## 10. Release Retention & Disk Hygiene

- `deploy.sh` and `rollback.sh` **never** run `docker image prune`, `docker system prune`, or delete volumes automatically.
- Keep at least the last 3–5 GHCR releases and the pre-migration `rollback-pre-c6bb6c1` tags until the GHCR workflow is fully proven in production.
- State, manifests, backups, and logs live outside Git at `~/rental-deploy/` (`locks/`, `manifests/`, `backups/`, `state/`, `logs/`).
- Check disk and container health anytime with:
  ```bash
  bash scripts/status.sh
  ```

---

## 11. Troubleshooting

| Symptom | Check | Action |
| --- | --- | --- |
| `release-images.yml` fails in `verify-gate` | Missing or mismatched `CANONICAL_REPOSITORY` variable | Set `CANONICAL_REPOSITORY` in GitHub Repo Variables to exact `owner/repo` and re-run on `main`. |
| `deploy.sh` fails pulling from GHCR | Docker login expired or package private without `read:packages` | Re-run `docker login ghcr.io` with a read-only token and verify package access. |
| `deploy.sh` fails healthcheck after recreate | `docker logs --tail 100 rental_p2p_backend` | Run the printed `bash scripts/rollback.sh --release <BACKUP_ID>` command immediately. |
| `deploy.sh` reports lock held | `cat ~/rental-deploy/locks/deploy.lock` | Wait for active deploy to finish; verify no running `deploy.sh` process before investigating. |
| SSH disconnects during deploy | Run inside `tmux` or `nohup` | Reconnect via IAP SSH and run `tmux attach -t deploy` or inspect `~/rental-deploy/logs/`. |
