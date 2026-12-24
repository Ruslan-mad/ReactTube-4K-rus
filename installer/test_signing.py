import plistlib
import tempfile
import unittest
from pathlib import Path
from unittest import mock

import reacttube_renewal as r

class SignedInfoTests(unittest.TestCase):
    def test_identity_matches_generated_profiles_without_printing_subjects(self):
        import hashlib
        cert = b"sample-public-certificate"
        fingerprint = hashlib.sha1(cert).hexdigest().upper()
        with mock.patch.object(r, "development_identity_hashes", return_value=["0" * 40, fingerprint]), \
             mock.patch.object(r, "profile_certificate_hashes", side_effect=[{fingerprint}, {fingerprint}]):
            selected = r.find_identity_hash({"host": Path("host.mobileprovision"), "top": Path("top.mobileprovision")})
        self.assertEqual(selected, fingerprint)

    def test_personalized_bundle_and_shared_group_written_to_both_targets(self):
        with tempfile.TemporaryDirectory() as td:
            root = Path(td)
            ipa = root / "input.ipa"
            ipa.write_bytes(b"fixture")
            app_profile, ext_profile = root / "app.mobileprovision", root / "ext.mobileprovision"
            app_profile.write_bytes(b"app")
            ext_profile.write_bytes(b"extension")
            profiles = {"com.example.reacttube": app_profile, "com.example.reacttube.topshelf": ext_profile}
            original = {"CFBundleIdentifier": "com.reacttube.community"}
            extension = {"CFBundleIdentifier": "com.reacttube.community.topshelf"}
            def fake_run(args, **kwargs):
                if args[:2] == ["ditto", "-x"]:
                    app = Path(args[-1]) / "Payload/reacttube.app"
                    (app / "PlugIns/ReactTubeTopShelf.appex").mkdir(parents=True)
                    (app / "Info.plist").write_bytes(plistlib.dumps(original))
                    (app / "PlugIns/ReactTubeTopShelf.appex/Info.plist").write_bytes(plistlib.dumps(extension))
                elif args[0] == "ditto":
                    import shutil
                    shutil.copytree(args[-2], args[-1])
                return None
            values = [
                mock.patch.object(r, "APP_BUNDLE_ID", "com.example.reacttube"),
                mock.patch.object(r, "EXT_BUNDLE_ID", "com.example.reacttube.topshelf"),
                mock.patch.object(r, "TEAM_ID", "TEAMABC123"),
                mock.patch.object(r, "APP_OWN_GROUP", "TEAMABC123.com.example.reacttube"),
                mock.patch.object(r, "EXT_OWN_GROUP", "TEAMABC123.com.example.reacttube.topshelf"),
                mock.patch.object(r, "SHARED_GROUP", "TEAMABC123.com.example.reacttube.topshelf.shared"),
                mock.patch.object(r, "run_command", side_effect=fake_run),
                mock.patch.object(r, "profile_entitlements", return_value={"keychain-access-groups": []}),
                mock.patch.object(r, "verify_signature", return_value=None),
            ]
            with values[0], values[1], values[2], values[3], values[4], values[5], values[6], values[7], values[8]:
                app = r.sign_app(ipa, r.IpaInfo("a" * 64, "com.reacttube.community", "1", "1", True), profiles, "identity", root / "work")
            host = plistlib.loads((app / "Info.plist").read_bytes())
            top = plistlib.loads((app / "PlugIns/ReactTubeTopShelf.appex/Info.plist").read_bytes())
            for info, bundle in ((host, "com.example.reacttube"), (top, "com.example.reacttube.topshelf")):
                self.assertEqual(info["CFBundleIdentifier"], bundle)
                self.assertEqual(info["ReactTubeTopShelfKeychainService"], "com.example.reacttube.topshelf")
                self.assertEqual(info["ReactTubeTopShelfAccessGroup"], "TEAMABC123.com.example.reacttube.topshelf.shared")

if __name__ == "__main__": unittest.main()
