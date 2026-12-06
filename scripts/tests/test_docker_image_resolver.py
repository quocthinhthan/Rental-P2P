#!/usr/bin/env python3
"""
Focused regression tests for containerd & legacy Docker image resolution,
post-tag verification, and partial snapshot rejection.
"""

import json
import pathlib
import re
import subprocess
import sys
import tempfile
import unittest

SCRIPTS_DIR = pathlib.Path(__file__).resolve().parents[1]
sys.path.insert(0, str(SCRIPTS_DIR / "lib"))

import docker_image_resolver as resolver  # noqa: E402

# Exact verified production metadata from rental-vps (Docker Engine 29.10.0, containerd)
WORKER_CONTAINER_IMAGE_ID = "sha256:fe1ee267508f19e260a38734af6380c72b8f0c05b3738bad56259d6b2da2bdc6"
WORKER_MANIFEST_DIGEST = "sha256:62ec1144e7fea96fcbc5231ddac312558ee5a4850363b8620ce2398dff4c9040"
WORKER_INDEX_ID = "sha256:1d541df26a425c33d6e2828e72ec8d1e4326c4586061700487030deb0d84aed1"
WORKER_CONFIG_IMAGE = "rental-p2p-mvp-worker:latest"
MISMATCHED_MANIFEST_DIGEST = "sha256:aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa"


def _make_worker_container(config_image=WORKER_CONFIG_IMAGE):
    return [{
        "Id": "container-worker-001",
        "Image": WORKER_CONTAINER_IMAGE_ID,
        "ImageManifestDescriptor": {
            "mediaType": "application/vnd.oci.image.manifest.v1+json",
            "digest": WORKER_MANIFEST_DIGEST,
            "platform": {"architecture": "amd64", "os": "linux"},
        },
        "Config": {"Image": config_image},
        "State": {"Status": "running", "StartedAt": "2026-11-27T00:00:00Z"},
        "RestartCount": 0,
    }]


