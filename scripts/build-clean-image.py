"""Build a RiverChat image from one Git commit, never from a previous RiverChat image.

Default is preflight only. --build explicitly starts a potentially large build.
The caller supplies the expected local image IDs for both external build inputs.
"""
import argparse
import io
import json
from pathlib import Path
import re
import subprocess
import sys
import tarfile
import uuid

NODE = "node:24.16.0-alpine"
UV = "ghcr.io/astral-sh/uv:0.9.5-python3.12-alpine"
CAMERA_COMMIT = "abff23db9808726a920945cb1b1f651ff99daa7f"
CAMERA_PATH = "client/src/components/Leaf/WhatsApp/ComposerControls.tsx"


def output(*args):
    return subprocess.check_output(args)


def stop_and_wait(process):
    """Stop only a process launched by this build, then reap it."""
    if process is None:
        return
    if process.poll() is None:
        process.terminate()
        try:
            process.wait(timeout=10)
        except subprocess.TimeoutExpired:
            process.kill()
    process.wait(timeout=10)


def docker_output(*args):
    return subprocess.check_output(["docker", *args], timeout=60).decode().strip()


def cleanup_candidate(tag):
    """Remove only this run's tag, if it exists and no container references it."""
    tags = docker_output("image", "ls", "--format", "{{.Repository}}:{{.Tag}}").splitlines()
    if tag not in tags:
        return "absent"
    image_id = docker_output("image", "inspect", "--format", "{{.Id}}", tag)
    if not re.fullmatch(r"sha256:[a-f0-9]{64}", image_id):
        raise RuntimeError("candidate image identity invalid")
    ids = docker_output("ps", "-aq").splitlines()
    if ids:
        refs = docker_output("inspect", "--format", "{{.Image}}", *ids).splitlines()
        if len(refs) != len(ids) or image_id in refs:
            raise RuntimeError("candidate image referenced or inventory incomplete")
    if docker_output("image", "inspect", "--format", "{{.Id}}", tag) != image_id:
        raise RuntimeError("candidate tag changed")
    docker_output("image", "rm", tag)
    return "removed"


def write_build_receipt(directory, receipt):
    Path(directory).mkdir(parents=True, exist_ok=True)
    filename = Path(directory) / ("build-" + receipt["builderName"] + ".json")
    with filename.open("x", encoding="utf-8") as handle:
        json.dump(receipt, handle, indent=2)
        handle.write("\n")
    return filename


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--repo", required=True)
    parser.add_argument("--commit", required=True, help="Full 40-character commit SHA")
    parser.add_argument("--tag", required=True, help="Candidate image tag")
    parser.add_argument("--node-digest", required=True, help="Pinned node registry sha256 digest")
    parser.add_argument("--uv-digest", required=True, help="Pinned uv registry sha256 digest")
    parser.add_argument("--node-image-id", required=True, help="Expected local node image ID")
    parser.add_argument("--uv-image-id", required=True, help="Expected local uv image ID")
    parser.add_argument("--buildkit-image", help="Locally available BuildKit image pinned by digest")
    parser.add_argument("--receipt-dir", help="Directory for this run's build receipt")
    parser.add_argument("--build", action="store_true", help="Actually build; otherwise preflight only")
    args = parser.parse_args()
    if not re.fullmatch(r"[0-9a-f]{40}", args.commit):
        raise ValueError("commit must be a full lowercase SHA")
    if args.build and (not re.fullmatch(r"[a-z0-9][a-z0-9._/-]*@sha256:[a-f0-9]{64}", args.buildkit_image or "") or not args.receipt_dir):
        raise ValueError("build requires a pinned BuildKit image and receipt directory")
    if args.build and not re.fullmatch(r"riverchat-release-[a-f0-9]{32}:[a-z0-9][a-z0-9._-]*", args.tag):
        raise ValueError("candidate tag must be unique to this release")
    git = ["git", "-C", args.repo]
    actual = output(*git, "rev-parse", args.commit + "^{commit}").decode().strip()
    if actual != args.commit:
        raise ValueError("commit does not resolve exactly")
    dockerfile = output(*git, "show", args.commit + ":Dockerfile").decode()
    froms = re.findall(r"(?im)^\s*FROM\s+(\S+)", dockerfile)
    externals = re.findall(r"(?im)^\s*COPY\s+--from=(\S+)", dockerfile)
    if froms != [NODE] or externals != [UV]:
        raise ValueError("Dockerfile build inputs differ from the approved clean-base recipe")
    camera = output(*git, "show", args.commit + ":" + CAMERA_PATH)
    required_camera = output(*git, "show", CAMERA_COMMIT + ":" + CAMERA_PATH)
    if camera != required_camera:
        raise ValueError("candidate does not contain the currently deployed camera source")
    for digest in (args.node_digest, args.uv_digest):
        if not re.fullmatch(r"sha256:[0-9a-f]{64}", digest):
            raise ValueError("base digest must be a full sha256 digest")
    pinned_node = NODE + "@" + args.node_digest
    pinned_uv = UV + "@" + args.uv_digest
    for tag, expected in ((pinned_node, args.node_image_id), (pinned_uv, args.uv_image_id)):
        if not re.fullmatch(r"sha256:[0-9a-f]{64}", expected):
            raise ValueError("base image ID must be a full sha256 ID")
        actual_id = output("docker", "image", "inspect", tag, "--format", "{{.Id}}").decode().strip()
        if actual_id != expected:
            raise ValueError("local build input differs from expected ID: " + tag)
    print("PRECHECK_OK commit=" + args.commit + " node=" + args.node_image_id + " uv=" + args.uv_image_id, flush=True)
    if not args.build:
        print("NO_BUILD_EXECUTED")
        return
    docker_output("image", "inspect", "--format", "{{.Id}}", args.buildkit_image)
    if args.tag in docker_output("image", "ls", "--format", "{{.Repository}}:{{.Tag}}").splitlines():
        raise RuntimeError("candidate tag already exists")
    builder = "riverchat-release-" + uuid.uuid4().hex
    receipt = {"schemaVersion": 1, "builderName": builder, "candidateTag": args.tag,
               "commit": args.commit, "status": "failed", "cacheCleanup": "pending"}
    create_attempted = False
    create_confirmed = False
    build_started = False
    build_succeeded = False
    try:
        create_attempted = True
        docker_output("buildx", "create", "--name", builder, "--driver", "docker-container",
                      "--driver-opt", "image=" + args.buildkit_image)
        create_confirmed = True
        build_started = True
        build_candidate(args, git, dockerfile, pinned_node, pinned_uv, builder)
        receipt["imageId"] = docker_output("image", "inspect", "--format", "{{.Id}}", args.tag)
        if not re.fullmatch(r"sha256:[a-f0-9]{64}", receipt["imageId"]):
            raise RuntimeError("candidate image identity invalid")
        build_succeeded = True
        receipt["status"] = "built"
    finally:
        if create_attempted:
            try:
                builders = [x.strip().rstrip("*") for x in docker_output("buildx", "ls", "--format", "{{.Name}}").splitlines()]
                if not create_confirmed and builder not in builders:
                    raise RuntimeError("builder creation outcome unknown")
                if builder in builders:
                    docker_output("buildx", "rm", builder)
                    builders = [x.strip().rstrip("*") for x in docker_output("buildx", "ls", "--format", "{{.Name}}").splitlines()]
                if builder in builders:
                    raise RuntimeError("dedicated builder still present")
                receipt["cacheCleanup"] = "removed"
            except (RuntimeError, subprocess.SubprocessError, OSError):
                receipt["cacheCleanup"] = "failed"
        if not build_succeeded and build_started and receipt["cacheCleanup"] == "removed":
            try:
                receipt["candidateCleanup"] = cleanup_candidate(args.tag)
            except (RuntimeError, subprocess.SubprocessError, OSError):
                receipt["candidateCleanup"] = "failed"
        elif not build_succeeded and build_started:
            receipt["candidateCleanup"] = "pending"
        elif not build_succeeded:
            receipt["candidateCleanup"] = "not-started"
        print("BUILD_RECEIPT=" + str(write_build_receipt(args.receipt_dir, receipt)), flush=True)
        if receipt["cacheCleanup"] != "removed" or receipt.get("candidateCleanup") == "failed":
            raise RuntimeError("build cleanup incomplete; see receipt")
    print("BUILD_COMPLETE: verify image contents and runtime before deployment")


