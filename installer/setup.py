#!/usr/bin/env python3
"""Install or remove the per-user ReactTube profile renewal job."""
from __future__ import annotations

import argparse
import hashlib
import json
import os
import plistlib
import re
import shutil
import subprocess
import sys
import tempfile
import zipfile
import plistlib
from pathlib import Path

ROOT = Path(__file__).resolve().parent
SUPPORT = Path.home() / "Library/Application Support/ReactTubeCommunityRenewal"
AGENT = Path.home() / "Library/LaunchAgents/org.reacttube.community.renewal.plist"
LABEL = "org.reacttube.community.renewal"


def run(args: list[str], timeout: int = 20) -> subprocess.CompletedProcess[str]:
    return subprocess.run(args, check=True, capture_output=True, text=True, timeout=timeout)


def validate_device_id(value: str) -> str:
    if value == "auto":
        try:
            raw = run(["xcrun", "xcdevice", "list"]).stdout
            devices = json.loads(raw)
        except (OSError, ValueError, RuntimeError, subprocess.SubprocessError) as error:
            raise ValueError("Could not auto-detect a paired Apple TV; pass --device-udid") from error
        candidates = [item.get("identifier", "") for item in devices
                      if "appletvos" in item.get("platform", "").lower()
                      and item.get("available") is True
                      and re.fullmatch(r"(?:[0-9A-Fa-f]{40}|[0-9A-Fa-f]{8}-[0-9A-Fa-f]{16})", item.get("identifier", ""))]
        if len(candidates) != 1:
            raise ValueError("Auto-detection needs exactly one available paired Apple TV; pass --device-udid")
        value = candidates[0]
    if not re.fullmatch(r"(?:[0-9A-Fa-f]{40}|[0-9A-Fa-f]{8}-[0-9A-Fa-f]{16})", value):
        raise ValueError("Apple TV identifier must be 40 hexadecimal characters or 8 hex, dash, 16 hex")
    return value.upper()

def validate_bundle(value: str) -> str:
    if value == "com.reacttube.community" or len(value) > 160 or not re.fullmatch(r"[A-Za-z][A-Za-z0-9-]*(?:\.[A-Za-z][A-Za-z0-9-]*){1,}", value):
        raise ValueError("Bundle ID must be a reverse-DNS identifier, for example com.example.reacttube")
    return value


def validate_ipa(path: Path) -> None:
    try:
        with zipfile.ZipFile(path) as archive:
            if archive.testzip() is not None:
                raise ValueError("IPA ZIP CRC check failed")
            info = plistlib.loads(archive.read("Payload/reacttube.app/Info.plist"))
            if info.get("CFBundleIdentifier") != "com.reacttube.community":
                raise ValueError("IPA host bundle ID does not match the neutral source ID")
            if "AppleTVOS" not in info.get("CFBundleSupportedPlatforms", []):
                raise ValueError("IPA is not a tvOS build")
            top = plistlib.loads(archive.read("Payload/reacttube.app/PlugIns/ReactTubeTopShelf.appex/Info.plist"))
            if top.get("CFBundleIdentifier") != "com.reacttube.community.topshelf":
                raise ValueError("Top Shelf bundle ID does not match the source contract")
    except (KeyError, zipfile.BadZipFile, plistlib.InvalidFileException) as error:
        raise ValueError("IPA is missing a valid host app or Top Shelf extension") from error


