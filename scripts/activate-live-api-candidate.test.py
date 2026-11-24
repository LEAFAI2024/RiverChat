import copy
import importlib.util
import hashlib
import json
from pathlib import Path
import tempfile
import unittest
from unittest import mock

spec = importlib.util.spec_from_file_location("activation", Path(__file__).with_name("activate-live-api-candidate.py"))
activation = importlib.util.module_from_spec(spec)
spec.loader.exec_module(activation)


class ActivationContractTests(unittest.TestCase):
    def setUp(self):
        self.base = {"services": {"api": {"image": "old", "environment": {"KEY": "kept"}},
                                  "db": {"image": "db-original"}}, "networks": {"default": {"name": "original"}}}
        self.candidate = copy.deepcopy(self.base)
        self.candidate["services"]["api"].update(image="new", pull_policy="never")

    def test_image_only_accepted(self):
        activation.assert_only_api_image_changed(self.base, self.candidate, "new")

    def test_environment_loss_rejected(self):
        self.candidate["services"]["api"]["environment"].clear()
        with self.assertRaises(activation.ActivationError):
            activation.assert_only_api_image_changed(self.base, self.candidate, "new")

    def test_other_service_update_rejected(self):
        self.candidate["services"]["db"]["image"] = "changed"
        with self.assertRaises(activation.ActivationError):
            activation.assert_only_api_image_changed(self.base, self.candidate, "new")

    def test_network_change_rejected(self):
        self.candidate["networks"].clear()
        with self.assertRaises(activation.ActivationError):
            activation.assert_only_api_image_changed(self.base, self.candidate, "new")

    def test_compose_null_command_inherits_image(self):
        image = {"Config": {"Env": ["KEY=kept"], "Cmd": ["node", "server"],
                            "Entrypoint": ["entry"], "User": "node", "WorkingDir": "/app"}}
        live = {"Config": image["Config"], "Mounts": [], "NetworkSettings": {"Networks": {}}}
        self.base["services"]["api"]["command"] = None
        activation.assert_live_equivalent(self.base, live, image)

    def test_explicit_process_change_rejected(self):
        image = {"Config": {"Env": ["KEY=kept"], "Cmd": ["node", "server"]}}
        live = {"Config": image["Config"], "Mounts": [], "NetworkSettings": {"Networks": {}}}
        self.base["services"]["api"]["command"] = ["different"]
        with self.assertRaises(activation.ActivationError):
            activation.assert_live_equivalent(self.base, live, image)

    def test_candidate_failure_diagnostics_capture_safe_type_error_and_health(self):
        container = {
            "Id": "container-id",
            "State": {"Status": "exited", "ExitCode": 1, "OOMKilled": False,
                      "Health": {"Status": "unhealthy", "FailingStreak": 2,
                                 "Log": [{"ExitCode": 1}, {"ExitCode": 1}]}},
        }
        logs = (
            '{"timestamp":"2026-11-24T03:29:35.401Z","level":"error",'
            '"name":"TypeError","message":"Cannot read properties of undefined '
            '(reading \'leafSocialRooms\')","stack":"TypeError: redacted\\n'
            ' at startSocialRoomRevocationWorker (/app/api/server/services/'
            'socialRoomRevocations.js:14:37)"}\n'
            '{"level":"error","message":"private user content must not be stored"}'
        )

        result = activation.summarize_candidate_failure(container, logs)

        self.assertEqual(result["status"], "exited")
        self.assertEqual(result["exitCode"], 1)
        self.assertEqual(result["healthStatus"], "unhealthy")
        self.assertEqual(result["safeLogFindings"][0]["errorName"], "TypeError")
        self.assertEqual(result["safeLogFindings"][0]["undefinedProperty"], "leafSocialRooms")
        self.assertEqual(result["safeLogFindings"][0]["applicationFrames"], [
            "/app/api/server/services/socialRoomRevocations.js:14:37",
        ])
        self.assertNotIn("private user content", json.dumps(result))

    def test_capture_candidate_failure_reads_logs_before_cleanup(self):
        container = {"Id": "candidate-id", "Image": "candidate-image", "State": {}}
        with mock.patch.object(activation, "inspect", return_value=container), \
             mock.patch.object(activation, "docker", return_value="TypeError: startup failed") as run:
            result = activation.capture_candidate_failure("candidate-image")

        run.assert_called_once_with(["logs", "--timestamps", "--tail", "200", "candidate-id"], timeout=20)
        self.assertEqual(result["containerId"], "candidate-id")
        self.assertEqual(result["logSource"], "docker logs; stdout and stderr combined")

    def binary_plan(self):
        binary = {"target": "/opt/wacli/wacli", "oldPath": "D:/old/wacli",
                  "newPath": "D:/worktrees/XYZ/BB2/new/wacli", "oldSha256": "a" * 64,
                  "newSha256": "b" * 64}
        self.base["services"]["api"]["environment"]["LEAF_WHATSAPP_EXECUTABLE_SHA256"] = binary["oldSha256"]
        self.base["services"]["api"]["volumes"] = [{"type": "bind", "source": binary["oldPath"],
            "target": binary["target"], "read_only": True, "bind": {"create_host_path": False}}]
        planned = copy.deepcopy(self.base)
        planned["services"]["api"].update(image="new", pull_policy="never")
        planned["services"]["api"]["environment"]["LEAF_WHATSAPP_EXECUTABLE_SHA256"] = binary["newSha256"]
        planned["services"]["api"]["volumes"][0]["source"] = binary["newPath"]
        return binary, planned

    def test_binary_and_image_only_plan_accepted(self):
        binary, planned = self.binary_plan()
        activation.assert_only_api_image_changed(self.base, planned, "new", binary)

    def test_binary_plan_does_not_allow_other_environment_change(self):
        binary, planned = self.binary_plan()
        planned["services"]["api"]["environment"]["KEY"] = "lost"
        with self.assertRaises(activation.ActivationError):
            activation.assert_only_api_image_changed(self.base, planned, "new", binary)

    def test_binary_plan_does_not_allow_writable_mount(self):
        binary, planned = self.binary_plan()
        planned["services"]["api"]["volumes"][0]["read_only"] = False
        with self.assertRaises(activation.ActivationError):
            activation.assert_only_api_image_changed(self.base, planned, "new", binary)

    def test_rollback_overlay_restores_original_pin_source_and_flags(self):
        binary, _ = self.binary_plan()
        service = activation.make_api_overlay("rollback", "old", self.base, binary)["services"]["api"]
        self.assertEqual(service["environment"]["LEAF_WHATSAPP_EXECUTABLE_SHA256"], binary["oldSha256"])
        self.assertEqual(service["volumes"], self.base["services"]["api"]["volumes"])
        candidate = activation.make_api_overlay("candidate", "new", self.base, binary)["services"]["api"]
        self.assertEqual(candidate["volumes"][0]["source"], binary["newPath"])
        self.assertTrue(candidate["volumes"][0]["read_only"])


