import json
import os
import stat
import subprocess
import sys
import tempfile
import unittest
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
CLI = ROOT / 'bin/herdr-smart-notify'


class RuntimeCLI(unittest.TestCase):
    def setUp(self):
        self.temp = tempfile.TemporaryDirectory()
        self.addCleanup(self.temp.cleanup)
        self.home = Path(self.temp.name)
        self.path = self.home / '.config/herdr-smart-notify/config.json'
        self.path.parent.mkdir(parents=True)
        self.config = {'runtime': 'mod', 'device_key': 'fake-key', 'away_seconds': 90, 'custom': {'unicode': '测试'}}
        self.path.write_text(json.dumps(self.config), encoding='utf-8')

    def cli(self, *args):
        return subprocess.run([sys.executable, str(CLI), *args], env={**os.environ, 'HOME': str(self.home)},
                              capture_output=True, text=True)

    def test_query(self):
        result = self.cli('runtime')
        self.assertEqual((result.returncode, result.stdout.strip()), (0, 'mod'))

    def test_switch_preserves_config_and_permissions(self):
        result = self.cli('runtime', 'gateway')
        self.assertEqual((result.returncode, result.stdout.strip()), (0, 'gateway'))
        self.assertEqual(json.loads(self.path.read_text()), {**self.config, 'runtime': 'gateway'})
        self.assertEqual(stat.S_IMODE(self.path.stat().st_mode), 0o600)
        self.assertNotIn('fake-key', result.stdout + result.stderr)
        self.assertEqual(self.cli('runtime', 'mod').returncode, 0)
        self.assertEqual(json.loads(self.path.read_text()), self.config)

    def test_invalid_runtime_preserves_config(self):
        result = self.cli('runtime', 'both')
        self.assertNotEqual(result.returncode, 0)
        self.assertEqual(json.loads(self.path.read_text()), self.config)

    def test_malformed_json_preserved(self):
        self.path.write_text('{invalid')
        self.assertNotEqual(self.cli('runtime', 'mod').returncode, 0)
        self.assertEqual(self.path.read_text(), '{invalid')

    def test_missing_config(self):
        self.path.unlink()
        self.assertNotEqual(self.cli('runtime', 'gateway').returncode, 0)
        self.assertFalse(self.path.exists())

    def test_idempotent(self):
        before = self.path.stat().st_mtime_ns
        self.assertEqual(self.cli('runtime', 'mod').returncode, 0)
        self.assertEqual(self.path.stat().st_mtime_ns, before)

    def test_install_bin(self):
        script = ROOT / 'scripts/install-bin.sh'
        env = {**os.environ, 'HOME': str(self.home), 'HERDR_SMART_NOTIFY_BIN_DIR': str(self.home / 'bin')}
        for _ in range(2):
            subprocess.run(['bash', str(script)], env=env, capture_output=True, check=True)
        installed = self.home / 'bin/herdr-smart-notify'
        self.assertTrue(os.access(installed, os.X_OK))
        self.assertEqual(subprocess.check_output([str(installed), 'runtime'], env=env, text=True).strip(), 'mod')


if __name__ == '__main__':
    unittest.main()
