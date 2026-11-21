"""Guarded local API-only activation for the existing layered Compose deployment.

Does not rewrite formal release.env or collapse the live overlay chain. Default
is preflight only. All Docker output containing configuration remains in memory.
"""
import argparse
import copy
import hashlib
import json
import os
from pathlib import Path
import subprocess
import time
import urllib.request


class ActivationError(RuntimeError):
    pass


def require(condition, code):
    if not condition:
        raise ActivationError(code)


def docker(arguments, env=None, timeout=60):
    result = subprocess.run(["docker", *arguments], env=env, capture_output=True,
                            text=True, encoding="utf-8", errors="replace", timeout=timeout)
    require(result.returncode == 0, "DOCKER_COMMAND_FAILED")
    return result.stdout


def inspect(name):
    return json.loads(docker(["inspect", name]))[0]


def env_map(items):
    return dict(item.split("=", 1) for item in items)


def norm_path(value):
    return str(value).replace("\\", "/").rstrip("/").lower()


def assert_only_api_image_changed(before, after, candidate):
    expected = copy.deepcopy(before)
    expected["services"]["api"]["image"] = candidate
    expected["services"]["api"]["pull_policy"] = "never"
    require(expected == after, "COMPOSE_CHANGED_OUTSIDE_API_IMAGE")


def assert_live_equivalent(config, live, image):
    service = config["services"]["api"]
    effective = env_map(image["Config"].get("Env", []))
    effective.update({k: str(v) for k, v in service.get("environment", {}).items() if v is not None})
    require(effective == env_map(live["Config"]["Env"]), "LIVE_ENV_DRIFT")
    mounted = {v["target"]: (norm_path(v["source"]), not v.get("read_only", False))
               for v in service.get("volumes", [])}
    actual = {v["Destination"]: (norm_path(v["Source"]), v["RW"]) for v in live["Mounts"]}
    require(mounted == actual, "LIVE_MOUNT_DRIFT")
    networks = {config["networks"][n]["name"] for n in service.get("networks", {})}
    require(networks == set(live["NetworkSettings"]["Networks"]), "LIVE_NETWORK_DRIFT")
    for key, image_key in [("command", "Cmd"), ("entrypoint", "Entrypoint"), ("user", "User"),
                           ("working_dir", "WorkingDir")]:
        configured = service.get(key)
        effective_value = image["Config"].get(image_key) if configured is None else configured
        require(effective_value == live["Config"].get(image_key),
                "LIVE_PROCESS_DRIFT")


def inventory():
    ids = docker(["ps", "-aq"]).split()
    return {x["Name"].lstrip("/"): (x["Id"], x["Image"], x["State"]["Status"])
            for x in json.loads(docker(["inspect", *ids]))} if ids else {}


