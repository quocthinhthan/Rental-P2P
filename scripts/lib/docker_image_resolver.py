#!/usr/bin/env python3
"""
Containerd- and legacy-compatible Docker image resolver for Rental-P2P-MVP.

Resolves a verified, locally taggable image reference for a running container
even on Docker Engine 29+ with the containerd image store, where container
`.Image` may be an inner platform config/image ID not directly accepted by
`docker image inspect` or `docker tag`.
"""

import json
import re
import subprocess
import sys
from typing import Any, Callable, Dict, List, Optional, Tuple

Runner = Callable[[List[str]], Tuple[int, str, str]]
FULL_SHA256_RE = re.compile(r"^sha256:[0-9a-f]{64}$")


def default_runner(cmd: List[str]) -> Tuple[int, str, str]:
    proc = subprocess.run(cmd, capture_output=True, text=True)
    return proc.returncode, proc.stdout, proc.stderr


def _run_json(cmd: List[str], runner: Runner) -> Optional[Any]:
    rc, out, _ = runner(cmd)
    raw = out.strip()
    if rc != 0 or not raw:
        return None
    try:
        return json.loads(raw)
    except json.JSONDecodeError:
        return None


def _inspect_image(ref: str, runner: Runner, platform: Optional[str] = None) -> Optional[Dict[str, Any]]:
    if not ref:
        return None
    cmd = ["docker", "image", "inspect"]
    if platform:
        cmd.extend(["--platform", platform])
    cmd.append(ref)
    arr = _run_json(cmd, runner)
    if isinstance(arr, list) and arr and isinstance(arr[0], dict):
        return arr[0]
    return None


def _extract_image_summary(img: Optional[Dict[str, Any]]) -> Dict[str, Any]:
    if not img:
        return {
            "id": "",
            "descriptorDigest": "",
            "manifestDigests": [],
            "repoDigests": [],
            "repoTags": [],
            "revision": "",
            "arch": "",
            "os": "",
        }
    labels = (img.get("Config") or {}).get("Labels") or {}
    descriptor = img.get("Descriptor") or {}
    manifest_digests: List[str] = []
    for m in img.get("Manifests") or []:
        if not isinstance(m, dict):
            continue
        for cand_d in (
            m.get("ID"),
            (m.get("Descriptor") or {}).get("digest"),
        ):
            if isinstance(cand_d, str) and cand_d and cand_d not in manifest_digests:
                manifest_digests.append(cand_d)
    return {
        "id": img.get("Id", ""),
        "descriptorDigest": descriptor.get("digest", ""),
        "manifestDigests": manifest_digests,
        "repoDigests": img.get("RepoDigests") or [],
        "repoTags": img.get("RepoTags") or [],
        "revision": labels.get("org.opencontainers.image.revision", ""),
        "arch": img.get("Architecture", ""),
        "os": img.get("Os", ""),
    }


def _platform_from_container(container: Dict[str, Any]) -> str:
    plat = (container.get("ImageManifestDescriptor") or {}).get("platform") or {}
    os_name = plat.get("os") or "linux"
    arch = plat.get("architecture") or "amd64"
    variant = plat.get("variant") or ""
    return f"{os_name}/{arch}/{variant}" if variant else f"{os_name}/{arch}"


def verify_image_matches_container(
    candidate_ref: str,
    container_image_id: str,
    manifest_digest: str,
    platform: str = "linux/amd64",
    runner: Runner = default_runner,
) -> Tuple[bool, str, Optional[Dict[str, Any]]]:
    """
    Verify that `candidate_ref` exists locally and cryptographically matches
    the running container's image ID or full platform manifest digest.
    Never trusts mutable tags like `:latest` without digest/ID verification.
    """
    img = _inspect_image(candidate_ref, runner)
    if not img:
        return False, "", None

    img_id = img.get("Id", "")
    desc_digest = (img.get("Descriptor") or {}).get("digest", "")
    repo_digests = img.get("RepoDigests") or []

    # 1. Exact Image ID match
    if container_image_id and img_id == container_image_id:
        return True, "image-id", img

    # 2. Direct Descriptor.digest match (single-platform containerd image)
    if manifest_digest and desc_digest == manifest_digest:
        return True, "descriptor-digest", img

    # 3. RepoDigests match against full manifest digest or image ID
    for rd in repo_digests:
        if not isinstance(rd, str):
            continue
        if manifest_digest and rd.endswith("@" + manifest_digest):
            return True, "repo-digest", img
        if container_image_id and rd.endswith("@" + container_image_id):
            return True, "repo-digest-id", img

    # 4. Containerd `Manifests` array in `docker image inspect`
    for m in img.get("Manifests") or []:
        if not isinstance(m, dict):
            continue
        m_id = m.get("ID", "")
        m_desc = (m.get("Descriptor") or {}).get("digest", "")
        m_cfg = ((m.get("ImageData") or {}).get("Config") or {}).get("digest", "")
        if manifest_digest and (m_id == manifest_digest or m_desc == manifest_digest):
            return True, "manifests-array-digest", img
        if container_image_id and (m_id == container_image_id or m_cfg == container_image_id):
            return True, "manifests-array-id", img

    # 5. Platform-specific `docker image inspect --platform <os>/<arch> <ref>`
    if platform and (manifest_digest or container_image_id):
        plat_img = _inspect_image(candidate_ref, runner, platform=platform)
        if plat_img:
            p_id = plat_img.get("Id", "")
            p_desc = (plat_img.get("Descriptor") or {}).get("digest", "")
            if container_image_id and p_id == container_image_id:
                return True, "platform-inspect-id", img
            if manifest_digest and p_desc == manifest_digest:
                return True, "platform-inspect-digest", img

    # 6. Local-only containerd index fallback: `docker image ls --tree --no-trunc <ref>`
    if manifest_digest and FULL_SHA256_RE.match(manifest_digest):
        rc, out, _ = runner(["docker", "image", "ls", "--tree", "--no-trunc", candidate_ref])
        if rc == 0 and manifest_digest in out:
            return True, "image-ls-tree-digest", img

    return False, "", img


