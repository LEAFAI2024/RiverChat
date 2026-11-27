"""Build a RiverChat image from one Git commit, never from a previous RiverChat image.

Default is preflight only. --build explicitly starts a potentially large build.
The caller supplies the expected local image IDs for both external build inputs.
"""
import argparse
import gzip
import hashlib
import io
import json
import os
from pathlib import Path
import re
import shutil
import subprocess
import sys
import tarfile
import tempfile
import threading
import time
import uuid

NODE = "node:24.16.0-alpine"
UV = "ghcr.io/astral-sh/uv:0.9.5-python3.12-alpine"
GO = "golang:1.24.0-alpine"
CAMERA_COMMIT = "abff23db9808726a920945cb1b1f651ff99daa7f"
CAMERA_PATH = "client/src/components/Leaf/WhatsApp/ComposerControls.tsx"
SHUTDOWN_PATH = "packages/api/src/app/shutdown.ts"
VHDX_TARGET_BYTES = 60 * 1024**3
BUILD_GROWTH_LIMIT_BYTES = 8 * 1024**3
MIN_HOST_FREE_BYTES = 20 * 1024**3
EXPORT_LIMIT_BYTES = 4 * 1024**3


def drain_archive_tail(stream):
    # tar readers stop at the end-of-archive marker; git may still be writing
    # trailing padding. Consume it before closing the pipe so git can exit.
    while stream.read(1024 * 1024):
        pass


def camera_picker_source(source):
    start = b'export function FilePicker('
    end = b'export function MemberSelector('
    if source.count(start) != 1 or source.count(end) != 1:
        raise ValueError('camera picker boundaries missing or ambiguous')
    first, last = source.index(start), source.index(end)
    camera_import = b"import CameraCaptureDialog from '~/components/Chat/Input/Composer/CameraCaptureDialog';"
    if first >= last or source.count(camera_import) != 1:
        raise ValueError('camera picker or capture dialog import missing')
    picker = source[first:last]
    required_camera_parts = (
        re.compile(rb'const \[cameraOpen, setCameraOpen\] = useState\(false\);'),
        re.compile(
            rb"\{\s*id: 'whatsapp-take-photo',\s*label: localize\('com_files_take_photo'\),\s*"
            rb'icon:\s*<Camera className="size-4" aria-hidden="true" />,\s*'
            rb'onClick: \(\) => setCameraOpen\(true\),\s*\}'
        ),
        re.compile(
            rb'<CameraCaptureDialog\s+open=\{cameraOpen\}\s+'
            rb'onOpenChange=\{setCameraOpen\}\s+'
            rb'onCapture=\{\(file\) => select\(file\)\}\s*/>'
        ),
    )
    parts = []
    for pattern in required_camera_parts:
        matches = list(pattern.finditer(picker))
        if len(matches) != 1:
            raise ValueError('camera picker behavior missing or ambiguous')
        parts.append(matches[0].group(0))
    return camera_import + b'\n' + b'\n'.join(parts)


class ExportLimitExceeded(OSError):
    pass


class BoundedWriter:
    def __init__(self, raw, limit):
        self.raw = raw
        self.limit = limit
        self.count = 0

    def write(self, data):
        if self.count + len(data) > self.limit:
            raise ExportLimitExceeded('temporary export limit exceeded')
        written = self.raw.write(data)
        self.count += written
        return written

    def flush(self):
        self.raw.flush()

    def tell(self):
        return self.count


def write_export(stream, path, state, process):
    try:
        with path.open('xb') as raw:
            bounded = BoundedWriter(raw, EXPORT_LIMIT_BYTES)
            with gzip.GzipFile(fileobj=bounded, mode='wb', mtime=0) as target:
                source_bytes = 0
                while True:
                    chunk = stream.read(65536)
                    if not chunk:
                        break
                    source_bytes += len(chunk)
                    target.write(chunk)
            if source_bytes == 0:
                raise RuntimeError('temporary export stream was empty')
            state['exportBytes'] = bounded.count
    except BaseException as exc:
        state.setdefault('reason', 'export-limit' if isinstance(exc, ExportLimitExceeded) else 'export-write-failed')
        try:
            stop_and_wait(process)
        except (OSError, RuntimeError, subprocess.TimeoutExpired):
            state['terminationError'] = True


def output(*args):
    return subprocess.check_output(args)


