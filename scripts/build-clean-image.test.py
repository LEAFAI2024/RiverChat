import contextlib
import hashlib
import importlib.util
import io
import json
import os
from pathlib import Path
import sys
import tarfile
import tempfile
import threading
import unittest
from unittest.mock import patch

spec = importlib.util.spec_from_file_location('build_clean_image', Path(__file__).with_name('build-clean-image.py'))
module = importlib.util.module_from_spec(spec)
spec.loader.exec_module(module)
SHA = 'a' * 40
IMAGE = 'sha256:' + 'b' * 64
DIGEST = 'sha256:' + 'c' * 64
TAG = 'riverchat-release-' + 'd' * 32 + ':candidate'


class BuildLifecycleTests(unittest.TestCase):
    def run_case(self, failure=None, create_failure=None, orphan=False, container_failure=None, load_failure=None, bad_label=False):
        calls = []
        builders = set()
        created = [False]
        volumes = set()
        def fake_output(*args):
            if 'rev-parse' in args:
                return SHA.encode()
            if 'show' in args and args[-1].endswith(':Dockerfile'):
                return (f'FROM {module.NODE} AS runtime-base\nCOPY --from={module.UV} /a /b\n'
                        'FROM runtime-base AS build\nFROM runtime-base AS runtime\n'
                        'COPY --from=build /app /app\n').encode()
            if 'show' in args:
                return b'camera'
            return IMAGE.encode()

        def fake_docker(*args):
            calls.append(args)
            if args[:2] == ('buildx', 'create'):
                builders.add(args[3])
                created[0] = True
                if create_failure:
                    raise create_failure
                return args[3]
            if args[:2] == ('buildx', 'ls'):
                return '\n'.join(builders)
            if args[:2] == ('buildx', 'rm'):
                builders.remove(args[2])
                return args[2]
            if args[:2] == ('volume', 'create'):
                volumes.add(args[-1])
                return args[-1]
            if args[:2] == ('volume', 'ls'):
                return '\n'.join(volumes)
            if args[:2] == ('volume', 'rm'):
                volumes.remove(args[-1])
                return args[-1]
            if args[0] == 'create' and container_failure:
                raise container_failure
            if args[:2] == ('image', 'inspect'):
                if 'org.opencontainers.image.revision' in args[3]: return 'wrong' if bad_label else SHA
                if 'org.leaf.runtime.shutdown-git-blob-sha256' in args[3]: return hashlib.sha256(b'camera').hexdigest()
                return IMAGE
            if args[:2] == ('image', 'load') and load_failure:
                raise load_failure
            if args[:2] == ('ps', '-aq') and orphan and created[0] and any(str(x).startswith('ancestor=') for x in args):
                return 'container-id'
            return ''

        def fake_build(*args):
            if failure:
                raise failure
            args[-1].write_bytes(b'synthetic-export')

        with tempfile.TemporaryDirectory() as directory:
            argv = ['build', '--repo', '.', '--commit', SHA, '--tag', TAG,
                    '--node-digest', DIGEST, '--uv-digest', DIGEST,
                    '--node-image-id', IMAGE, '--uv-image-id', IMAGE,
                    '--buildkit-image', 'moby/buildkit@' + DIGEST,
                    '--receipt-dir', directory, '--build']
            with patch.object(sys, 'argv', argv), patch.object(module, 'output', side_effect=fake_output), \
                    patch.object(module, 'docker_output', side_effect=fake_docker), \
                    patch.object(module, 'monitored_docker', side_effect=lambda args, receipt, deadline: fake_docker(*args)), \
                    patch.object(module, 'build_candidate', side_effect=fake_build) as build_mock, \
                    contextlib.redirect_stdout(io.StringIO()):
                if failure or create_failure or orphan or container_failure or load_failure or bad_label:
                    with self.assertRaises(type(failure or create_failure or container_failure or load_failure or RuntimeError())):
                        module.main()
                else:
                    module.main()
            receipts = list(Path(directory).glob('*.json'))
            self.assertEqual(len(receipts), 1)
            receipt = json.loads(receipts[0].read_text())
            self.assertEqual(receipt['shutdownSourceSha256'], hashlib.sha256(b'camera').hexdigest())
            if build_mock.called:
                self.assertEqual(build_mock.call_args.args[-2], receipt['shutdownSourceSha256'])
            self.assertEqual(receipt['tempExportCleanup'], 'removed')
            self.assertEqual(receipt['cacheCleanup'], 'pending-unverified-resources' if orphan else 'removed')
            self.assertTrue(any(c[:2] == ('buildx', 'rm') for c in calls))
            if any(c[:2] == ('image', 'load') for c in calls):
                self.assertLess(next(i for i, c in enumerate(calls) if c[:2] == ('buildx', 'rm')),
                                next(i for i, c in enumerate(calls) if c[:2] == ('image', 'load')))
            self.assertEqual(volumes, set())
            create = next(c for c in calls if c[:2] == ('buildx', 'create'))
            self.assertIn('memory=6g', create)
            self.assertIn('memory-swap=6g', create)
            self.assertIn('cpu-quota=200000', create)
            if not create_failure:
                provision = next(c for c in calls if c[0] == 'create')
                self.assertIn('--privileged', provision)
                self.assertIn('--init', provision)
                self.assertIn('--memory-swap', provision)
                self.assertNotIn('--gpus', provision)
                self.assertTrue(any(str(value).startswith('riverchat.release.owner=') for value in provision))
            if orphan:
                self.assertEqual(receipt['unverifiedBuildkitContainers'], ['container-id'])
            elif create_failure or container_failure:
                self.assertEqual(receipt['status'], 'failed')
                self.assertEqual(receipt['candidateCleanup'], 'not-started')
            elif failure or load_failure or bad_label:
                self.assertEqual(receipt['status'], 'failed')
                self.assertEqual(receipt['candidateCleanup'], 'absent')
            else:
                self.assertEqual(receipt['status'], 'built')
                self.assertEqual(receipt['imageId'], IMAGE)

    def test_success(self):
        self.run_case()

    def test_failure(self):
        self.run_case(RuntimeError('synthetic failure'))

    def test_cancel(self):
        self.run_case(KeyboardInterrupt())

    def test_create_cancel_after_server_created_builder(self):
        self.run_case(create_failure=KeyboardInterrupt())

    def test_create_timeout_after_server_created_builder(self):
        self.run_case(create_failure=module.subprocess.TimeoutExpired('docker', 60))

    def test_orphan_prevents_cleanup_success(self):
        self.run_case(orphan=True)

    def test_owned_volume_removed_when_container_create_fails(self):
        self.run_case(container_failure=RuntimeError('synthetic create failure'))

    def test_load_failure_removes_export_after_builder_cleanup(self):
        self.run_case(load_failure=RuntimeError('synthetic load failure'))

    def test_loaded_image_with_wrong_revision_is_not_accepted(self):
        self.run_case(bad_label=True)

    def test_monitor_stops_owned_processes_at_disk_limit(self):
        class Process:
            stopped = False
            def poll(self): return 0 if self.stopped else None
            def terminate(self): self.stopped = True
            def wait(self, timeout): return 0
        class Vhdx:
            def stat(self): return type('Stat', (), {'st_size': 100})()
        processes = [Process(), Process()]
        state = {}
        with patch.object(module, 'stop_and_wait', side_effect=lambda process: process.terminate()):
            module.watch_build(threading.Event(), state, processes, Vhdx(), 100, 10)
        self.assertEqual(state['reason'], 'vhdx-limit')
        self.assertTrue(all(p.stopped for p in processes))

    def test_monitor_stops_when_vhdx_unavailable(self):
        class Vhdx:
            def stat(self): raise OSError('unavailable')
        state = {}
        module.watch_build(threading.Event(), state, [], Vhdx(), 100, 10)
        self.assertEqual(state['reason'], 'vhdx-monitor-unavailable')

    def test_monitor_stops_at_time_limit(self):
        class Vhdx:
            def stat(self): return type('Stat', (), {'st_size': 1})()
        state = {}
        moments = iter([0, 2])
        module.watch_build(threading.Event(), state, [], Vhdx(), 100, 1, clock=lambda: next(moments))
        self.assertEqual(state['reason'], 'build-timeout')

    def test_sixty_gib_limit_allows_current_size_and_stops_at_limit(self):
        class Vhdx:
            def __init__(self, size): self.size = size
            def stat(self): return type('Stat', (), {'st_size': self.size})()
        class OnePass:
            done = False
            def is_set(self): return self.done
            def wait(self, seconds): self.done = True
        state = {}
        module.watch_build(OnePass(), state, [], Vhdx(64331186176), module.VHDX_LIMIT_BYTES, 10)
        self.assertNotIn('reason', state)
        state = {}
        module.watch_build(threading.Event(), state, [], Vhdx(module.VHDX_LIMIT_BYTES), module.VHDX_LIMIT_BYTES, 10)
        self.assertEqual(state['reason'], 'vhdx-limit')

    def test_monitored_builder_create_uses_owned_process(self):
        class Process:
            returncode = 0
            def communicate(self): return (b'created', None)
            def poll(self): return 0
            def wait(self, timeout): return 0
        with tempfile.TemporaryDirectory() as directory:
            vhdx = Path(directory) / 'Docker' / 'wsl' / 'disk' / 'docker_data.vhdx'
            vhdx.parent.mkdir(parents=True)
            vhdx.touch()
            receipt = {'vhdxLimitBytes': 100}
            with patch.dict(os.environ, {'LOCALAPPDATA': directory}), \
                    patch.object(module.subprocess, 'Popen', return_value=Process()) as start:
                result = module.monitored_docker(['buildx', 'create'], receipt, module.time.monotonic() + 10)
            self.assertEqual(result, 'created')
            self.assertEqual(start.call_args.args[0], ['docker', 'buildx', 'create'])

    def test_gnu_stream_starts_with_readable_archive_header(self):
        stream = io.BytesIO()
        info = tarfile.TarInfo('.gitattributes')
        info.size = 1
        info.pax_headers = {'mtime': '1794000000.123456'}
        with tarfile.open(fileobj=stream, mode='w|', format=tarfile.GNU_FORMAT) as target:
            target.addfile(info, io.BytesIO(b'x'))
        header = stream.getvalue()[:1024]
        self.assertFalse(header.startswith(b'././@PaxHeader'))
        with tarfile.open(fileobj=io.BytesIO(header), mode='r:') as source:
            self.assertEqual(source.next().name, '.gitattributes')


if __name__ == '__main__':
    unittest.main()