def build_candidate(args, git, dockerfile, pinned_node, pinned_uv, builder):
    # The release recipe is taken from the commit; only external image references
    # are replaced in the build stream with the already-checked immutable digests.
    pinned_dockerfile = dockerfile.replace("FROM " + NODE, "FROM " + pinned_node, 1)
    pinned_dockerfile = pinned_dockerfile.replace("--from=" + UV, "--from=" + pinned_uv, 1).encode()
    archive = None
    build = None
    completed = False
    try:
        archive = subprocess.Popen([*git, "archive", "--format=tar", args.commit], stdout=subprocess.PIPE)
        build = subprocess.Popen([
        "docker", "buildx", "build", "--builder", builder, "--load", "--pull=false", "--file", "Dockerfile", "--tag", args.tag,
        "--build-arg", "BUILD_COMMIT=" + args.commit,
        "--label", "org.opencontainers.image.revision=" + args.commit,
        "--label", "org.leaf.release.whatsapp-camera=" + CAMERA_COMMIT,
        "-",
        ], stdin=subprocess.PIPE)
        found = False
        with tarfile.open(fileobj=archive.stdout, mode="r|*") as source, tarfile.open(fileobj=build.stdin, mode="w|") as target:
            for member in source:
                if member.name == "Dockerfile":
                    found = True
                    member.size = len(pinned_dockerfile)
                    target.addfile(member, io.BytesIO(pinned_dockerfile))
                else:
                    target.addfile(member, source.extractfile(member) if member.isfile() else None)
        if not found:
            raise RuntimeError("archive did not contain Dockerfile")
        build.stdin.close()
        archive.stdout.close()
        build_status = build.wait()
        archive_status = archive.wait()
        if build_status or archive_status:
            raise RuntimeError(f"build failed (docker={build_status}, archive={archive_status})")
        completed = True
    finally:
        try:
            if archive is not None and archive.stdout is not None:
                archive.stdout.close()
            if build is not None and build.stdin is not None:
                build.stdin.close()
        finally:
            if not completed:
                try:
                    stop_and_wait(build)
                finally:
                    stop_and_wait(archive)
    for tag, expected in ((pinned_node, args.node_image_id), (pinned_uv, args.uv_image_id)):
        actual_id = output("docker", "image", "inspect", tag, "--format", "{{.Id}}").decode().strip()
        if actual_id != expected:
            raise RuntimeError("build input tag changed during build; candidate not approved: " + tag)


if __name__ == "__main__":
    try:
        main()
    except (ValueError, RuntimeError, subprocess.CalledProcessError) as exc:
        print("STOP: " + str(exc), file=sys.stderr)
        sys.exit(1)