def stop_and_wait(process):
    """Stop this build's process tree, then reap the direct child."""
    if process is None:
        return
    if process.poll() is None:
        if os.name == 'nt':
            result = subprocess.run(['taskkill', '/PID', str(process.pid), '/T', '/F'],
                                    stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL, timeout=10)
            if result.returncode != 0 and process.poll() is None:
                raise RuntimeError('owned build process tree termination failed')
        else:
            process.terminate()
        try:
            process.wait(timeout=10)
        except subprocess.TimeoutExpired:
            process.kill()
    process.wait(timeout=10)


def docker_output(*args):
    return subprocess.check_output(["docker", *args], timeout=60).decode().strip()


def measure_build_budget():
    vhdx = Path(os.environ['LOCALAPPDATA']) / 'Docker' / 'wsl' / 'disk' / 'docker_data.vhdx'
    current = vhdx.stat().st_size
    free = shutil.disk_usage(vhdx.anchor).free
    growth = min(BUILD_GROWTH_LIMIT_BYTES, free - MIN_HOST_FREE_BYTES)
    if growth <= 0:
        raise RuntimeError('insufficient host free space for build')
    return current, free, current + growth


def cleanup_candidate(tag, builder):
    """Remove only this run's tag, if it exists and no container references it."""
    tags = docker_output("image", "ls", "--format", "{{.Repository}}:{{.Tag}}").splitlines()
    if tag not in tags:
        return "absent"
    image_id = docker_output("image", "inspect", "--format", "{{.Id}}", tag)
    if not re.fullmatch(r"sha256:[a-f0-9]{64}", image_id):
        raise RuntimeError("candidate image identity invalid")
    owner = docker_output("image", "inspect", "--format", '{{index .Config.Labels "org.leaf.release.builder"}}', tag)
    if owner != builder:
        raise RuntimeError("candidate image is not owned by this build")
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


def watch_build(stop, state, processes, vhdx, max_bytes, seconds, clock=time.monotonic):
    deadline = clock() + seconds
    while not stop.is_set():
        try:
            size = vhdx.stat().st_size
            state['maxVhdxBytes'] = max(state.get('maxVhdxBytes', 0), size)
            if size >= VHDX_TARGET_BYTES:
                state['targetExceeded'] = True
            if size >= max_bytes:
                state['reason'] = 'build-growth-limit'
            elif shutil.disk_usage(vhdx.anchor).free < MIN_HOST_FREE_BYTES:
                state['reason'] = 'host-free-space-limit'
            elif clock() >= deadline:
                state['reason'] = 'build-timeout'
        except OSError:
            state['reason'] = 'vhdx-monitor-unavailable'
        if state.get('reason'):
            for process in processes:
                try:
                    stop_and_wait(process)
                except (OSError, RuntimeError, subprocess.TimeoutExpired):
                    state['terminationError'] = True
            return
        stop.wait(0.5)


