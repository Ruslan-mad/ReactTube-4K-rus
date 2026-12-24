import datetime as dt
import json
import tempfile
import unittest
from pathlib import Path
from unittest import mock

import reacttube_renewal as r

class IsolatedStateFlowTests(unittest.TestCase):
    def test_first_install_not_due_offline_then_retry(self):
        with tempfile.TemporaryDirectory() as td:
            root = Path(td)
            cfg = {"active": True, "bundle_id": "com.example.reacttube", "team_id": "TEAMABC123", "device_udid": "12345678-1234567890ABCDEF"}
            (root / "config.json").write_text(json.dumps(cfg))
            (root / "inbox").mkdir()
            (root / "inbox/approved.sha256").write_text("a" * 64)
            future = (dt.datetime.now(dt.timezone.utc) + dt.timedelta(days=7)).isoformat()
            state = {}
            def build(mode, config, state_obj, ipa_info, logger, manual=False):
                state_obj.update({"installed_profile_expiries": {r.APP_BUNDLE_ID: future, r.EXT_BUNDLE_ID: future}, "installed_profile_expiry_utc": future, "installed_ipa_sha256": "a" * 64, "failures": 0, "next_retry_at_utc": None, "last_action": mode})
                r.safe_json_write(r.STATE_PATH, state_obj)
                return ("installed-no-launch", {r.APP_BUNDLE_ID: future, r.EXT_BUNDLE_ID: future})
            patches = [
                mock.patch.object(r, "SUPPORT", root),
                mock.patch.object(r, "LOG_DIR", root / "logs"),
                mock.patch.object(r, "LOG_PATH", root / "logs/renewal.log"),
                mock.patch.object(r, "CONFIG_PATH", root / "config.json"),
                mock.patch.object(r, "STATE_PATH", root / "state.json"),
                mock.patch.object(r, "APPROVED_SHA_PATH", root / "inbox/approved.sha256"),
                mock.patch.object(r, "APP_BUNDLE_ID", cfg["bundle_id"]),
                mock.patch.object(r, "EXT_BUNDLE_ID", cfg["bundle_id"] + ".topshelf"),
                mock.patch.object(r, "TEAM_ID", cfg["team_id"]),
                mock.patch.object(r, "DEVICE_UDID", cfg["device_udid"]),
                mock.patch.object(r, "build_and_install", side_effect=build),
                mock.patch.object(r, "read_approved_sha", return_value="a" * 64),
                mock.patch.object(r, "inspect_ipa", return_value=r.IpaInfo("a" * 64, "com.reacttube.community", "1", "1", True)),
                mock.patch.object(r, "ensure_device"),
                mock.patch.object(r, "reacttube_pid_present", return_value=False),
                mock.patch.object(r, "active_reacttube_playback_sync", return_value=False),
            ]
            with patches[0], patches[1], patches[2], patches[3], patches[4], patches[5], patches[6], patches[7], patches[8], patches[9], patches[10], patches[11], patches[12], patches[13], patches[14], patches[15]:
                self.assertEqual(r.do_action("install-first", manual=True), 0)
                self.assertEqual(r.do_action("renewal"), 0)
                state.update({"installed_profile_expiries": {r.APP_BUNDLE_ID: (dt.datetime.now(dt.timezone.utc) + dt.timedelta(hours=24)).isoformat()}, "installed_ipa_sha256": "a" * 64, "failures": 0})
                r.safe_json_write(r.STATE_PATH, state)
                with mock.patch.object(r, "ensure_device", side_effect=r.Deferred("offline")):
                    self.assertEqual(r.do_action("renewal"), 10)
                saved = json.loads((root / "state.json").read_text())
                self.assertEqual(saved["failures"], 1)
                self.assertIsNotNone(saved["next_retry_at_utc"])
                with mock.patch.object(r, "inspect_ipa", side_effect=AssertionError("retry delay must skip IPA inspection")):
                    self.assertEqual(r.do_action("renewal"), 10)

if __name__ == "__main__":
    unittest.main()
