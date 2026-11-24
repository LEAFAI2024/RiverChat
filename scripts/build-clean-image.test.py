import contextlib
import gzip
import hashlib
import importlib.util
import io
import json
import os
from pathlib import Path
import subprocess
import sys
import tarfile
import tempfile
import threading
from types import SimpleNamespace
import unittest
from unittest.mock import patch

spec = importlib.util.spec_from_file_location('build_clean_image', Path(__file__).with_name('build-clean-image.py'))
module = importlib.util.module_from_spec(spec)
spec.loader.exec_module(module)
SHA = 'a' * 40
IMAGE = 'sha256:' + 'b' * 64
DIGEST = 'sha256:' + 'c' * 64
TAG = 'riverchat-release-' + 'd' * 32 + ':candidate'
CAMERA_SOURCE = (b"import CameraCaptureDialog from '~/components/Chat/Input/Composer/CameraCaptureDialog';\n"
                 b'export function FilePicker(\nreturn <CameraCaptureDialog />;\n}\n'
                 b'export function MemberSelector(\n')


class ArchiveStreamTests(unittest.TestCase):
    def test_archive_padding_is_drained_before_writer_exits(self):
        data = io.BytesIO()
        with tarfile.open(fileobj=data, mode='w') as archive:
            info = tarfile.TarInfo('Dockerfile')
            info.size = 1
            archive.addfile(info, io.BytesIO(b'x'))
        code = ('import sys; sys.stdout.buffer.write(bytes.fromhex(sys.argv[1])); '
                'sys.stdout.buffer.write(b"\\0" * (2 * 1024 * 1024))')
        proc = subprocess.Popen([sys.executable, '-c', code, data.getvalue().hex()], stdout=subprocess.PIPE)
        try:
            with tarfile.open(fileobj=proc.stdout, mode='r|*') as archive:
                self.assertEqual([item.name for item in archive], ['Dockerfile'])
            module.drain_archive_tail(proc.stdout)
            proc.stdout.close()
            self.assertEqual(proc.wait(timeout=10), 0)
        finally:
            if proc.poll() is None:
                proc.kill()
                proc.wait()


class CameraPreflightTests(unittest.TestCase):
    def test_other_controls_can_change_without_changing_camera(self):
        self.assertEqual(module.camera_picker_source(CAMERA_SOURCE),
                         module.camera_picker_source(b'// other controls changed\n' + CAMERA_SOURCE))

    def test_camera_change_or_missing_dialog_is_detected(self):
        self.assertNotEqual(module.camera_picker_source(CAMERA_SOURCE),
                            module.camera_picker_source(CAMERA_SOURCE.replace(b'return <Camera', b'return <OtherCamera')))
        with self.assertRaises(ValueError):
            module.camera_picker_source(CAMERA_SOURCE.replace(b'import CameraCaptureDialog', b'import OtherDialog'))


class CandidateCleanupTests(unittest.TestCase):
    def run_cleanup(self, owner='builder-1', references=''):
        calls = []

        def docker(*args):
            calls.append(args)
            if args[:2] == ('image', 'ls'):
                return TAG
            if args[:2] == ('image', 'inspect'):
                return owner if 'org.leaf.release.builder' in args[3] else IMAGE
            if args[:2] == ('ps', '-aq'):
                return 'container-1' if references else ''
            if args[0] == 'inspect':
                return references
            return ''

        with patch.object(module, 'docker_output', side_effect=docker):
            result = module.cleanup_candidate(TAG, 'builder-1')
        return result, calls

    def test_removes_only_owned_unreferenced_candidate(self):
        result, calls = self.run_cleanup()
        self.assertEqual(result, 'removed')
        self.assertIn(('image', 'rm', TAG), calls)

    def test_rejects_candidate_owned_by_another_build(self):
        with self.assertRaisesRegex(RuntimeError, 'not owned'):
            self.run_cleanup(owner='builder-2')

    def test_rejects_candidate_used_by_container(self):
        with self.assertRaisesRegex(RuntimeError, 'referenced'):
            self.run_cleanup(references=IMAGE)


