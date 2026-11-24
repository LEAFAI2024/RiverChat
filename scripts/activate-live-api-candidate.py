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
import re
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


def assert_only_api_image_changed(before, after, candidate, binary=None):
    expected = copy.deepcopy(before)
    expected["services"]["api"]["image"] = candidate
    expected["services"]["api"]["pull_policy"] = "never"
    if binary:
        expected["services"]["api"]["environment"]["LEAF_WHATSAPP_EXECUTABLE_SHA256"] = binary["newSha256"]
        volumes = expected["services"]["api"].get("volumes", [])
        matching = [v for v in volumes if v["target"] == binary["target"]]
        require(len(matching) == 1, "WACLI_MOUNT_NOT_UNIQUE")
        matching[0]["source"] = binary["newPath"]
    require(expected == after, "COMPOSE_CHANGED_OUTSIDE_API_IMAGE")


def validate_wacli_manifest(raw, live):
    require(isinstance(raw, dict) and set(raw) == {
        "target", "oldPath", "oldSha256", "newPath", "newSha256"}, "WACLI_MANIFEST_INVALID")
    require(raw["target"] == "/opt/wacli/wacli", "WACLI_TARGET_UNEXPECTED")
    for key in ["oldSha256", "newSha256"]:
        value = raw[key]
        require(isinstance(value, str) and len(value) == 64 and
                all(c in "0123456789abcdef" for c in value), "WACLI_DIGEST_INVALID")
    require(raw["oldSha256"] != raw["newSha256"], "WACLI_BINARY_UNCHANGED")
    require(isinstance(raw["newPath"], str) and Path(raw["newPath"]).is_absolute() and
            isinstance(raw["oldPath"], str) and Path(raw["oldPath"]).is_absolute(), "WACLI_PATH_INVALID")
    new_path = Path(raw["newPath"]).resolve()
    require(new_path.is_relative_to(Path(r"D:\worktrees\XYZ\BB2").resolve()), "WACLI_OUTSIDE_OWNER_ROOT")
    env = env_map(live["Config"]["Env"])
    require(env.get("LEAF_WHATSAPP_EXECUTABLE_PATH") == raw["target"] and
            env.get("LEAF_WHATSAPP_EXECUTABLE_SHA256") == raw["oldSha256"], "WACLI_LIVE_PIN_DRIFT")
    mounts = [m for m in live["Mounts"] if m["Destination"] == raw["target"]]
    require(len(mounts) == 1 and not mounts[0]["RW"] and
            norm_path(mounts[0]["Source"]) == norm_path(raw["oldPath"]), "WACLI_LIVE_MOUNT_DRIFT")
    try:
        old_bytes = Path(raw["oldPath"]).read_bytes()
        new_bytes = new_path.read_bytes()
    except OSError:
        raise ActivationError("WACLI_ARTIFACT_UNREADABLE") from None
    require(new_bytes.startswith(b"\x7fELF"), "WACLI_NOT_ELF")
    require(hashlib.sha256(old_bytes).hexdigest() == raw["oldSha256"], "WACLI_ROLLBACK_HASH_MISMATCH")
    require(hashlib.sha256(new_bytes).hexdigest() == raw["newSha256"], "WACLI_CANDIDATE_HASH_MISMATCH")
    return {**raw, "newPath": new_path.as_posix()}


def make_api_overlay(name, image, baseline, binary=None):
    require(name in {"candidate", "rollback"}, "OVERLAY_KIND_INVALID")
    service = {"image": image, "pull_policy": "never"}
    if binary:
        volumes = [v for v in baseline["services"]["api"].get("volumes", [])
                   if v["target"] == binary["target"]]
        require(len(volumes) == 1, "WACLI_MOUNT_NOT_UNIQUE")
        volume = copy.deepcopy(volumes[0])
        if name == "candidate":
            volume["source"] = binary["newPath"]
        service["volumes"] = [volume]
        service["environment"] = {"LEAF_WHATSAPP_EXECUTABLE_SHA256":
                                  binary["newSha256"] if name == "candidate" else binary["oldSha256"]}
    return {"services": {"api": service}}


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
    rows = docker(["ps", "-a", "--no-trunc", "--format", "{{json .}}"]).splitlines()
    return {
        item["Names"]: (item["ID"], item["Image"], item["State"])
        for item in (json.loads(row) for row in rows if row.strip())
    }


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


def summarize_candidate_failure(container, combined_logs):
    state = container.get("State", {})
    health = state.get("Health") or {}
    findings = []
    for raw_line in combined_logs.splitlines()[-200:]:
        line = raw_line
        if "{" in line:
            try:
                record = json.loads(line[line.index("{"):])
                message = str(record.get("message", ""))
                stack = str(record.get("stack", ""))
                name = str(record.get("name", ""))
                timestamp = str(record.get("timestamp", ""))[:40]
            except (ValueError, TypeError):
                message, stack, name, timestamp = line, "", "", ""
        else:
            message, stack, name, timestamp = line, "", "", ""
        code_match = re.search(r"\b(EADDRINUSE|EACCES|ECONNREFUSED|MODULE_NOT_FOUND|"
                               r"ERR_MODULE_NOT_FOUND|ENOMEM|ENOSPC)\b", message + " " + stack)
        property_match = re.search(
            r"Cannot read properties of (?:undefined|null) \(reading '([A-Za-z0-9_]{1,80})'\)",
            message,
        )
        safe_name = name if name in {"Error", "TypeError", "ReferenceError", "SyntaxError", "RangeError"} else None
        frames = re.findall(r"(?:\(|\s)(/app/[A-Za-z0-9_./-]+:\d+:\d+)\)?", stack)
        if code_match or property_match or safe_name or frames:
            finding = {"timestamp": timestamp or None, "errorName": safe_name,
                       "errorCode": code_match.group(1) if code_match else None,
                       "undefinedProperty": property_match.group(1) if property_match else None,
                       "applicationFrames": frames[:3]}
            if finding not in findings:
                findings.append(finding)
        if len(findings) >= 10:
            break
    safe_state_error = None
    state_error_match = re.search(r"\b(EADDRINUSE|EACCES|ECONNREFUSED|MODULE_NOT_FOUND|"
                                  r"ERR_MODULE_NOT_FOUND|ENOMEM|ENOSPC)\b", str(state.get("Error", "")))
    if state_error_match:
        safe_state_error = state_error_match.group(1)
    health_log = health.get("Log", [])[-3:]
    return {
        "containerId": container.get("Id"),
        "status": state.get("Status"),
        "exitCode": state.get("ExitCode"),
        "oomKilled": bool(state.get("OOMKilled")),
        "stateErrorCode": safe_state_error,
        "healthStatus": health.get("Status"),
        "healthFailingStreak": health.get("FailingStreak"),
        "recentHealthExitCodes": [item.get("ExitCode") for item in health_log],
        "logSource": "docker logs; stdout and stderr combined",
        "safeLogFindings": findings,
    }