class TestDockerImageResolver(unittest.TestCase):
    def test_containerd_worker_resolves_via_manifests_array(self):
        """Production Worker scenario: container.Image fails inspect, local index matches via Manifests."""
        def fake_runner(cmd):
            if cmd == ["docker", "inspect", "rental_p2p_worker"]:
                return 0, json.dumps(_make_worker_container()), ""
            if cmd == ["docker", "image", "inspect", WORKER_CONTAINER_IMAGE_ID]:
                return 1, "", f"Error response from daemon: No such image: {WORKER_CONTAINER_IMAGE_ID}"
            if cmd == ["docker", "images", "--no-trunc", "--format", "{{.ID}}\t{{.Repository}}:{{.Tag}}"]:
                return 0, f"{WORKER_INDEX_ID}\t{WORKER_CONFIG_IMAGE}\n", ""
            if cmd == ["docker", "image", "inspect", WORKER_CONFIG_IMAGE]:
                return 0, json.dumps([{
                    "Id": WORKER_INDEX_ID,
                    "Descriptor": {"digest": WORKER_INDEX_ID},
                    "RepoTags": [WORKER_CONFIG_IMAGE],
                    "RepoDigests": [],
                    "Manifests": [{
                        "ID": WORKER_MANIFEST_DIGEST,
                        "Descriptor": {"digest": WORKER_MANIFEST_DIGEST},
                    }],
                    "Architecture": "amd64",
                    "Os": "linux",
                    "Config": {"Labels": {}},
                }]), ""
            return 1, "", "unexpected command"

        res = resolver.resolve_container_image("rental_p2p_worker", runner=fake_runner)
        self.assertTrue(res["resolved"])
        self.assertEqual(res["resolvedRef"], WORKER_CONFIG_IMAGE)
        self.assertEqual(res["matchMethod"], "manifests-array-digest")
        self.assertEqual(res["manifestDigest"], WORKER_MANIFEST_DIGEST)
        self.assertEqual(res["image"]["id"], WORKER_INDEX_ID)

    def test_containerd_worker_resolves_via_platform_inspect_fallback(self):
        """When default `docker image inspect` omits Manifests, `--platform linux/amd64` verifies digest."""
        def fake_runner(cmd):
            if cmd == ["docker", "inspect", "rental_p2p_worker"]:
                return 0, json.dumps(_make_worker_container()), ""
            if cmd == ["docker", "image", "inspect", WORKER_CONTAINER_IMAGE_ID]:
                return 1, "", "No such image"
            if cmd == ["docker", "images", "--no-trunc", "--format", "{{.ID}}\t{{.Repository}}:{{.Tag}}"]:
                return 0, f"{WORKER_INDEX_ID}\t{WORKER_CONFIG_IMAGE}\n", ""
            if cmd == ["docker", "image", "inspect", WORKER_CONFIG_IMAGE]:
                return 0, json.dumps([{
                    "Id": WORKER_INDEX_ID,
                    "Descriptor": {"digest": WORKER_INDEX_ID},
                    "RepoTags": [WORKER_CONFIG_IMAGE],
                    "RepoDigests": [],
                }]), ""
            if cmd == ["docker", "image", "inspect", "--platform", "linux/amd64", WORKER_CONFIG_IMAGE]:
                return 0, json.dumps([{
                    "Id": WORKER_CONTAINER_IMAGE_ID,
                    "Descriptor": {"digest": WORKER_MANIFEST_DIGEST},
                }]), ""
            return 1, "", "unexpected"

        res = resolver.resolve_container_image("rental_p2p_worker", runner=fake_runner)
        self.assertTrue(res["resolved"])
        self.assertEqual(res["resolvedRef"], WORKER_CONFIG_IMAGE)
        self.assertEqual(res["matchMethod"], "platform-inspect-id")

    def test_containerd_worker_resolves_via_image_ls_tree(self):
        """When neither Manifests nor --platform inspect matches, `image ls --tree --no-trunc` verifies full digest."""
        def fake_runner(cmd):
            if cmd == ["docker", "inspect", "rental_p2p_worker"]:
                return 0, json.dumps(_make_worker_container()), ""
            if cmd == ["docker", "image", "inspect", WORKER_CONTAINER_IMAGE_ID]:
                return 1, "", "No such image"
            if cmd == ["docker", "images", "--no-trunc", "--format", "{{.ID}}\t{{.Repository}}:{{.Tag}}"]:
                return 0, f"{WORKER_INDEX_ID}\t{WORKER_CONFIG_IMAGE}\n", ""
            if cmd == ["docker", "image", "inspect", WORKER_CONFIG_IMAGE]:
                return 0, json.dumps([{
                    "Id": WORKER_INDEX_ID,
                    "Descriptor": {"digest": WORKER_INDEX_ID},
                    "RepoTags": [WORKER_CONFIG_IMAGE],
                }]), ""
            if cmd == ["docker", "image", "inspect", "--platform", "linux/amd64", WORKER_CONFIG_IMAGE]:
                return 1, "", "unknown flag: --platform"
            if cmd == ["docker", "image", "ls", "--tree", "--no-trunc", WORKER_CONFIG_IMAGE]:
                tree_out = (
                    f"{WORKER_CONFIG_IMAGE}  {WORKER_INDEX_ID}\n"
                    f"└─ linux/amd64  {WORKER_MANIFEST_DIGEST}\n"
                )
                return 0, tree_out, ""
            return 1, "", "unexpected"

        res = resolver.resolve_container_image("rental_p2p_worker", runner=fake_runner)
        self.assertTrue(res["resolved"])
        self.assertEqual(res["resolvedRef"], WORKER_CONFIG_IMAGE)
        self.assertEqual(res["matchMethod"], "image-ls-tree-digest")

    def test_negative_rejects_mismatched_latest_never_blind_fallback(self):
        """NEGATIVE TEST: `:latest` exists and equals Config.Image, but has a different manifest digest -> MUST FAIL."""
        def fake_runner(cmd):
            if cmd == ["docker", "inspect", "rental_p2p_worker"]:
                return 0, json.dumps(_make_worker_container()), ""
            if cmd == ["docker", "image", "inspect", WORKER_CONTAINER_IMAGE_ID]:
                return 1, "", "No such image"
            if cmd == ["docker", "images", "--no-trunc", "--format", "{{.ID}}\t{{.Repository}}:{{.Tag}}"]:
                return 0, f"sha256:bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb\t{WORKER_CONFIG_IMAGE}\n", ""
            if cmd[:3] == ["docker", "image", "inspect"]:
                return 0, json.dumps([{
                    "Id": "sha256:bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb",
                    "Descriptor": {"digest": MISMATCHED_MANIFEST_DIGEST},
                    "Manifests": [{"ID": MISMATCHED_MANIFEST_DIGEST, "Descriptor": {"digest": MISMATCHED_MANIFEST_DIGEST}}],
                }]), ""
            if cmd[:4] == ["docker", "image", "ls", "--tree"]:
                return 0, f"{WORKER_CONFIG_IMAGE}\n└─ linux/amd64  {MISMATCHED_MANIFEST_DIGEST}\n", ""
            return 1, "", "unexpected"

        res = resolver.resolve_container_image("rental_p2p_worker", runner=fake_runner)
        self.assertFalse(res["resolved"])
        self.assertEqual(res["resolvedRef"], "")
        self.assertIn("Unable to resolve a verified local image", res["error"])

    def test_finds_verified_untagged_index_when_latest_drifted(self):
        """When `:latest` drifted to a newer image, resolver skips it and matches the untagged index ID."""
        def fake_runner(cmd):
            if cmd == ["docker", "inspect", "rental_p2p_worker"]:
                return 0, json.dumps(_make_worker_container()), ""
            if cmd == ["docker", "image", "inspect", WORKER_CONTAINER_IMAGE_ID]:
                return 1, "", "No such image"
            if cmd == ["docker", "images", "--no-trunc", "--format", "{{.ID}}\t{{.Repository}}:{{.Tag}}"]:
                return 0, (
                    f"sha256:newindex00000000000000000000000000000000000000000000000000000000\t{WORKER_CONFIG_IMAGE}\n"
                    f"{WORKER_INDEX_ID}\t<none>:<none>\n"
                ), ""
            if cmd == ["docker", "image", "inspect", WORKER_CONFIG_IMAGE]:
                return 0, json.dumps([{
                    "Id": "sha256:newindex00000000000000000000000000000000000000000000000000000000",
                    "Manifests": [{"ID": MISMATCHED_MANIFEST_DIGEST}],
                }]), ""
            if cmd == ["docker", "image", "inspect", WORKER_INDEX_ID]:
                return 0, json.dumps([{
                    "Id": WORKER_INDEX_ID,
                    "Manifests": [{"ID": WORKER_MANIFEST_DIGEST}],
                }]), ""
            return 1, "", "not found"

        res = resolver.resolve_container_image("rental_p2p_worker", runner=fake_runner)
        self.assertTrue(res["resolved"])
        self.assertEqual(res["resolvedRef"], WORKER_INDEX_ID)

    def test_legacy_docker_image_store_direct_id(self):
        """Legacy Docker store where `docker image inspect <container.Image>` succeeds directly."""
        legacy_id = "sha256:b89a29ded3c30000000000000000000000000000000000000000000000000000"

        def fake_runner(cmd):
            if cmd == ["docker", "inspect", "rental_p2p_backend"]:
                return 0, json.dumps([{
                    "Image": legacy_id,
                    "Config": {"Image": "rental-p2p-mvp-backend:latest"},
                    "State": {"Status": "running"},
                    "RestartCount": 0,
                }]), ""
            if cmd == ["docker", "image", "inspect", legacy_id]:
                return 0, json.dumps([{
                    "Id": legacy_id,
                    "RepoTags": ["rental-p2p-mvp-backend:latest"],
                    "RepoDigests": [],
                    "Architecture": "amd64",
                    "Os": "linux",
                }]), ""
            return 1, "", "unexpected"

        res = resolver.resolve_container_image("rental_p2p_backend", runner=fake_runner)
        self.assertTrue(res["resolved"])
        self.assertEqual(res["resolvedRef"], legacy_id)
        self.assertEqual(res["matchMethod"], "direct-image-id")

    def test_post_tag_verification_pass_and_fail(self):
        """Post-tag verification confirms rollback tag matches running worker and rejects wrong tag."""
        def fake_runner(cmd):
            if cmd == ["docker", "image", "inspect", "rental-rollback-worker:good"]:
                return 0, json.dumps([{
                    "Id": WORKER_INDEX_ID,
                    "Manifests": [{"ID": WORKER_MANIFEST_DIGEST}],
                }]), ""
            if cmd == ["docker", "image", "inspect", "rental-rollback-worker:bad"]:
                return 0, json.dumps([{
                    "Id": "sha256:wrong",
                    "Manifests": [{"ID": MISMATCHED_MANIFEST_DIGEST}],
                }]), ""
            return 1, "", "not found"

        ok, method, _ = resolver.verify_image_matches_container(
            "rental-rollback-worker:good", WORKER_CONTAINER_IMAGE_ID, WORKER_MANIFEST_DIGEST, runner=fake_runner
        )
        self.assertTrue(ok)
        self.assertEqual(method, "manifests-array-digest")

        ok_bad, _, _ = resolver.verify_image_matches_container(
            "rental-rollback-worker:bad", WORKER_CONTAINER_IMAGE_ID, WORKER_MANIFEST_DIGEST, runner=fake_runner
        )
        self.assertFalse(ok_bad)

    def test_rollback_rejects_partial_snapshot(self):
        """Verify rollback.sh Case 2 snapshot validation rejects partial snapshots and accepts complete ones."""
        rb_text = (SCRIPTS_DIR / "rollback.sh").read_text(encoding="utf-8")
        m = re.search(r'eval "\$\(python3 - "\$\{snapshot_file\}" <<\'PY\'\n(.*?)\nPY', rb_text, re.S)
        self.assertIsNotNone(m, "Could not extract snapshot validation block from rollback.sh")
        py_code = m.group(1)

        with tempfile.TemporaryDirectory() as td:
            # Partial snapshot (worker missing rollbackTag)
            partial_path = pathlib.Path(td) / "partial.json"
            partial_path.write_text(json.dumps({
                "status": "complete",
                "backupId": "b1",
                "services": {
                    "backend": {"present": True, "rollbackTag": "rental-rollback-backend:b1"},
                    "nginx": {"present": True, "rollbackTag": "rental-rollback-nginx:b1"},
                    "worker": {"present": True, "rollbackTag": ""},
                },
            }), encoding="utf-8")
            p_partial = subprocess.run([sys.executable, "-", str(partial_path)], input=py_code, capture_output=True, text=True)
            self.assertNotEqual(p_partial.returncode, 0)

            # Incomplete status snapshot
            inc_path = pathlib.Path(td) / "incomplete.json"
            inc_path.write_text(json.dumps({
                "status": "partial",
                "backupId": "b2",
                "services": {
                    "backend": {"present": True, "rollbackTag": "rental-rollback-backend:b2"},
                    "nginx": {"present": True, "rollbackTag": "rental-rollback-nginx:b2"},
                    "worker": {"present": True, "rollbackTag": "rental-rollback-worker:b2"},
                },
            }), encoding="utf-8")
            p_inc = subprocess.run([sys.executable, "-", str(inc_path)], input=py_code, capture_output=True, text=True)
            self.assertNotEqual(p_inc.returncode, 0)

            # Complete snapshot
            ok_path = pathlib.Path(td) / "complete.json"
            ok_path.write_text(json.dumps({
                "status": "complete",
                "backupId": "b3",
                "services": {
                    "backend": {"present": True, "rollbackTag": "rental-rollback-backend:b3"},
                    "nginx": {"present": True, "rollbackTag": "rental-rollback-nginx:b3"},
                    "worker": {"present": True, "rollbackTag": "rental-rollback-worker:b3"},
                },
            }), encoding="utf-8")
            p_ok = subprocess.run([sys.executable, "-", str(ok_path)], input=py_code, capture_output=True, text=True)
            self.assertEqual(p_ok.returncode, 0)
            self.assertIn("TARGET_WORKER_REF=rental-rollback-worker:b3", p_ok.stdout)


if __name__ == "__main__":
    unittest.main()