def _list_local_candidates(config_image: str, runner: Runner) -> List[str]:
    candidates: List[str] = []
    seen = set()

    def add(ref: str) -> None:
        ref = (ref or "").strip()
        if not ref or ref == "<none>:<none>" or ref.startswith("<none>:"):
            return
        if ref not in seen:
            seen.add(ref)
            candidates.append(ref)

    # Prioritize Config.Image first (still cryptographically verified, never blindly trusted)
    add(config_image)

    rc, out, _ = runner(["docker", "images", "--no-trunc", "--format", "{{.ID}}\t{{.Repository}}:{{.Tag}}"])
    if rc == 0 and out.strip():
        ids: List[str] = []
        for line in out.splitlines():
            parts = line.split("\t", 1)
            if len(parts) != 2:
                continue
            img_id, repo_tag = parts[0].strip(), parts[1].strip()
            if repo_tag and "<none>" not in repo_tag:
                add(repo_tag)
            if img_id:
                ids.append(img_id)
        for img_id in ids:
            add(img_id)

    return candidates


def resolve_container_image(
    container_name: str,
    runner: Runner = default_runner,
) -> Dict[str, Any]:
    """
    Resolve a verified, locally taggable image reference for `container_name`.
    Returns a dict with `resolved: bool`, `resolvedRef`, `matchMethod`,
    `containerImageId`, `manifestDigest`, `configImage`, `platform`, `image`.
    """
    arr = _run_json(["docker", "inspect", container_name], runner)
    if not isinstance(arr, list) or not arr or not isinstance(arr[0], dict):
        return {
            "resolved": False,
            "present": False,
            "error": f"Container '{container_name}' not found.",
        }

    c = arr[0]
    container_image_id = c.get("Image", "") or ""
    manifest_digest = ((c.get("ImageManifestDescriptor") or {}).get("digest") or "")
    config_image = ((c.get("Config") or {}).get("Image") or "")
    platform = _platform_from_container(c)

    base = {
        "present": True,
        "containerName": container_name,
        "status": (c.get("State") or {}).get("Status", ""),
        "startedAt": (c.get("State") or {}).get("StartedAt", ""),
        "health": ((c.get("State") or {}).get("Health") or {}).get("Status", "none"),
        "restartCount": c.get("RestartCount", 0),
        "configImage": config_image,
        "containerImageId": container_image_id,
        "manifestDigest": manifest_digest,
        "platform": platform,
    }

    # Step 1: Direct container image ID (legacy Docker store & single-manifest containerd)
    if container_image_id:
        direct_img = _inspect_image(container_image_id, runner)
        if direct_img:
            return {
                **base,
                "resolved": True,
                "resolvedRef": container_image_id,
                "matchMethod": "direct-image-id",
                "image": _extract_image_summary(direct_img),
            }

    # Step 2: Candidate discovery + strict verification (never blindly accept :latest/Config.Image)
    if not container_image_id and not manifest_digest:
        return {
            **base,
            "resolved": False,
            "resolvedRef": "",
            "matchMethod": "",
            "image": _extract_image_summary(None),
            "error": f"Container '{container_name}' has neither Image ID nor ImageManifestDescriptor.digest.",
        }

    for cand in _list_local_candidates(config_image, runner):
        matched, method, img = verify_image_matches_container(
            candidate_ref=cand,
            container_image_id=container_image_id,
            manifest_digest=manifest_digest,
            platform=platform,
            runner=runner,
        )
        if matched:
            return {
                **base,
                "resolved": True,
                "resolvedRef": cand,
                "matchMethod": method,
                "image": _extract_image_summary(img),
            }

    return {
        **base,
        "resolved": False,
        "resolvedRef": "",
        "matchMethod": "",
        "image": _extract_image_summary(None),
        "error": (
            f"Unable to resolve a verified local image for container '{container_name}' "
            f"(containerImageId={container_image_id}, manifestDigest={manifest_digest}, configImage={config_image})."
        ),
    }


def _main(argv: List[str]) -> int:
    if len(argv) < 2:
        print("Usage: docker_image_resolver.py <resolve-container|verify-tag|inspect-image> ...", file=sys.stderr)
        return 2

    cmd = argv[1]
    if cmd == "resolve-container" and len(argv) == 3:
        res = resolve_container_image(argv[2])
        print(json.dumps(res))
        return 0 if res.get("resolved") else 1

    if cmd == "verify-tag" and len(argv) >= 5:
        tag_ref, c_img_id, m_digest = argv[2], argv[3], argv[4]
        platform = argv[5] if len(argv) >= 6 else "linux/amd64"
        ok, method, img = verify_image_matches_container(tag_ref, c_img_id, m_digest, platform=platform)
        print(json.dumps({"verified": ok, "matchMethod": method, "image": _extract_image_summary(img)}))
        return 0 if ok else 1

    if cmd == "inspect-image" and len(argv) == 3:
        img = _inspect_image(argv[2], default_runner)
        print(json.dumps(_extract_image_summary(img)))
        return 0

    print("Invalid arguments.", file=sys.stderr)
    return 2


if __name__ == "__main__":
    sys.exit(_main(sys.argv))
