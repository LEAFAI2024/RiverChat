import contextlib
import importlib.util
import io
import json
from pathlib import Path
import sys
import tempfile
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
    def run_case(self, failure=None, create_failure=None):
        calls = []
        builders = set()
        def fake_output(*args):
            if 'rev-parse' in args:
                return SHA.encode()
            if 'show' in args and args[-1].endswith(':Dockerfile'):
                return f'FROM {module.NODE}\nCOPY --from={module.UV} /a /b\n'.encode()
            if 'show' in args:
                return b'camera'
            return IMAGE.encode()

        def fake_docker(*args):
            calls.append(args)
            if args[:2] == ('buildx', 'create'):
                builders.add(args[3])
                if create_failure:
                    raise create_failure
                return args[3]
            if args[:2] == ('buildx', 'ls'):
                return '\n'.join(builders)
            if args[:2] == ('buildx', 'rm'):
                builders.remove(args[2])
                return args[2]
            if args[:2] == ('image', 'inspect'):
                return IMAGE
            return ''

        with tempfile.TemporaryDirectory() as directory:
            argv = ['build', '--repo', '.', '--commit', SHA, '--tag', TAG,
                    '--node-digest', DIGEST, '--uv-digest', DIGEST,
                    '--node-image-id', IMAGE, '--uv-image-id', IMAGE,
                    '--buildkit-image', 'moby/buildkit@' + DIGEST,
                    '--receipt-dir', directory, '--build']
            with patch.object(sys, 'argv', argv), patch.object(module, 'output', side_effect=fake_output), \
                    patch.object(module, 'docker_output', side_effect=fake_docker), \
                    patch.object(module, 'build_candidate', side_effect=failure), \
                    contextlib.redirect_stdout(io.StringIO()):
                if failure or create_failure:
                    with self.assertRaises(type(failure or create_failure)):
                        module.main()
                else:
                    module.main()
            receipts = list(Path(directory).glob('*.json'))
            self.assertEqual(len(receipts), 1)
            receipt = json.loads(receipts[0].read_text())
            self.assertEqual(receipt['cacheCleanup'], 'removed')
            self.assertTrue(any(c[:2] == ('buildx', 'rm') for c in calls))
            if create_failure:
                self.assertEqual(receipt['status'], 'failed')
                self.assertEqual(receipt['candidateCleanup'], 'not-started')
            elif failure:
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


if __name__ == '__main__':
    unittest.main()