def ready(expected, seconds=70):
    opener = urllib.request.build_opener(urllib.request.ProxyHandler({}))
    deadline = time.monotonic() + seconds
    while time.monotonic() < deadline:
        live = inspect("riverchat-api-1")
        if live["Image"] == expected and live["State"].get("Health", {}).get("Status") == "healthy":
            try:
                for route in ["/health", "/readyz"]:
                    with opener.open("http://127.0.0.1:33090" + route, timeout=3) as response:
                        require(response.status == 200, "HTTP_NOT_READY")
                return True
            except Exception:
                pass
        time.sleep(2)
    return False


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument("--expected-image", required=True)
    parser.add_argument("--candidate-image", required=True)
    parser.add_argument("--output", required=True)
    parser.add_argument("--sdk-backup-manifest", required=True)
    parser.add_argument("--execute", action="store_true")
    parser.add_argument("--old-test-work-may-remain-unprocessed", action="store_true")
    args = parser.parse_args()
    require(args.expected_image.startswith("sha256:") and args.candidate_image.startswith("sha256:"),
            "IMMUTABLE_IMAGES_REQUIRED")
    require(args.expected_image != args.candidate_image, "IMAGE_UNCHANGED")
    output = Path(args.output).resolve()
    require(output.is_relative_to(Path(r"D:\worktrees\XYZ\BB2").resolve()), "OUTPUT_OUTSIDE_OWNER_ROOT")
    output.mkdir(parents=True, exist_ok=True)
    live = inspect("riverchat-api-1")
    require(live["Image"] == args.expected_image and live["State"]["Running"], "LIVE_IDENTITY_CHANGED")
    labels = live["Config"]["Labels"]
    require(labels.get("com.docker.compose.project") == "riverchat" and
            labels.get("com.docker.compose.service") == "api", "LIVE_NOT_OWNED_API")
    files = labels["com.docker.compose.project.config_files"].split(",")
    require(norm_path(files[0]) == norm_path(r"D:\LIN_RD\LEAF\LibreChat\infrastructure\runtime\compose.yaml"),
            "LIVE_ROOT_UNEXPECTED")
    hashes = {p: hashlib.sha256(Path(p).read_bytes()).hexdigest() for p in files}
    backup = json.loads(Path(args.sdk_backup_manifest).read_text(encoding="utf-8-sig"))
    require(len(backup["files"]) == 3, "SDK_BACKUP_INCOMPLETE")
    for item in backup["files"]:
        require(hashlib.sha256(Path(item["backup"]).read_bytes()).hexdigest() == item["sha256"].lower(),
                "SDK_BACKUP_HASH_MISMATCH")
    before = inventory()
    original_image = json.loads(docker(["image", "inspect", args.expected_image]))[0]
    candidate_image = json.loads(docker(["image", "inspect", args.candidate_image]))[0]
    for name in ["Env", "Entrypoint", "Cmd", "User", "WorkingDir", "ExposedPorts", "Healthcheck"]:
        require(original_image["Config"].get(name) == candidate_image["Config"].get(name), "IMAGE_PROCESS_DRIFT")
    command = ["compose", "--project-name", "riverchat", "--project-directory",
               labels["com.docker.compose.project.working_dir"]]
    if labels.get("com.docker.compose.project.environment_file"):
        command += ["--env-file", labels["com.docker.compose.project.environment_file"]]
    for path in files:
        command += ["-f", path]
    child_env = os.environ.copy()
    child_env.update(env_map(live["Config"]["Env"]))
    baseline = json.loads(docker(command + ["config", "--format", "json"], child_env))
    require(json.loads(docker(["image", "inspect", baseline["services"]["api"]["image"]]))[0]["Id"] == args.expected_image,
            "BASELINE_IMAGE_DRIFT")
    assert_live_equivalent(baseline, live, original_image)
    overlays = {}
    for name, image in [("candidate", args.candidate_image), ("rollback", args.expected_image)]:
        path = output / (name + ".compose.json")
        content = json.dumps({"services": {"api": {"image": image, "pull_policy": "never"}}}, indent=2) + "\n"
        if path.exists():
            require(path.read_text(encoding="utf8") == content, "OVERLAY_ALREADY_DIFFERENT")
        else:
            path.write_text(content, encoding="utf8")
        overlays[name] = path
    planned = json.loads(docker(command + ["-f", str(overlays["candidate"]), "config", "--format", "json"], child_env))
    assert_only_api_image_changed(baseline, planned, args.candidate_image)
    receipt = {"oldImage": args.expected_image, "candidateImage": args.candidate_image,
               "originalContainerId": live["Id"], "composeFileHashes": hashes,
               "preflight": "PASS: only API image/pull_policy changed; effective env/mounts/networks/process preserved",
               "sdkBackupHashesVerified": 3, "executed": False}
    receipt_path = output / "activation-receipt.json"
    receipt_path.write_text(json.dumps(receipt, indent=2) + "\n", encoding="utf8")
    print(receipt["preflight"], flush=True)
    if not args.execute:
        return
    require(args.old_test_work_may_remain_unprocessed, "EXPLICIT_OLD_TEST_WORK_SCOPE_REQUIRED")
    require(not (Path(labels["com.docker.compose.project.working_dir"]) / "private/release-image-update.lock").exists(),
            "OTHER_FORMAL_RELEASE_RUNNING")
    lock_path = output / "activation.lock"
    with lock_path.open("x") as lock:
        lock.close()
        try:
            require(inspect("riverchat-api-1")["Id"] == live["Id"], "LIVE_CHANGED_BEFORE_MUTATION")
            require(all(hashlib.sha256(Path(p).read_bytes()).hexdigest() == h for p, h in hashes.items()),
                    "COMPOSE_SOURCE_CHANGED")
            receipt["executed"] = True
            receipt["oldTestWorkScope"] = "User authorized preserving old SDK data without requiring old test work completion; no replay"
            receipt_path.write_text(json.dumps(receipt, indent=2) + "\n", encoding="utf8")
            print("ACTIVATING_API_ONLY", flush=True)
            try:
                docker(command + ["-f", str(overlays["candidate"]), "up", "-d", "--no-deps", "--no-build", "--pull", "never", "api"], child_env, 120)
                require(ready(args.candidate_image), "CANDIDATE_NOT_READY")
                after = inventory()
                require({k: v for k, v in before.items() if k != "riverchat-api-1"} ==
                        {k: v for k, v in after.items() if k != "riverchat-api-1"}, "OTHER_CONTAINERS_CHANGED")
                assert_live_equivalent(planned, inspect("riverchat-api-1"), candidate_image)
                receipt["result"] = "ACTIVE_HEALTHY_OTHER_CONTAINERS_UNCHANGED"
                receipt["newContainerId"] = inspect("riverchat-api-1")["Id"]
            except Exception:
                print("ACTIVATION_FAILED_RESTORING_PREVIOUS_API", flush=True)
                docker(command + ["-f", str(overlays["rollback"]), "up", "-d", "--no-deps", "--no-build", "--pull", "never", "api"], child_env, 120)
                receipt["result"] = "ROLLBACK_HEALTHY" if ready(args.expected_image) else "ROLLBACK_NOT_READY"
                receipt_path.write_text(json.dumps(receipt, indent=2) + "\n", encoding="utf8")
                raise ActivationError(receipt["result"])
            receipt_path.write_text(json.dumps(receipt, indent=2) + "\n", encoding="utf8")
            print(receipt["result"], flush=True)
        finally:
            lock_path.unlink()


if __name__ == "__main__":
    try:
        main()
    except ActivationError as exc:
        print(str(exc), flush=True)
        raise SystemExit(1)
    except Exception as exc:
        print("ACTIVATION_FAILED_" + type(exc).__name__, flush=True)
        raise SystemExit(1)
