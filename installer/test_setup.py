import json
import plistlib
import tempfile
import unittest
import zipfile
from pathlib import Path

import setup

class SetupValidationTests(unittest.TestCase):
    def test_device_identifier_formats(self):
        self.assertEqual(len(setup.validate_device_id("A" * 40)), 40)
        self.assertEqual(setup.validate_device_id("12345678-1234567890ABCDEF"), "12345678-1234567890ABCDEF")
        with self.assertRaises(ValueError):
            setup.validate_device_id("short")

    def test_bundle_id_must_be_reverse_dns(self):
        self.assertEqual(setup.validate_bundle("com.example.reacttube"), "com.example.reacttube")
        for value in ("com.reacttube.community", "invalid", "com..bad"):
            with self.assertRaises(ValueError):
                setup.validate_bundle(value)

    def test_neutral_top_shelf_ipa_validates(self):
        with tempfile.TemporaryDirectory() as td:
            ipa = Path(td) / "fixture.ipa"
            base = "Payload/reacttube.app"
            host = {"CFBundleIdentifier": "com.reacttube.community", "CFBundleSupportedPlatforms": ["AppleTVOS"]}
            ext = {"CFBundleIdentifier": "com.reacttube.community.topshelf"}
            with zipfile.ZipFile(ipa, "w") as archive:
                archive.writestr(base + "/Info.plist", plistlib.dumps(host))
                archive.writestr(base + "/PlugIns/ReactTubeTopShelf.appex/Info.plist", plistlib.dumps(ext))
            setup.validate_ipa(ipa)

    def test_wrong_extension_bundle_is_rejected(self):
        with tempfile.TemporaryDirectory() as td:
            ipa = Path(td) / "fixture.ipa"
            base = "Payload/reacttube.app"
            with zipfile.ZipFile(ipa, "w") as archive:
                archive.writestr(base + "/Info.plist", plistlib.dumps({"CFBundleIdentifier": "com.reacttube.community", "CFBundleSupportedPlatforms": ["AppleTVOS"]}))
                archive.writestr(base + "/PlugIns/ReactTubeTopShelf.appex/Info.plist", plistlib.dumps({"CFBundleIdentifier": "com.example.wrong"}))
            with self.assertRaises(ValueError):
                setup.validate_ipa(ipa)

if __name__ == "__main__":
    unittest.main()