class WacliManifestTests(unittest.TestCase):
    def setUp(self):
        self.directory = tempfile.TemporaryDirectory(dir=r"D:\worktrees\XYZ\BB2\tmp")
        root = Path(self.directory.name).resolve()
        self.assertTrue(root.is_relative_to(Path(r"D:\worktrees\XYZ\BB2").resolve()))
        self.addCleanup(self.directory.cleanup)
        self.old = root / "old-wacli"
        self.new = root / "new-wacli"
        self.old.write_bytes(b"\x7fELFsynthetic-old")
        self.new.write_bytes(b"\x7fELFsynthetic-new")
        self.manifest = {"target": "/opt/wacli/wacli", "oldPath": self.old.as_posix(),
                         "newPath": self.new.as_posix(),
                         "oldSha256": hashlib.sha256(self.old.read_bytes()).hexdigest(),
                         "newSha256": hashlib.sha256(self.new.read_bytes()).hexdigest()}
        self.live = {"Config": {"Env": ["LEAF_WHATSAPP_EXECUTABLE_PATH=/opt/wacli/wacli",
                     "LEAF_WHATSAPP_EXECUTABLE_SHA256=" + self.manifest["oldSha256"]]},
                     "Mounts": [{"Source": self.old.as_posix(), "Destination": "/opt/wacli/wacli", "RW": False}]}

    def test_verified_manifest_accepted(self):
        result = activation.validate_wacli_manifest(self.manifest, self.live)
        self.assertEqual(result["newPath"], self.new.as_posix())

    def test_candidate_digest_mismatch_rejected(self):
        self.manifest["newSha256"] = "0" * 64
        with self.assertRaisesRegex(activation.ActivationError, "WACLI_CANDIDATE_HASH_MISMATCH"):
            activation.validate_wacli_manifest(self.manifest, self.live)

    def test_rollback_file_tampering_rejected(self):
        self.old.write_bytes(b"changed-old-artifact")
        with self.assertRaisesRegex(activation.ActivationError, "WACLI_ROLLBACK_HASH_MISMATCH"):
            activation.validate_wacli_manifest(self.manifest, self.live)

    def test_new_file_outside_owner_root_rejected(self):
        self.manifest["newPath"] = "C:/Windows/not-a-real-wacli"
        with self.assertRaisesRegex(activation.ActivationError, "WACLI_OUTSIDE_OWNER_ROOT"):
            activation.validate_wacli_manifest(self.manifest, self.live)

    def test_non_elf_artifact_rejected(self):
        self.new.write_bytes(b"not-an-ELF")
        self.manifest["newSha256"] = hashlib.sha256(self.new.read_bytes()).hexdigest()
        with self.assertRaisesRegex(activation.ActivationError, "WACLI_NOT_ELF"):
            activation.validate_wacli_manifest(self.manifest, self.live)

    def test_live_pin_drift_rejected(self):
        self.live["Config"]["Env"][-1] = "LEAF_WHATSAPP_EXECUTABLE_SHA256=" + "0" * 64
        with self.assertRaisesRegex(activation.ActivationError, "WACLI_LIVE_PIN_DRIFT"):
            activation.validate_wacli_manifest(self.manifest, self.live)

    def test_live_writable_bind_rejected(self):
        self.live["Mounts"][0]["RW"] = True
        with self.assertRaisesRegex(activation.ActivationError, "WACLI_LIVE_MOUNT_DRIFT"):
            activation.validate_wacli_manifest(self.manifest, self.live)


if __name__ == "__main__":
    unittest.main()