class BuildLifecycleTests(unittest.TestCase):
    def test_handoff_url_is_opt_in_and_exact(self):
        args = SimpleNamespace(commit=SHA, tag=TAG, voice_handoff_url='http://localhost:33090/voice-engine/',
                               voice_child_context=None)
        command = module.make_build_command(args, 'builder-1', ['--load'], 'a' * 64)
        self.assertIn('VITE_LEAF_VOICE_HANDOFF_VERIFIED_URL=http://localhost:33090/voice-engine/', command)
        with tempfile.TemporaryDirectory() as context:
            args.voice_child_context = context
            command = module.make_build_command(args, 'builder-1', ['--load'], 'a' * 64)
            self.assertIn('voice-assets=' + str(Path(context).resolve()), command)
            self.assertIn('org.leaf.voice.source=' + module.VOICE_CHILD_SOURCE_COMMIT, command)
            self.assertIn('org.leaf.voice.manifest.sha256=' + module.VOICE_CHILD_MANIFEST_SHA256, command)
        args.voice_handoff_url = None
        args.voice_child_context = None
        command = module.make_build_command(args, 'builder-1', ['--load'], 'a' * 64)
        self.assertFalse(any(value.startswith('VITE_LEAF_VOICE_HANDOFF_VERIFIED_URL=') for value in command))
        self.assertFalse(any(value.startswith('voice-assets=') for value in command))

    def make_voice_context(self, root, relative='voice-engine/index.html', content=b'<html>http://localhost:33090</html>'):
        (root / 'www' / 'voice-engine').mkdir(parents=True)
        (root / 'www' / relative).write_bytes(content)
        digest = hashlib.sha256(content).hexdigest()
        source_manifest = f'{digest}  {relative}  <- .next/{relative}\n'.encode()
        (root / 'source-manifest.txt').write_bytes(source_manifest)
        manifest = {'schemaVersion': 1, 'engineSourceCommit': 'e' * 40, 'fileCount': 1,
                    'totalBytes': len(content), 'files': [{'path': relative, 'bytes': len(content), 'sha256': digest}]}
        (root / 'asset-manifest.json').write_text(json.dumps(manifest), encoding='utf-8')
        (root / 'www.sha256').write_bytes(f'{digest}  {relative}\n'.encode())
        for name in ('Dockerfile', 'voice.conf', 'build-receipt.json'):
            (root / name).write_text('metadata', encoding='utf-8')
        return hashlib.sha256(source_manifest).hexdigest(), len(content)

    def test_voice_context_checks_identity_hashes_and_exact_file_set(self):
        with tempfile.TemporaryDirectory() as temporary:
            root = Path(temporary)
            source_sha, size = self.make_voice_context(root)
            result = module.validate_voice_child_context(root, expected_manifest_sha=source_sha,
                                                         expected_commit='e' * 40, expected_count=1,
                                                         expected_bytes=size, allowed_root=root.parent)
            self.assertEqual(result['fileCount'], 1)
            self.assertEqual(result['sourceManifestSha256'], source_sha)
            checksum = root / 'www.sha256'
            checksum.write_text(checksum.read_text(encoding='utf-8').splitlines()[0] + '\n', encoding='utf-8')
            self.assertEqual(
                module.validate_voice_child_context(root, expected_manifest_sha=source_sha,
                                                   expected_commit='e' * 40, expected_count=1,
                                                   expected_bytes=size, allowed_root=root.parent)['fileCount'],
                1,
            )
            checksum.write_text(checksum.read_text(encoding='utf-8') * 2, encoding='utf-8')
            with self.assertRaisesRegex(ValueError, 'duplicated'):
                module.validate_voice_child_context(root, expected_manifest_sha=source_sha,
                                                    expected_commit='e' * 40, expected_count=1,
                                                    expected_bytes=size, allowed_root=root.parent)
            (root / 'www' / 'unexpected.js').write_text('extra', encoding='utf-8')
            with self.assertRaisesRegex(ValueError, 'files differ'):
                module.validate_voice_child_context(root, expected_manifest_sha=source_sha,
                                                    expected_commit='e' * 40, expected_count=1,
                                                    expected_bytes=size, allowed_root=root.parent)

    def test_voice_context_rejects_path_traversal_and_bad_index_origin(self):
        with tempfile.TemporaryDirectory() as temporary:
            root = Path(temporary)
            source_sha, size = self.make_voice_context(root)
            manifest_path = root / 'asset-manifest.json'
            manifest = json.loads(manifest_path.read_text(encoding='utf-8'))
            manifest['files'][0]['path'] = '../escape.js'
            manifest_path.write_text(json.dumps(manifest), encoding='utf-8')
            with self.assertRaisesRegex(ValueError, 'escapes'):
                module.validate_voice_child_context(root, expected_manifest_sha=source_sha,
                                                    expected_commit='e' * 40, expected_count=1,
                                                    expected_bytes=size, allowed_root=root.parent)

        with tempfile.TemporaryDirectory() as temporary:
            root = Path(temporary)
            source_sha, size = self.make_voice_context(root, content=b'<html>http://localhost:33091</html>')
            with self.assertRaisesRegex(ValueError, 'trusted localhost:33090 origin'):
                module.validate_voice_child_context(root, expected_manifest_sha=source_sha,
                                                    expected_commit='e' * 40, expected_count=1,
                                                    expected_bytes=size, allowed_root=root.parent)

    def test_go_builder_rejects_missing_pin_before_image_inspection(self):
        dockerfile = (f'FROM {module.GO} AS openim-agent-receiver-build\n'
                      f'FROM {module.NODE} AS voice-assets\nRUN mkdir /www\n'
                      f'FROM {module.NODE} AS runtime-base\nCOPY --from={module.UV} /a /b\n'
                      'FROM runtime-base AS build\nFROM runtime-base AS runtime\n'
                      'COPY --from=voice-assets /www /assets\nCOPY --from=build /app /app\n'
                      'COPY --from=openim-agent-receiver-build /a /b\n')
        def fake_output(*args):
            if 'rev-parse' in args:
                return SHA.encode()
            if args[-1].endswith(':Dockerfile'):
                return dockerfile.encode()
            raise AssertionError('unexpected command: ' + repr(args))
        argv = ['build', '--repo', '.', '--commit', SHA, '--tag', TAG,
                '--node-digest', DIGEST, '--uv-digest', DIGEST,
                '--node-image-id', IMAGE, '--uv-image-id', IMAGE]
        with patch.object(sys, 'argv', argv), patch.object(module, 'output', side_effect=fake_output):
            with self.assertRaisesRegex(ValueError, 'Go builder requires'):
                module.main()

    def run_case(self, failure=None, create_failure=None, orphan=False, container_failure=None, load_failure=None, bad_label=False, staged=True, with_go=False):
        calls = []
        builders = set()
        created = [False]
        volumes = set()
        def fake_output(*args):
            if 'rev-parse' in args:
                return SHA.encode()
            if 'show' in args and args[-1].endswith(':Dockerfile'):
                prefix = f'FROM {module.GO} AS openim-agent-receiver-build\n' if with_go else ''
                suffix = 'COPY --from=openim-agent-receiver-build /a /b\n' if with_go else ''
                return (prefix + f'FROM {module.NODE} AS voice-assets\nRUN mkdir /www\n'
                        f'FROM {module.NODE} AS runtime-base\nCOPY --from={module.UV} /a /b\n'
                        'FROM runtime-base AS build\nFROM runtime-base AS runtime\n'
                        'COPY --from=voice-assets /www /assets\nCOPY --from=build /app /app\n' + suffix).encode()
            if 'show' in args and args[-1].endswith(':' + module.CAMERA_PATH):
                return CAMERA_SOURCE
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
            if args[-1] is not None:
                args[-1].write_bytes(b'synthetic-export')

        with tempfile.TemporaryDirectory() as directory:
            argv = ['build', '--repo', '.', '--commit', SHA, '--tag', TAG,
                    '--node-digest', DIGEST, '--uv-digest', DIGEST,
                    '--node-image-id', IMAGE, '--uv-image-id', IMAGE,
                    '--buildkit-image', 'moby/buildkit@' + DIGEST,
                    '--receipt-dir', directory, '--build']
            if staged:
                argv.extend(['--staged-export', '--staged-export-dir', directory])
            if with_go:
                argv.extend(['--go-digest', DIGEST, '--go-image-id', IMAGE])
            with patch.object(sys, 'argv', argv), patch.object(module, 'output', side_effect=fake_output), \
                    patch.object(module, 'docker_output', side_effect=fake_docker), \
                    patch.object(module, 'measure_build_budget', return_value=(100, 40 * 1024**3, 200)), \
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
            self.assertEqual(len(receipt['buildInputs']), 3 if with_go else 2)
            if with_go:
                self.assertIn({'reference': module.GO + '@' + DIGEST, 'imageId': IMAGE}, receipt['buildInputs'])
            self.assertEqual(receipt['shutdownSourceSha256'], hashlib.sha256(b'camera').hexdigest())
            if build_mock.called:
                self.assertEqual(build_mock.call_args.args[-2], receipt['shutdownSourceSha256'])
            self.assertEqual(receipt['tempExportCleanup'], 'removed' if staged else 'not-applicable')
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
                self.assertEqual(receipt['candidateCleanup'], 'absent')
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

    def test_go_builder_uses_pinned_input(self):
        self.run_case(with_go=True)

    def test_direct_build_does_not_create_export_archive(self):
        self.run_case(staged=False)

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

    @patch.object(module.shutil, 'disk_usage', return_value=SimpleNamespace(free=40 * 1024**3))
    def test_monitor_stops_owned_processes_at_disk_limit(self, _disk):
        class Process:
            stopped = False
            def poll(self): return 0 if self.stopped else None
            def terminate(self): self.stopped = True
            def wait(self, timeout): return 0
        class Vhdx:
            anchor = 'C:\\'
            def stat(self): return type('Stat', (), {'st_size': 100})()
        processes = [Process(), Process()]
        state = {}
        with patch.object(module, 'stop_and_wait', side_effect=lambda process: process.terminate()):
            module.watch_build(threading.Event(), state, processes, Vhdx(), 100, 10)
        self.assertEqual(state['reason'], 'build-growth-limit')
        self.assertTrue(all(p.stopped for p in processes))

    def test_monitor_stops_when_vhdx_unavailable(self):
        class Vhdx:
            def stat(self): raise OSError('unavailable')
        state = {}
        module.watch_build(threading.Event(), state, [], Vhdx(), 100, 10)
        self.assertEqual(state['reason'], 'vhdx-monitor-unavailable')

    @patch.object(module.shutil, 'disk_usage', return_value=SimpleNamespace(free=40 * 1024**3))
    def test_monitor_stops_at_time_limit(self, _disk):
        class Vhdx:
            anchor = 'C:\\'
            def stat(self): return type('Stat', (), {'st_size': 1})()
        state = {}
        moments = iter([0, 2])
        module.watch_build(threading.Event(), state, [], Vhdx(), 100, 1, clock=lambda: next(moments))
        self.assertEqual(state['reason'], 'build-timeout')

    @patch.object(module.shutil, 'disk_usage', return_value=SimpleNamespace(free=40 * 1024**3))
    def test_sixty_gib_is_target_and_growth_budget_is_limit(self, _disk):
        class Vhdx:
            anchor = 'C:\\'
            def __init__(self, size): self.size = size
            def stat(self): return type('Stat', (), {'st_size': self.size})()
        class OnePass:
            done = False
            def is_set(self): return self.done
            def wait(self, seconds): self.done = True
        state = {}
        limit = module.VHDX_TARGET_BYTES + 8 * 1024**3
        module.watch_build(OnePass(), state, [], Vhdx(module.VHDX_TARGET_BYTES), limit, 10)
        self.assertNotIn('reason', state)
        self.assertTrue(state['targetExceeded'])
        state = {}
        module.watch_build(threading.Event(), state, [], Vhdx(limit), limit, 10)
        self.assertEqual(state['reason'], 'build-growth-limit')

    @patch.object(module.shutil, 'disk_usage', return_value=SimpleNamespace(free=40 * 1024**3))
    def test_monitored_builder_create_uses_owned_process(self, _disk):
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

    def test_export_is_gzip_and_roundtrips(self):
        with tempfile.TemporaryDirectory() as directory:
            path = Path(directory) / 'candidate.tar.gz'
            state = {}
            module.write_export(io.BytesIO(b'example-image'), path, state, None)
            self.assertEqual(gzip.decompress(path.read_bytes()), b'example-image')
            self.assertLessEqual(path.stat().st_size, module.EXPORT_LIMIT_BYTES)
            self.assertEqual(state['exportBytes'], path.stat().st_size)

    def test_empty_export_stops_the_owned_build(self):
        with tempfile.TemporaryDirectory() as directory:
            state = {}
            with patch.object(module, 'stop_and_wait') as stop:
                module.write_export(io.BytesIO(b''), Path(directory) / 'candidate.tar.gz', state, 'owned-process')
            self.assertEqual(state['reason'], 'export-write-failed')
            stop.assert_called_once_with('owned-process')

    def test_export_cap_stops_owned_process_without_exceeding_limit(self):
        with tempfile.TemporaryDirectory() as directory:
            path = Path(directory) / 'candidate.tar.gz'
            state = {}
            with patch.object(module, 'EXPORT_LIMIT_BYTES', 32), \
                    patch.object(module, 'stop_and_wait') as stop:
                module.write_export(io.BytesIO(bytes(range(256)) * 4), path, state, 'owned-process')
            self.assertEqual(state['reason'], 'export-limit')
            self.assertLessEqual(path.stat().st_size, 32)
            stop.assert_called_once_with('owned-process')


if __name__ == '__main__':
    unittest.main()