def main() -> int:
    parser = argparse.ArgumentParser(description="Set up ReactTube profile renewal for this Mac user")
    sub = parser.add_subparsers(dest="action", required=True)
    setup = sub.add_parser("setup")
    setup.add_argument("--bundle-id", required=True)
    setup.add_argument("--team-id", required=True)
    setup.add_argument("--device-udid", default="auto", help="auto or paired Apple TV identifier")
    setup.add_argument("--ipa", type=Path, required=True, help="locally built tvOS IPA; it will be copied into Application Support")
    setup.add_argument("--dry-run", action="store_true")
    remove = sub.add_parser("remove")
    remove.add_argument("--purge", action="store_true", help="also remove config, state, logs and staged IPA")
    args = parser.parse_args()

    if args.action == "remove":
        subprocess.run(["launchctl", "bootout", f"gui/{os.getuid()}", str(AGENT)], capture_output=True)
        AGENT.unlink(missing_ok=True)
        if args.purge:
            shutil.rmtree(SUPPORT, ignore_errors=True)
        print("Renewal LaunchAgent removed. Use --purge to delete its local data too.")
        return 0

    bundle = validate_bundle(args.bundle_id)
    if bundle == "com.reacttube.community":
        raise ValueError("Choose a unique personalized Bundle ID, not the source template ID")
    team = args.team_id
    if not team or not re.fullmatch(r"[A-Z0-9]{10}", team):
        raise ValueError("Pass --team-id from Xcode > Settings > Accounts > Team")
    device_id = validate_device_id(args.device_udid)
    if not args.ipa.is_file() or args.ipa.suffix.lower() != ".ipa":
        raise ValueError("--ipa must point to a local .ipa file")
    validate_ipa(args.ipa)
    if not (ROOT / "reacttube_renewal.py").is_file() or not (ROOT / "signing-probe/SigningProbe.xcodeproj").is_dir():
        raise ValueError("Installer files are incomplete")
    for binary in ("xcodebuild", "xcrun", "codesign", "security"):
        if shutil.which(binary) is None:
            raise ValueError(f"Required Apple tool is missing: {binary}")
    run(["xcodebuild", "-version"])
    run(["xcrun", "devicectl", "list", "devices"])

    digest = hashlib.sha256(args.ipa.read_bytes()).hexdigest()
    if args.dry_run:
        print("Environment checks passed; no files or device were changed.")
        print(f"IPA SHA-256: {digest}")
        print(f"Bundle ID: {bundle}; Top Shelf: {bundle}.topshelf")
        return 0

    SUPPORT.mkdir(parents=True, exist_ok=True, mode=0o700)
    os.chmod(SUPPORT, 0o700)
    with tempfile.TemporaryDirectory(prefix="reacttube-setup-rollback-") as backup_name:
        backup = Path(backup_name)
        tracked = [SUPPORT / name for name in ("config.json", "state.json", "reacttube_renewal.py", "inbox/ReactTube-Community.ipa", "inbox/approved.sha256")]
        previous: dict[Path, tuple[bytes, int] | None] = {}
        for path in tracked:
            previous[path] = (path.read_bytes(), path.stat().st_mode & 0o777) if path.is_file() else None
        probe_dir = SUPPORT / "signing-probe"
        had_probe = probe_dir.is_dir()
        if had_probe:
            shutil.copytree(probe_dir, backup / "signing-probe")
        previous_agent = (AGENT.read_bytes(), AGENT.stat().st_mode & 0o777) if AGENT.is_file() else None
        previous_config = previous.get(SUPPORT / "config.json")
        previous_working = previous_agent is not None and previous_config is not None
        subprocess.run(["launchctl", "bootout", f"gui/{os.getuid()}", str(AGENT)], capture_output=True)
        try:
            (SUPPORT / "inbox").mkdir(mode=0o700, exist_ok=True)
            (SUPPORT / "logs").mkdir(mode=0o700, exist_ok=True)
            shutil.copy2(ROOT / "reacttube_renewal.py", SUPPORT / "reacttube_renewal.py")
            shutil.copytree(ROOT / "signing-probe/SigningProbe.xcodeproj", SUPPORT / "signing-probe/SigningProbe.xcodeproj", dirs_exist_ok=True)
            shutil.copytree(ROOT / "signing-probe/SigningProbe", SUPPORT / "signing-probe/SigningProbe", dirs_exist_ok=True)
            ipa_dest = SUPPORT / "inbox/ReactTube-Community.ipa"
            shutil.copy2(args.ipa, ipa_dest)
            os.chmod(ipa_dest, 0o600)
            config = {"active": True, "bundle_id": bundle, "team_id": team, "device_udid": device_id}
            config_path = SUPPORT / "config.json"
            config_path.write_text(json.dumps(config, indent=2) + "\n")
            os.chmod(config_path, 0o600)
            (SUPPORT / "inbox/approved.sha256").write_text(digest + "\n")
            os.chmod(SUPPORT / "inbox/approved.sha256", 0o600)

            first = subprocess.run([sys.executable, str(SUPPORT / "reacttube_renewal.py"), "install-first"], check=False)
            if first.returncode != 0:
                raise RuntimeError(f"Initial install failed with exit {first.returncode}")
            AGENT.parent.mkdir(parents=True, exist_ok=True)
            spec = {
                "Label": LABEL,
                "ProgramArguments": [sys.executable, str(SUPPORT / "reacttube_renewal.py"), "run"],
                "RunAtLoad": True,
                "StartInterval": 3600,
                "ProcessType": "Background",
                "StandardOutPath": str(SUPPORT / "logs/launchagent.stdout.log"),
                "StandardErrorPath": str(SUPPORT / "logs/launchagent.stderr.log"),
            }
            AGENT.write_bytes(plistlib.dumps(spec))
            os.chmod(AGENT, 0o600)
            subprocess.run(["launchctl", "bootstrap", f"gui/{os.getuid()}", str(AGENT)], check=True)
        except (OSError, RuntimeError, subprocess.SubprocessError) as error:
            if previous_working:
                for path, saved in previous.items():
                    if saved is None:
                        path.unlink(missing_ok=True)
                    else:
                        path.parent.mkdir(parents=True, exist_ok=True, mode=0o700)
                        path.write_bytes(saved[0])
                        os.chmod(path, saved[1])
                shutil.rmtree(probe_dir, ignore_errors=True)
                if had_probe:
                    shutil.copytree(backup / "signing-probe", probe_dir)
                AGENT.write_bytes(previous_agent[0])
                os.chmod(AGENT, previous_agent[1])
                subprocess.run(["launchctl", "bootstrap", f"gui/{os.getuid()}", str(AGENT)], capture_output=True)
                print("Setup failed; the previous configuration and LaunchAgent were restored.", file=sys.stderr)
            else:
                AGENT.unlink(missing_ok=True)
                print("Setup failed; no LaunchAgent was installed. Fix the issue and repeat setup.", file=sys.stderr)
            raise
    print("Setup complete. The hourly LaunchAgent checks and retries without waking Apple TV.")
    return 0


if __name__ == "__main__":
    try:
        raise SystemExit(main())
    except (OSError, ValueError, RuntimeError, subprocess.SubprocessError) as error:
        print(f"Setup failed: {error}", file=sys.stderr)
        raise SystemExit(2)
