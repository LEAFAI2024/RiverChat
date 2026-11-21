import copy
import importlib.util
from pathlib import Path
import unittest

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


if __name__ == "__main__":
    unittest.main()