def monitored_docker(args, receipt, deadline):
    remaining = deadline - time.monotonic()
    if remaining <= 0:
        receipt['reason'] = 'build-timeout'
        raise RuntimeError('build stopped: build-timeout')
    vhdx = Path(os.environ['LOCALAPPDATA']) / 'Docker' / 'wsl' / 'disk' / 'docker_data.vhdx'
    if vhdx.stat().st_size >= receipt['vhdxLimitBytes']:
        receipt['reason'] = 'build-growth-limit'
        raise RuntimeError('build stopped: build-growth-limit')
    if shutil.disk_usage(vhdx.anchor).free < MIN_HOST_FREE_BYTES:
        receipt['reason'] = 'host-free-space-limit'
        raise RuntimeError('build stopped: host-free-space-limit')
    process = subprocess.Popen(['docker', *args], stdout=subprocess.PIPE, stderr=subprocess.DEVNULL)
    stop = threading.Event()
    monitor = threading.Thread(target=watch_build, args=(stop, receipt, (process,), vhdx,
                                      receipt['vhdxLimitBytes'], remaining), daemon=True)
    monitor.start()
    try:
        stdout, _ = process.communicate()
        if receipt.get('reason'):
            raise RuntimeError('build stopped: ' + receipt['reason'])
        if process.returncode != 0:
            raise RuntimeError('docker command failed with exit ' + str(process.returncode))
        return stdout.decode().strip()
    finally:
        stop.set()
        monitor.join(timeout=2)
        stop_and_wait(process)


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--repo", required=True)
    parser.add_argument("--commit", required=True, help="Full 40-character commit SHA")
    parser.add_argument("--tag", required=True, help="Candidate image tag")
    parser.add_argument("--node-digest", required=True, help="Pinned node registry sha256 digest")
    parser.add_argument("--uv-digest", required=True, help="Pinned uv registry sha256 digest")
    parser.add_argument("--node-image-id", required=True, help="Expected local node image ID")
    parser.add_argument("--uv-image-id", required=True, help="Expected local uv image ID")
    parser.add_argument("--go-digest", help="Pinned Go registry sha256 digest when the Go builder is used")
    parser.add_argument("--go-image-id", help="Expected local Go image ID")
    parser.add_argument("--buildkit-image", help="Locally available BuildKit image pinned by digest")
    parser.add_argument("--receipt-dir", help="Directory for this run's build receipt")
    parser.add_argument("--max-seconds", type=int, default=1800)
    parser.add_argument("--staged-export", action="store_true", help="Use D: temporary archive only when specifically approved")
    parser.add_argument("--staged-export-dir", help="Existing directory for the bounded temporary export")
    parser.add_argument("--build", action="store_true", help="Actually build; otherwise preflight only")
    args = parser.parse_args()
    if args.staged_export != bool(args.staged_export_dir):
        raise ValueError("staged export requires an explicit existing export directory")
    if args.staged_export and not Path(args.staged_export_dir).is_dir():
        raise ValueError("staged export directory does not exist")
    if not re.fullmatch(r"[0-9a-f]{40}", args.commit):
        raise ValueError("commit must be a full lowercase SHA")
    if args.build and (not re.fullmatch(r"[a-z0-9][a-z0-9._/-]*@sha256:[a-f0-9]{64}", args.buildkit_image or "") or not args.receipt_dir):
        raise ValueError("build requires a pinned BuildKit image and receipt directory")
    if args.build and not re.fullmatch(r"riverchat-release-[a-f0-9]{32}:[a-z0-9][a-z0-9._-]*", args.tag):
        raise ValueError("candidate tag must be unique to this release")
    if args.max_seconds < 1 or args.max_seconds > 1800:
        raise ValueError("build time limit must be 1 to 1800 seconds")
    git = ["git", "-C", args.repo]
    actual = output(*git, "rev-parse", args.commit + "^{commit}").decode().strip()
    if actual != args.commit:
        raise ValueError("commit does not resolve exactly")
    dockerfile = output(*git, "show", args.commit + ":Dockerfile").decode()
    froms = re.findall(r"(?im)^\s*FROM\s+(\S+)", dockerfile)
    stages = re.findall(r"(?im)^\s*FROM\s+\S+\s+AS\s+(\S+)\s*$", dockerfile)
    externals = re.findall(r"(?im)^\s*COPY\s+--from=(\S+)", dockerfile)
    legacy = (froms == [NODE, "runtime-base", "runtime-base"] and
              stages == ["runtime-base", "build", "runtime"] and
              externals == [UV, "build"])
    with_go = (froms == [GO, NODE, "runtime-base", "runtime-base"] and
               stages == ["openim-agent-receiver-build", "runtime-base", "build", "runtime"] and
               externals == [UV, "build", "openim-agent-receiver-build"])
    if not (legacy or with_go):
        raise ValueError("Dockerfile build inputs differ from the approved clean-base recipe")
    if with_go and (not args.go_digest or not args.go_image_id):
        raise ValueError("Go builder requires a pinned digest and expected image ID")
    if legacy and (args.go_digest or args.go_image_id):
        raise ValueError("Go image arguments do not match the legacy Dockerfile")
    camera = output(*git, "show", args.commit + ":" + CAMERA_PATH)
    required_camera = output(*git, "show", CAMERA_COMMIT + ":" + CAMERA_PATH)
    if camera_picker_source(camera) != camera_picker_source(required_camera):
        raise ValueError("candidate does not contain the currently deployed camera source")
    shutdown_sha256 = hashlib.sha256(output(*git, "show", args.commit + ":" + SHUTDOWN_PATH)).hexdigest()
    for digest in (args.node_digest, args.uv_digest, *([args.go_digest] if with_go else [])):
        if not re.fullmatch(r"sha256:[0-9a-f]{64}", digest):
            raise ValueError("base digest must be a full sha256 digest")
    pinned_node = NODE + "@" + args.node_digest
    pinned_uv = UV + "@" + args.uv_digest
    inputs = [(pinned_node, args.node_image_id), (pinned_uv, args.uv_image_id)]
    if with_go:
        inputs.append((GO + "@" + args.go_digest, args.go_image_id))
    for tag, expected in inputs:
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
    preexisting_buildkit = set(docker_output("ps", "-aq", "--no-trunc", "--filter",
                                              "ancestor=" + args.buildkit_image).splitlines())
    preexisting_anonymous = set(docker_output("volume", "ls", "-q", "--filter",
                                               "label=com.docker.volume.anonymous").splitlines())
    builder = "riverchat-release-" + uuid.uuid4().hex
    owned_container = "buildx_buildkit_" + builder + "0"
    owned_volume = owned_container + "_state"
    owner_label = "riverchat.release.owner=" + builder
    initial_vhdx, host_free, build_limit = measure_build_budget()
    receipt = {"schemaVersion": 1, "builderName": builder, "candidateTag": args.tag,
               "commit": args.commit, "shutdownSourceSha256": shutdown_sha256,
               "buildInputs": [{"reference": tag, "imageId": image_id} for tag, image_id in inputs],
               "status": "failed", "cacheCleanup": "pending",
               "maxSeconds": args.max_seconds, "vhdxTargetBytes": VHDX_TARGET_BYTES,
               "initialVhdxBytes": initial_vhdx, "hostFreeBytesBefore": host_free,
               "vhdxLimitBytes": build_limit, "minHostFreeBytes": MIN_HOST_FREE_BYTES,
               "exportLimitBytes": EXPORT_LIMIT_BYTES,
               "ownedContainer": owned_container, "ownedVolume": owned_volume}
    create_attempted = False
    create_confirmed = False
    build_started = False
    build_succeeded = False
    export_succeeded = False
    load_error = None
    export_directory = Path(tempfile.mkdtemp(prefix='riverchat-export-', dir=args.staged_export_dir)) if args.staged_export else None
    export_path = export_directory / 'candidate.tar.gz' if export_directory else None
    deadline = time.monotonic() + args.max_seconds
    try:
        receipt['stage'] = 'register-builder'
        create_attempted = True
        monitored_docker(["buildx", "create", "--name", builder, "--driver", "docker-container",
                      "--driver-opt", "image=" + args.buildkit_image,
                      "--driver-opt", "memory=6g", "--driver-opt", "memory-swap=6g",
                      "--driver-opt", "cpu-period=100000", "--driver-opt", "cpu-quota=200000",
                      "--driver-opt", "restart-policy=no"], receipt, deadline)
        create_confirmed = True
        # buildx 0.37.1 probes GPU support during creation. Supplying its
        # expected named container avoids that probe; it has no GPU request.
        receipt['stage'] = 'create-owned-volume'
        monitored_docker(["volume", "create", "--label", owner_label, owned_volume], receipt,
                         min(deadline, time.monotonic() + 45))
        receipt['stage'] = 'create-no-gpu-builder-container'
        monitored_docker(["create", "--name", owned_container, "--label", owner_label,
                          "--privileged", "--init", "--restart", "no",
                          "--memory", "6g", "--memory-swap", "6g", "--cpus", "2",
                          "--mount", "type=volume,source=" + owned_volume + ",target=/var/lib/buildkit",
                          args.buildkit_image], receipt, min(deadline, time.monotonic() + 45))
        build_started = True
        receipt['stage'] = 'build-candidate'
        build_candidate(args, git, dockerfile, pinned_node, pinned_uv, builder, receipt, deadline, shutdown_sha256, export_path)
        if export_path is not None:
            if not export_path.is_file() or export_path.stat().st_size == 0:
                raise RuntimeError('candidate export missing')
            receipt['exportBytes'] = export_path.stat().st_size
        export_succeeded = True
        receipt['stage'] = 'export-complete'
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
                owned_names = docker_output("ps", "-a", "--filter", "name=^/" + owned_container + "$",
                                            "--format", "{{.Names}}").splitlines()
                owned_volumes = docker_output("volume", "ls", "-q", "--filter",
                                              "name=^" + owned_volume + "$").splitlines()
                if owned_volume in owned_volumes and owned_container not in owned_names:
                    labelled = docker_output("volume", "ls", "-q", "--filter", "label=" + owner_label).splitlines()
                    references = docker_output("ps", "-aq", "--filter", "volume=" + owned_volume).splitlines()
                    if owned_volume in labelled and not references:
                        docker_output("volume", "rm", owned_volume)
                        owned_volumes = docker_output("volume", "ls", "-q", "--filter",
                                                      "name=^" + owned_volume + "$").splitlines()
                remaining = set(docker_output("ps", "-aq", "--no-trunc", "--filter",
                                               "ancestor=" + args.buildkit_image).splitlines())
                new_containers = sorted(remaining - preexisting_buildkit)
                volumes = set(docker_output("volume", "ls", "-q", "--filter",
                                            "label=com.docker.volume.anonymous").splitlines())
                new_volumes = sorted(volumes - preexisting_anonymous)
                if new_containers or new_volumes or owned_container in owned_names or owned_volume in owned_volumes:
                    receipt["unverifiedBuildkitContainers"] = new_containers
                    receipt["unverifiedAnonymousVolumes"] = new_volumes
                    receipt["ownedContainerPresent"] = owned_container in owned_names
                    receipt["ownedVolumePresent"] = owned_volume in owned_volumes
                    receipt["cacheCleanup"] = "pending-unverified-resources"
                else:
                    receipt["cacheCleanup"] = "removed"
            except (RuntimeError, subprocess.SubprocessError, OSError):
                receipt["cacheCleanup"] = "failed"
        if export_succeeded and receipt['cacheCleanup'] == 'removed':
            try:
                if export_path is not None:
                    receipt['stage'] = 'load-candidate'
                    monitored_docker(['image', 'load', '--input', str(export_path)], receipt, deadline)
                receipt['imageId'] = docker_output('image', 'inspect', '--format', '{{.Id}}', args.tag)
                if not re.fullmatch(r'sha256:[a-f0-9]{64}', receipt['imageId']):
                    raise RuntimeError('candidate image identity invalid')
                revision = docker_output('image', 'inspect', '--format',
                                         '{{index .Config.Labels "org.opencontainers.image.revision"}}', args.tag)
                shutdown = docker_output('image', 'inspect', '--format',
                                         '{{index .Config.Labels "org.leaf.runtime.shutdown-git-blob-sha256"}}', args.tag)
                if revision != args.commit or shutdown != shutdown_sha256:
                    raise RuntimeError('candidate image labels do not match source')
                build_succeeded = True
                receipt['status'] = 'built'
                receipt['stage'] = 'build-complete'
            except BaseException as exc:
                load_error = exc
                receipt['partialLoadLayers'] = 'unverified'
        if not build_succeeded and build_started:
            try:
                receipt["candidateCleanup"] = cleanup_candidate(args.tag, builder)
            except (RuntimeError, subprocess.SubprocessError, OSError):
                receipt["candidateCleanup"] = "failed"
        elif not build_succeeded:
            receipt["candidateCleanup"] = "not-started"
        try:
            if export_path is not None:
                if export_path.exists():
                    export_path.unlink()
                export_directory.rmdir()
                receipt['tempExportCleanup'] = 'removed'
            else:
                receipt['tempExportCleanup'] = 'not-applicable'
        except OSError:
            receipt['tempExportCleanup'] = 'failed'
        print("BUILD_RECEIPT=" + str(write_build_receipt(args.receipt_dir, receipt)), flush=True)
        if receipt["cacheCleanup"] != "removed" or receipt.get("candidateCleanup") == "failed" or receipt['tempExportCleanup'] not in ('removed', 'not-applicable'):
            raise RuntimeError("build cleanup incomplete; see receipt")
        if load_error is not None:
            raise load_error
    print("BUILD_COMPLETE: verify image contents and runtime before deployment")