def capture_candidate_failure(image):
    try:
        container = inspect("riverchat-api-1")
        if container.get("Image") != image:
            return {"containerAvailable": False, "reason": "candidate_container_not_current"}
        logs = docker(["logs", "--timestamps", "--tail", "200", container["Id"]], timeout=20)
        return summarize_candidate_failure(container, logs)
    except Exception:
        return {"containerAvailable": False, "reason": "candidate_diagnostics_unavailable"}


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument("--expected-image", required=True)
    parser.add_argument("--candidate-image", required=True)
    parser.add_argument("--output", required=True)
    parser.add_argument("--sdk-backup-manifest", required=True)
    parser.add_argument("--wacli-manifest", help="Optional exact old/new binary mount and digest manifest")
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
    binary = None
    if args.wacli_manifest:
        binary_manifest = Path(args.wacli_manifest).resolve()
        require(binary_manifest.is_relative_to(Path(r"D:\worktrees\XYZ\BB2").resolve()),
                "WACLI_MANIFEST_OUTSIDE_OWNER_ROOT")
        binary = validate_wacli_manifest(json.loads(binary_manifest.read_text(encoding="utf-8-sig")), live)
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
        original_value = original_image["Config"].get(name)
        candidate_value = candidate_image["Config"].get(name)
        if name == "Env":
            original_env = env_map(original_value or [])
            candidate_env = env_map(candidate_value or [])
            # BUILD_COMMIT is image metadata; Compose may override it at runtime.
            original_env.pop("BUILD_COMMIT", None)
            candidate_env.pop("BUILD_COMMIT", None)
            require(original_env == candidate_env, "IMAGE_PROCESS_DRIFT")
        else:
            require(original_value == candidate_value, "IMAGE_PROCESS_DRIFT")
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
        content = json.dumps(make_api_overlay(name, image, baseline, binary), indent=2) + "\n"
        if path.exists():
            require(path.read_text(encoding="utf8") == content, "OVERLAY_ALREADY_DIFFERENT")
        else:
            path.write_text(content, encoding="utf8")
        overlays[name] = path
    planned = json.loads(docker(command + ["-f", str(overlays["candidate"]), "config", "--format", "json"], child_env))
    assert_only_api_image_changed(baseline, planned, args.candidate_image, binary)
    receipt = {"oldImage": args.expected_image, "candidateImage": args.candidate_image,
               "originalContainerId": live["Id"], "composeFileHashes": hashes,
               "preflight": "PASS: only API image/pull_policy changed; effective env/mounts/networks/process preserved",
               "sdkBackupHashesVerified": 3, "executed": False}
    if binary:
        receipt["wacli"] = binary
        receipt["preflight"] = "PASS: only API image/pull_policy and verified wacli bind/hash pin changed; all other config preserved"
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
            if binary:
                validate_wacli_manifest(binary, live)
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
                if binary:
                    require(docker(["exec", "riverchat-api-1", "sha256sum", binary["target"]]).split()[0] ==
                            binary["newSha256"], "WACLI_CONTAINER_HASH_MISMATCH")
                receipt["result"] = "ACTIVE_HEALTHY_OTHER_CONTAINERS_UNCHANGED"
                receipt["newContainerId"] = inspect("riverchat-api-1")["Id"]
            except Exception as activation_error:
                receipt["failureCode"] = (
                    str(activation_error) if re.fullmatch(r"[A-Z][A-Z0-9_]{0,79}", str(activation_error))
                    else "ACTIVATION_FAILED"
                )
                receipt["failureDiagnostics"] = capture_candidate_failure(args.candidate_image)
                receipt_path.write_text(json.dumps(receipt, indent=2) + "\n", encoding="utf8")
                print("ACTIVATION_FAILED_RESTORING_PREVIOUS_API", flush=True)
                docker(command + ["-f", str(overlays["rollback"]), "up", "-d", "--no-deps", "--no-build", "--pull", "never", "api"], child_env, 120)
                restored = ready(args.expected_image)
                if restored and binary:
                    try:
                        assert_live_equivalent(baseline, inspect("riverchat-api-1"), original_image)
                        require(docker(["exec", "riverchat-api-1", "sha256sum", binary["target"]]).split()[0] ==
                                binary["oldSha256"], "WACLI_ROLLBACK_CONTAINER_HASH_MISMATCH")
                    except ActivationError:
                        restored = False
                receipt["result"] = "ROLLBACK_HEALTHY" if restored else "ROLLBACK_NOT_VERIFIED"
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
