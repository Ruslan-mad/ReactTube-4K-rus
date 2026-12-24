import json
import plistlib
import subprocess
import sys
import tempfile
import unittest
import zipfile
from pathlib import Path
from unittest import mock

sys.path.insert(0, str(Path(__file__).resolve().parent))
import setup

class SetupTransactionTests(unittest.TestCase):
    def make_ipa(self, path):
        base = "Payload/reacttube.app"
        with zipfile.ZipFile(path, "w") as archive:
            archive.writestr(base + "/Info.plist", plistlib.dumps({"CFBundleIdentifier": "com.reacttube.community", "CFBundleSupportedPlatforms": ["AppleTVOS"]}))
            archive.writestr(base + "/PlugIns/ReactTubeTopShelf.appex/Info.plist", plistlib.dumps({"CFBundleIdentifier": "com.reacttube.community.topshelf"}))

    def run_setup(self, root, ipa, runner_status=0):
        support = root / "Application Support/Support"
        agent = root / "LaunchAgents/agent.plist"
        argv = ["setup.py", "setup", "--bundle-id", "com.example.reacttube", "--team-id", "ABCDE12345", "--device-udid", "12345678-1234567890ABCDEF", "--ipa", str(ipa)]
        def fake_process(command, **kwargs):
            result = 1 if any("reacttube_renewal.py" in str(item) for item in command) and runner_status else 0
            return subprocess.CompletedProcess(command, result, "", "")
        with (mock.patch.object(setup, "SUPPORT", support),
              mock.patch.object(setup, "AGENT", agent),
              mock.patch.object(setup, "run", return_value=subprocess.CompletedProcess([], 0, "", "")),
              mock.patch.object(setup.subprocess, "run", side_effect=fake_process),
              mock.patch.object(sys, "argv", argv)):

            return setup.main(), support, agent

    def test_setup_writes_secure_files_and_loads_agent(self):
        with tempfile.TemporaryDirectory() as td:
            root = Path(td); ipa = root / "in.ipa"; self.make_ipa(ipa)
            _, support, agent = self.run_setup(root, ipa)
            self.assertEqual(support.stat().st_mode & 0o777, 0o700)
            self.assertEqual((support / "config.json").stat().st_mode & 0o777, 0o600)
            config = json.loads((support / "config.json").read_text())
            self.assertEqual(config["bundle_id"], "com.example.reacttube")
            spec = plistlib.loads(agent.read_bytes())
            self.assertEqual(spec["StartInterval"], 3600)
            self.assertEqual(spec["ProgramArguments"][-1], "run")

    def test_failed_clean_setup_does_not_leave_launch_agent(self):
        with tempfile.TemporaryDirectory() as td:
            root = Path(td); ipa = root / "in.ipa"; self.make_ipa(ipa)
            with self.assertRaises(RuntimeError):
                self.run_setup(root, ipa, runner_status=1)
            self.assertFalse((root / "LaunchAgents/agent.plist").exists())

    def test_failed_repeat_restores_previous_config_and_agent(self):
        with tempfile.TemporaryDirectory() as td:
            root = Path(td); ipa = root / "in.ipa"; self.make_ipa(ipa)
            support = root / "Application Support/Support"; support.mkdir(parents=True)
            agent = root / "LaunchAgents/agent.plist"; agent.parent.mkdir()
            support_config = support / "config.json"; support_config.write_text('{"active":true,"bundle_id":"com.old.reacttube","team_id":"OLDTEAM123","device_udid":"12345678-1234567890ABCDEF"}')
            old_agent = plistlib.dumps({"Label": "previous", "ProgramArguments": ["previous-agent"]}); agent.write_bytes(old_agent)
            with self.assertRaises(RuntimeError):
                self.run_setup(root, ipa, runner_status=1)
            self.assertIn("com.old.reacttube", support_config.read_text())
            self.assertEqual(agent.read_bytes(), old_agent)

if __name__ == "__main__": unittest.main()