def make_build_command(args, builder, output_args, shutdown_sha256):
    command = [
        "docker", "buildx", "build", "--builder", builder, *output_args, "--pull=false",
        "--file", "Dockerfile", "--tag", args.tag,
        "--resource", "memory=6g", "--resource", "cpu-period=100000", "--resource", "cpu-quota=200000",
        "--build-arg", "BUILD_COMMIT=" + args.commit,
        "--build-arg", "BUILD_SHUTDOWN_SOURCE_SHA256=" + shutdown_sha256,
        "--label", "org.opencontainers.image.revision=" + args.commit,
        "--label", "org.leaf.release.builder=" + builder,
        "--label", "org.leaf.release.whatsapp-camera=" + CAMERA_COMMIT,
    ]
    command.append("-")
    return command


def build_candidate(args, git, dockerfile, pinned_node, pinned_uv, builder, receipt, deadline, shutdown_sha256, export_path):
    # The release recipe is taken from the commit; only external image references
    # are replaced in the build stream with the already-checked immutable digests.
    pinned_dockerfile = dockerfile.replace("FROM " + NODE, "FROM " + pinned_node)
    if args.go_digest:
        pinned_dockerfile = pinned_dockerfile.replace("FROM " + GO, "FROM " + GO + "@" + args.go_digest, 1)
    pinned_dockerfile = pinned_dockerfile.replace("--from=" + UV, "--from=" + pinned_uv, 1).encode()
    archive = None
    build = None
    completed = False
    stop_monitor = threading.Event()
    monitor = None
    exporter = None
    try:
        vhdx = Path(os.environ['LOCALAPPDATA']) / 'Docker' / 'wsl' / 'disk' / 'docker_data.vhdx'
        if vhdx.stat().st_size >= receipt['vhdxLimitBytes']:
            receipt['reason'] = 'build-growth-limit'
            raise RuntimeError('build stopped: build-growth-limit')
        if deadline <= time.monotonic():
            receipt['reason'] = 'build-timeout'
            raise RuntimeError('build stopped: build-timeout')
        archive = subprocess.Popen([*git, "archive", "--format=tar", args.commit], stdout=subprocess.PIPE)
        output_args = ['--load'] if export_path is None else ['--output', 'type=docker,dest=-']
        build_command = make_build_command(args, builder, output_args, shutdown_sha256)
        build = subprocess.Popen(build_command, stdin=subprocess.PIPE, stdout=subprocess.PIPE if export_path is not None else None)
        if export_path is not None:
            exporter = threading.Thread(target=write_export, args=(build.stdout, export_path, receipt, build), daemon=True)
            exporter.start()
        remaining = deadline - time.monotonic()
        if remaining <= 0:
            receipt['reason'] = 'build-timeout'
            raise RuntimeError('build stopped: build-timeout')
        monitor = threading.Thread(target=watch_build, args=(stop_monitor, receipt, (build, archive), vhdx,
                                           receipt['vhdxLimitBytes'], remaining), daemon=True)
        monitor.start()
        found = False
        # GNU format avoids a leading PAX metadata header that buildx can
        # mistake for a Dockerfile when it peeks only the first 1024 bytes.
        with tarfile.open(fileobj=archive.stdout, mode="r|*") as source, tarfile.open(fileobj=build.stdin, mode="w|", format=tarfile.GNU_FORMAT) as target:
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
        drain_archive_tail(archive.stdout)
        archive.stdout.close()
        build_status = build.wait()
        archive_status = archive.wait()
        if exporter is not None:
            exporter.join(timeout=10)
            if exporter.is_alive():
                raise RuntimeError('candidate export stream did not finish')
        if receipt.get('reason'):
            raise RuntimeError('build stopped: ' + receipt['reason'])
        if build_status or archive_status:
            raise RuntimeError(f"build failed (docker={build_status}, archive={archive_status})")
        completed = True
    finally:
        stop_monitor.set()
        if monitor is not None:
            monitor.join(timeout=2)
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
            if exporter is not None:
                exporter.join(timeout=10)
                if exporter.is_alive():
                    raise RuntimeError('candidate export cleanup did not finish')
    inputs = [(pinned_node, args.node_image_id), (pinned_uv, args.uv_image_id)]
    if args.go_digest:
        inputs.append((GO + "@" + args.go_digest, args.go_image_id))
    for tag, expected in inputs:
        actual_id = output("docker", "image", "inspect", tag, "--format", "{{.Id}}").decode().strip()
        if actual_id != expected:
            raise RuntimeError("build input tag changed during build; candidate not approved: " + tag)


if __name__ == "__main__":
    try:
        main()
    except (ValueError, RuntimeError, subprocess.CalledProcessError) as exc:
        print("STOP: " + str(exc), file=sys.stderr)
        sys.exit(1)
