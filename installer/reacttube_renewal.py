#!/usr/bin/env python3
"""Fail-closed tvOS development-profile renewal for the one approved ReactTube IPA."""

from __future__ import annotations

import argparse
import datetime as dt
import fcntl
import hashlib
import json
import logging
from logging.handlers import RotatingFileHandler
import os
import plistlib
import re
import shutil
import subprocess
import sys
import tempfile
import time
import zipfile
from dataclasses import dataclass
from pathlib import Path
from typing import Any, Callable, Iterable


SUPPORT = Path.home() / "Library" / "Application Support" / "ReactTubeCommunityRenewal"
CONFIG_PATH = SUPPORT / "config.json"
try:
    _cfg = json.loads(CONFIG_PATH.read_text(encoding="utf-8"))
except (OSError, ValueError):
    _cfg = {}
STATE_PATH = SUPPORT / "state.json"
INBOX = SUPPORT / "inbox"
IPA_PATH = INBOX / "ReactTube-Community.ipa"
APPROVED_SHA_PATH = INBOX / "approved.sha256"
LOG_DIR = SUPPORT / "logs"
LOG_PATH = LOG_DIR / "renewal.log"
PROFILE_BACKUPS = SUPPORT / "profile-backups"
PROBE_PROJECT = SUPPORT / "signing-probe" / "SigningProbe.xcodeproj"
PROBE_SCHEME = "SigningProbe"
DEVICE_UDID = str(_cfg.get("device_udid", ""))
TEAM_ID = str(_cfg.get("team_id", ""))
APP_BUNDLE_ID = str(_cfg.get("bundle_id", "com.reacttube.community"))
EXT_BUNDLE_ID = APP_BUNDLE_ID + ".topshelf"
APP_OWN_GROUP = TEAM_ID + "." + APP_BUNDLE_ID
SHARED_GROUP = TEAM_ID + "." + APP_BUNDLE_ID + ".topshelf.shared"
EXT_OWN_GROUP = TEAM_ID + "." + EXT_BUNDLE_ID
QUIET_START = 23
QUIET_END = 9
RENEW_WINDOW = dt.timedelta(hours=48)
MAX_BACKOFF_HOURS = 8
COMMAND_TIMEOUT = 150
EXTENSION_RELATIVE_PATH = "PlugIns/ReactTubeTopShelf.appex"


class SafetyError(RuntimeError):
    pass


class Deferred(RuntimeError):
    pass


class PlaybackDeferred(Deferred):
    pass


class ProvisioningError(RuntimeError):
    pass


class InstallError(RuntimeError):
    pass


@dataclass(frozen=True)
class Profile:
    path: Path
    bundle_id: str
    expiry: dt.datetime
    uuid: str
    team_id: str
    platform: tuple[str, ...]
    devices: tuple[str, ...]


@dataclass(frozen=True)
class IpaInfo:
    sha256: str
    source_bundle_id: str
    version: str
    build: str
    has_topshelf: bool


def now_utc() -> dt.datetime:
    return dt.datetime.now(dt.timezone.utc)


def as_utc(value: dt.datetime | str) -> dt.datetime:
    if isinstance(value, str):
        value = dt.datetime.fromisoformat(value.replace("Z", "+00:00"))
    if value.tzinfo is None:
        value = value.replace(tzinfo=dt.timezone.utc)
    return value.astimezone(dt.timezone.utc)


def due_state(expiry: dt.datetime | str, now: dt.datetime, window: dt.timedelta = RENEW_WINDOW) -> str:
    expires = as_utc(expiry)
    current = as_utc(now)
    if expires <= current:
        return "expired"
    if expires - current <= window:
        return "renew"
    return "not-due"


def retry_delay(failures: int) -> dt.timedelta:
    hours = min(2 ** max(0, failures - 1), MAX_BACKOFF_HOURS)
    return dt.timedelta(hours=hours)


def retry_is_due(next_retry_at: str | None, now: dt.datetime, manual: bool = False) -> bool:
    return manual or not next_retry_at or as_utc(next_retry_at) <= as_utc(now)


def profile_progress(old_expiry: dt.datetime | str, new_expiry: dt.datetime | str, allow_equal: bool = False) -> bool:
    old = as_utc(old_expiry)
    new = as_utc(new_expiry)
    return new >= old if allow_equal else new > old


def group_is_allowed(group: str, allowed: Iterable[str]) -> bool:
    for candidate in allowed:
        if candidate == group:
            return True
        if candidate.endswith(".*") and group.startswith(candidate[:-1]):
            return True
    return False


def safe_json_write(path: Path, value: dict[str, Any]) -> None:
    path.parent.mkdir(parents=True, exist_ok=True, mode=0o700)
    os.chmod(path.parent, 0o700)
    fd, temp_name = tempfile.mkstemp(prefix=path.name + ".", suffix=".tmp", dir=path.parent)
    try:
        os.fchmod(fd, 0o600)
        with os.fdopen(fd, "w", encoding="utf-8") as handle:
            json.dump(value, handle, ensure_ascii=False, indent=2, sort_keys=True)
            handle.write("\n")
        os.replace(temp_name, path)
        os.chmod(path, 0o600)
    except Exception:
        try:
            os.close(fd)
        except OSError:
            pass
        try:
            os.unlink(temp_name)
        except OSError:
            pass
        raise


def configure_logger() -> logging.Logger:
    LOG_DIR.mkdir(parents=True, exist_ok=True, mode=0o700)
    os.chmod(LOG_DIR, 0o700)
    logger = logging.getLogger("reacttube-renewal")
    logger.setLevel(logging.INFO)
    for old_handler in logger.handlers:
        old_handler.close()
    logger.handlers.clear()
    handler = RotatingFileHandler(LOG_PATH, maxBytes=256 * 1024, backupCount=3, encoding="utf-8")
    os.chmod(LOG_PATH, 0o600)
    handler.setFormatter(logging.Formatter("%(asctime)s %(levelname)s %(message)s"))
    logger.addHandler(handler)
    return logger


def load_config() -> dict[str, Any]:
    if not CONFIG_PATH.exists():
        return {"active": False, "bundle_id": APP_BUNDLE_ID, "team_id": TEAM_ID, "device_udid": DEVICE_UDID}
    data = json.loads(CONFIG_PATH.read_text(encoding="utf-8"))
    if data.get("bundle_id") != APP_BUNDLE_ID or data.get("team_id") != TEAM_ID or data.get("device_udid") != DEVICE_UDID:
        raise SafetyError("config target does not match the stored bundle, team, or device identity")
    return data


def load_state() -> dict[str, Any]:
    if not STATE_PATH.exists():
        return {"failures": 0, "installed_profile_expiries": {}, "installed_ipa_sha256": None}
    return json.loads(STATE_PATH.read_text(encoding="utf-8"))


def log_event(logger: logging.Logger, event: str, **fields: Any) -> None:
    safe = {k: v for k, v in fields.items() if k not in {"pin", "credentials", "password", "token", "title", "artist"}}
    detail = " ".join(f"{key}={value}" for key, value in sorted(safe.items()))
    logger.info("%s%s", event, (" " + detail) if detail else "")


def read_approved_sha(path: Path = APPROVED_SHA_PATH) -> str:
    if not path.is_file():
        raise SafetyError("approved SHA-256 file is missing")
    match = re.fullmatch(r"\s*([0-9a-fA-F]{64})(?:\s+[^\r\n]+)?\s*", path.read_text(encoding="ascii"))
    if not match:
        raise SafetyError("approved SHA-256 file is malformed")
    return match.group(1).lower()


def hash_file(path: Path) -> str:
    digest = hashlib.sha256()
    with path.open("rb") as handle:
        for chunk in iter(lambda: handle.read(1024 * 1024), b""):
            digest.update(chunk)
    return digest.hexdigest()


def inspect_ipa(path: Path, expected_sha: str) -> IpaInfo:
    if not path.is_file():
        raise Deferred("approved ReactTube-RU IPA is not staged")
    actual = hash_file(path)
    if actual != expected_sha:
        raise SafetyError("IPA SHA-256 does not match the approved manifest")
    try:
        with zipfile.ZipFile(path) as archive:
            bad = archive.testzip()
            if bad:
                raise SafetyError("IPA archive has a CRC failure")
            entries = archive.namelist()
            if any(name.startswith("/") or ".." in Path(name).parts for name in entries):
                raise SafetyError("IPA archive contains an unsafe path")
            info_path = "Payload/reacttube.app/Info.plist"
            if info_path not in entries:
                raise SafetyError("IPA does not contain Payload/reactube.app")
            info = plistlib.loads(archive.read(info_path))
            if info.get("CFBundleIdentifier") != "com.reacttube.community":
                raise SafetyError("source IPA bundle ID is not the approved ReactTube build")
            if "AppleTVOS" not in info.get("CFBundleSupportedPlatforms", []):
                raise SafetyError("source IPA is not a tvOS app")
            plugin_plists = [name for name in entries if name.startswith("Payload/reacttube.app/PlugIns/") and name.endswith(".appex/Info.plist")]
            if len(plugin_plists) > 1:
                raise SafetyError("source IPA has unsupported extra app extensions")
            has_topshelf = False
            if plugin_plists:
                expected_path = f"Payload/reacttube.app/{EXTENSION_RELATIVE_PATH}/Info.plist"
                if plugin_plists[0] != expected_path:
                    raise SafetyError("source IPA contains an unexpected extension path")
                ext_info = plistlib.loads(archive.read(plugin_plists[0]))
                if ext_info.get("CFBundleIdentifier") not in {"com.reacttube.community.topshelf", EXT_BUNDLE_ID}:
                    raise SafetyError("source Top Shelf extension bundle ID is unexpected")
                has_topshelf = True
            return IpaInfo(
                sha256=actual,
                source_bundle_id=info["CFBundleIdentifier"],
                version=str(info.get("CFBundleShortVersionString", "")),
                build=str(info.get("CFBundleVersion", "")),
                has_topshelf=has_topshelf,
            )
    except zipfile.BadZipFile as exc:
        raise SafetyError("approved IPA is not a valid ZIP archive") from exc


def profile_from_file(path: Path) -> Profile | None:
    try:
        result = subprocess.run(
            ["security", "cms", "-D", "-i", str(path)],
            check=True,
            capture_output=True,
            timeout=10,
        )
        data = plistlib.loads(result.stdout)
    except (OSError, subprocess.SubprocessError, plistlib.InvalidFileException, ValueError):
        return None
    entitlements = data.get("Entitlements", {})
    app_id = entitlements.get("application-identifier", "")
    if not isinstance(app_id, str) or "." not in app_id:
        return None
    team, bundle = app_id.split(".", 1)
    expiry = data.get("ExpirationDate")
    if not isinstance(expiry, dt.datetime):
        return None
    return Profile(
        path=path,
        bundle_id=bundle,
        expiry=as_utc(expiry),
        uuid=str(data.get("UUID", path.stem)),
        team_id=team,
        platform=tuple(data.get("Platform", [])),
        devices=tuple(data.get("ProvisionedDevices", [])),
    )


def profile_cache_dirs() -> tuple[Path, ...]:
    home = Path.home()
    return (
        home / "Library/Developer/Xcode/UserData/Provisioning Profiles",
        home / "Library/MobileDevice/Provisioning Profiles",
    )


def find_profiles(bundle_id: str) -> list[Profile]:
    found: list[Profile] = []
    for directory in profile_cache_dirs():
        if not directory.is_dir():
            continue
        for path in directory.glob("*.mobileprovision"):
            profile = profile_from_file(path)
            if (
                profile
                and profile.bundle_id == bundle_id
                and profile.team_id == TEAM_ID
                and "tvOS" in profile.platform
                and DEVICE_UDID in profile.devices
            ):
                found.append(profile)
    return found


def profile_expiry_from_app(app: Path, bundle_id: str) -> dt.datetime:
    path = app / "embedded.mobileprovision"
    profile = profile_from_file(path)
    if not profile or profile.bundle_id != bundle_id or profile.team_id != TEAM_ID or "tvOS" not in profile.platform:
        raise ProvisioningError(f"Xcode output profile does not match {bundle_id}")
    if DEVICE_UDID not in profile.devices:
        raise ProvisioningError("Xcode output profile does not include the expected target")
    return profile.expiry


def profile_entitlements(profile_path: Path, expected_bundle: str, expected_groups: list[str]) -> dict[str, Any]:
    profile = profile_from_file(profile_path)
    if not profile or profile.bundle_id != expected_bundle or profile.team_id != TEAM_ID:
        raise ProvisioningError("profile target/team mismatch")
    if "tvOS" not in profile.platform or DEVICE_UDID not in profile.devices:
        raise ProvisioningError("profile platform/device mismatch")
    decoded = plistlib.loads(subprocess.run(
        ["security", "cms", "-D", "-i", str(profile_path)], check=True, capture_output=True, timeout=10
    ).stdout)
    allowed = decoded.get("Entitlements", {}).get("keychain-access-groups", [])
    if not all(group_is_allowed(group, allowed) for group in expected_groups):
        raise ProvisioningError("profile does not allow the required keychain groups")
    return {
        "application-identifier": f"{TEAM_ID}.{expected_bundle}",
        "com.apple.developer.team-identifier": TEAM_ID,
        "get-task-allow": True,
        "keychain-access-groups": expected_groups,
    }


def run_command(args: list[str], timeout: int, check: bool = True, **kwargs: Any) -> subprocess.CompletedProcess:
    try:
        return subprocess.run(args, timeout=timeout, check=check, **kwargs)
    except subprocess.TimeoutExpired as exc:
        raise TimeoutError(f"command timed out after {timeout}s: {Path(args[0]).name}") from exc


def target_for_extension(has_topshelf: bool) -> list[tuple[str, str, list[str]]]:
    targets = [(APP_BUNDLE_ID, APP_BUNDLE_ID, [APP_OWN_GROUP, SHARED_GROUP])]
    if has_topshelf:
        targets.append((EXT_BUNDLE_ID, EXT_BUNDLE_ID, [EXT_OWN_GROUP, SHARED_GROUP]))
    return targets


def xcode_probe(
    bundle_id: str,
    derived: Path,
    identity_count: int,
    logger: logging.Logger,
    timeout: int = COMMAND_TIMEOUT,
) -> Path:
    if identity_count < 1:
        raise ProvisioningError("no valid Apple Development identity is available; create one in Xcode first")
    if not PROBE_PROJECT.is_dir():
        raise ProvisioningError("local signing probe is missing")
    cmd = [
        "xcodebuild", "-quiet", "-allowProvisioningUpdates", "-allowProvisioningDeviceRegistration", "-project", str(PROBE_PROJECT), "-scheme", PROBE_SCHEME,
        "-configuration", "Debug", "-destination", f"platform=tvOS,id={DEVICE_UDID}",
        "-derivedDataPath", str(derived),
        "CODE_SIGN_STYLE=Automatic", f"DEVELOPMENT_TEAM={TEAM_ID}",
        f"PRODUCT_BUNDLE_IDENTIFIER={bundle_id}", "build",
    ]
    try:
        run_command(cmd, timeout=timeout, capture_output=True)
    except subprocess.CalledProcessError as exc:
        # Do not log Xcode's full output: it can contain account identifiers.
        raise ProvisioningError(f"xcodebuild failed with exit {exc.returncode}") from exc
    except TimeoutError as exc:
        raise ProvisioningError(str(exc)) from exc
    return derived / "Build/Products/Debug-appletvos/SigningProbe.app"


def move_matching_profiles(bundle_id: str, backup_root: Path) -> list[tuple[Path, Path]]:
    moved: list[tuple[Path, Path]] = []
    backup_root.mkdir(parents=True, exist_ok=True, mode=0o700)
    for profile in find_profiles(bundle_id):
        target = backup_root / f"{len(moved):02d}-{profile.uuid}.mobileprovision"
        target.parent.mkdir(parents=True, exist_ok=True, mode=0o700)
        os.replace(profile.path, target)
        os.chmod(target, 0o600)
        moved.append((profile.path, target))
    return moved


def restore_profiles(moved: list[tuple[Path, Path]], returned_root: Path) -> None:
    for original, backup in moved:
        if not backup.exists():
            continue
        if original.exists():
            returned_root.mkdir(parents=True, exist_ok=True, mode=0o700)
            displaced = returned_root / f"{original.stem}-returned.mobileprovision"
            if displaced.exists():
                displaced = returned_root / f"{original.stem}-{time.time_ns()}.mobileprovision"
            os.replace(original, displaced)
            os.chmod(displaced, 0o600)
        original.parent.mkdir(parents=True, exist_ok=True, mode=0o700)
        os.replace(backup, original)
        os.chmod(original, 0o600)


def archive_old_profile(bundle_id: str, moved: list[tuple[Path, Path]]) -> None:
    if not moved:
        return
    PROFILE_BACKUPS.mkdir(parents=True, exist_ok=True, mode=0o700)
    os.chmod(PROFILE_BACKUPS, 0o700)
    safe_name = "topshelf" if bundle_id == EXT_BUNDLE_ID else "main"
    for _, backup in moved:
        if backup.exists():
            destination = PROFILE_BACKUPS / f"previous-{safe_name}-{backup.stem}.mobileprovision"
            os.replace(backup, destination)
            os.chmod(destination, 0o600)


def build_profile(
    bundle_id: str,
    old_expiry: dt.datetime,
    allow_equal: bool,
    work: Path,
    identity_count: int,
    logger: logging.Logger,
) -> tuple[Path, dt.datetime]:
    existing = [p for p in find_profiles(bundle_id) if p.expiry > old_expiry]
    moved: list[tuple[Path, Path]] = []
    if not existing:
        backup_dir = work / ("profile-backup-" + ("topshelf" if bundle_id == EXT_BUNDLE_ID else "main"))
        moved = move_matching_profiles(bundle_id, backup_dir)
        log_event(logger, "profile_cache_isolated", bundle_id=bundle_id, count=len(moved))
    try:
        probe = xcode_probe(bundle_id, work / ("derived-" + ("topshelf" if bundle_id == EXT_BUNDLE_ID else "main")), identity_count, logger)
        profile_path = probe / "embedded.mobileprovision"
        if not profile_path.is_file():
            raise ProvisioningError("Xcode did not embed a provisioning profile")
        new_expiry = profile_expiry_from_app(probe, bundle_id)
        if not profile_progress(old_expiry, new_expiry, allow_equal=allow_equal):
            raise ProvisioningError("Xcode did not return a newer profile; no install performed")
        if moved:
            archive_old_profile(bundle_id, moved)
        return profile_path, new_expiry
    except Exception:
        # On any error, put the original target profile back. Other App IDs are never touched.
        restore_profiles(moved, work / "returned-profiles")
        raise


def development_identity_hashes() -> list[str]:
    out = subprocess.run(["security", "find-identity", "-v", "-p", "codesigning"], check=True, capture_output=True, text=True, timeout=10).stdout
    result: list[str] = []
    for line in out.splitlines():
        if "Apple Development:" not in line:
            continue
        match = re.search(r"\b([0-9A-Fa-f]{40})\b", line)
        if match:
            result.append(match.group(1).upper())
    return sorted(set(result))

def identity_count() -> int:
    return len(development_identity_hashes())

def profile_certificate_hashes(profile_path: Path) -> set[str]:
    decoded = plistlib.loads(subprocess.run(
        ["security", "cms", "-D", "-i", str(profile_path)], check=True, capture_output=True, timeout=10
    ).stdout)
    certificates = decoded.get("DeveloperCertificates", [])
    return {hashlib.sha1(cert).hexdigest().upper() for cert in certificates if isinstance(cert, bytes)}


def sign_app(ipa: Path, ipa_info: IpaInfo, profiles: dict[str, Path], identity: str, work: Path) -> Path:
    extracted = work / "extracted"
    run_command(["ditto", "-x", "-k", str(ipa), str(extracted)], timeout=40)
    app = work / "reacttube.app"
    run_command(["ditto", str(extracted / "Payload/reacttube.app"), str(app)], timeout=40)
    info_path = app / "Info.plist"
    info = plistlib.loads(info_path.read_bytes())
    info["CFBundleIdentifier"] = APP_BUNDLE_ID
    info["ReactTubeTopShelfKeychainService"] = APP_BUNDLE_ID + ".topshelf"
    info["ReactTubeTopShelfAccessGroup"] = SHARED_GROUP
    with info_path.open("wb") as handle:
        plistlib.dump(info, handle, fmt=plistlib.FMT_BINARY, sort_keys=False)
    app_profile = profiles[APP_BUNDLE_ID]
    shutil.copy2(app_profile, app / "embedded.mobileprovision")
    app_ent = profile_entitlements(app_profile, APP_BUNDLE_ID, [APP_OWN_GROUP, SHARED_GROUP])
    app_ent_path = work / "app-entitlements.plist"
    with app_ent_path.open("wb") as handle:
        plistlib.dump(app_ent, handle, fmt=plistlib.FMT_XML, sort_keys=False)

    ext_path = app / EXTENSION_RELATIVE_PATH
    if ipa_info.has_topshelf:
        ext_info_path = ext_path / "Info.plist"
        ext_info = plistlib.loads(ext_info_path.read_bytes())
        ext_info["CFBundleIdentifier"] = EXT_BUNDLE_ID
        ext_info["ReactTubeTopShelfKeychainService"] = APP_BUNDLE_ID + ".topshelf"
        ext_info["ReactTubeTopShelfAccessGroup"] = SHARED_GROUP
        with ext_info_path.open("wb") as handle:
            plistlib.dump(ext_info, handle, fmt=plistlib.FMT_BINARY, sort_keys=False)
        ext_profile = profiles[EXT_BUNDLE_ID]
        shutil.copy2(ext_profile, ext_path / "embedded.mobileprovision")
        ext_ent = profile_entitlements(ext_profile, EXT_BUNDLE_ID, [EXT_OWN_GROUP, SHARED_GROUP])
        ext_ent_path = work / "extension-entitlements.plist"
        with ext_ent_path.open("wb") as handle:
            plistlib.dump(ext_ent, handle, fmt=plistlib.FMT_XML, sort_keys=False)
        extensions = [(ext_path, ext_ent_path)]
    else:
        extensions = []

    frameworks = [p for p in app.rglob("*.framework") if p.is_dir()]
    for framework in sorted(frameworks, key=lambda p: len(p.parts), reverse=True):
        info_file = framework / "Info.plist"
        if info_file.exists():
            framework_info = plistlib.loads(info_file.read_bytes())
            executable = framework_info.get("CFBundleExecutable")
            if executable and (framework / executable).exists():
                run_command(["codesign", "--force", "--sign", identity, "--timestamp=none", str(framework)], timeout=30)
    for ext_path, ext_ent_path in extensions:
        run_command(["codesign", "--force", "--sign", identity, "--timestamp=none", "--entitlements", str(ext_ent_path), str(ext_path)], timeout=30)
        run_command(["codesign", "--verify", "--deep", "--strict", str(ext_path)], timeout=20)
    run_command(["codesign", "--force", "--sign", identity, "--timestamp=none", "--entitlements", str(app_ent_path), str(app)], timeout=30)
    run_command(["codesign", "--verify", "--deep", "--strict", "--verbose=2", str(app)], timeout=30)
    verify_signature(app, APP_BUNDLE_ID, profiles[APP_BUNDLE_ID], [APP_OWN_GROUP, SHARED_GROUP])
    if ipa_info.has_topshelf:
        verify_signature(ext_path, EXT_BUNDLE_ID, profiles[EXT_BUNDLE_ID], [EXT_OWN_GROUP, SHARED_GROUP])
    return app


def verify_signature(app: Path, bundle_id: str, profile_path: Path, groups: list[str]) -> dt.datetime:
    info = plistlib.loads((app / "Info.plist").read_bytes())
    if info.get("CFBundleIdentifier") != bundle_id or "AppleTVOS" not in info.get("CFBundleSupportedPlatforms", []):
        raise ProvisioningError(f"signed app target mismatch: {bundle_id}")
    signature = subprocess.run(["codesign", "-dv", "--verbose=4", str(app)], capture_output=True, text=True, timeout=10)
    signature_text = signature.stdout + signature.stderr
    if f"Identifier={bundle_id}" not in signature_text or f"TeamIdentifier={TEAM_ID}" not in signature_text:
        raise ProvisioningError(f"signature identity/team mismatch: {bundle_id}")
    profile = profile_from_file(profile_path)
    if not profile or profile.bundle_id != bundle_id or profile.team_id != TEAM_ID or DEVICE_UDID not in profile.devices or "tvOS" not in profile.platform:
        raise ProvisioningError(f"embedded profile mismatch: {bundle_id}")
    decoded = plistlib.loads(subprocess.run(["security", "cms", "-D", "-i", str(profile_path)], check=True, capture_output=True, timeout=10).stdout)
    allowed = decoded.get("Entitlements", {}).get("keychain-access-groups", [])
    if not all(group_is_allowed(group, allowed) for group in groups):
        raise ProvisioningError(f"profile keychain groups mismatch: {bundle_id}")
    return profile.expiry


def devicectl_available() -> bool:
    try:
        proc = subprocess.run(["xcrun", "xcdevice", "list"], check=True, capture_output=True, text=True, timeout=10)
        entries = json.loads(proc.stdout)
        return any(item.get("identifier") == DEVICE_UDID and item.get("available") is True for item in entries)
    except (OSError, subprocess.SubprocessError, json.JSONDecodeError):
        return False


def in_quiet_hours(now_local: dt.datetime | None = None) -> bool:
    local = now_local or dt.datetime.now().astimezone()
    hour = local.hour
    return hour >= QUIET_START or hour < QUIET_END



def ensure_device(logger: logging.Logger, allow_wake: bool = False) -> None:
    # Never wake the Apple TV. A sleeping device is retried by launchd later.
    if not devicectl_available():
        raise Deferred("Apple TV is unavailable or asleep; retry later")


def installed_app_row() -> str | None:
    try:
        proc = subprocess.run(
            ["xcrun", "devicectl", "device", "info", "apps", "--device", DEVICE_UDID, "--timeout", "10"],
            capture_output=True, text=True, timeout=15,
        )
    except (OSError, subprocess.SubprocessError):
        return None
    if proc.returncode != 0:
        return None
    for line in proc.stdout.splitlines():
        if APP_BUNDLE_ID in line:
            return line.strip()
    return None


def install_no_launch(app: Path, logger: logging.Logger) -> str:
    try:
        run_command(["xcrun", "devicectl", "device", "install", "app", "--device", DEVICE_UDID, "--timeout", "45", str(app)], timeout=60)
    except (subprocess.CalledProcessError, TimeoutError) as exc:
        raise InstallError(type(exc).__name__) from exc
    row = installed_app_row()
    if not row:
        raise InstallError("installed app did not appear in device app list")
    log_event(logger, "install-verified", bundle_id=APP_BUNDLE_ID, action="install-only-no-launch")
    return row


def stage_source(source: Path, expected_sha: str) -> IpaInfo:
    if not source.is_file():
        raise SafetyError("source IPA does not exist")
    expected_sha = expected_sha.lower()
    if not re.fullmatch(r"[0-9a-f]{64}", expected_sha):
        raise SafetyError("expected SHA-256 is required")
    info = inspect_ipa(source, expected_sha)
    INBOX.mkdir(parents=True, exist_ok=True, mode=0o700)
    os.chmod(INBOX, 0o700)
    with tempfile.NamedTemporaryFile(prefix="ReactTube-RU.", suffix=".ipa.tmp", dir=INBOX, delete=False) as handle:
        temp = Path(handle.name)
    try:
        shutil.copyfile(source, temp)
        os.chmod(temp, 0o600)
        if hash_file(temp) != expected_sha:
            raise SafetyError("staged IPA SHA-256 changed during copy")
        os.replace(temp, IPA_PATH)
        sha_tmp = APPROVED_SHA_PATH.with_suffix(".tmp")
        sha_tmp.write_text(f"{expected_sha}  ReactTube-RU.ipa\n", encoding="ascii")
        os.chmod(sha_tmp, 0o600)
        os.replace(sha_tmp, APPROVED_SHA_PATH)
        os.chmod(APPROVED_SHA_PATH, 0o600)
    finally:
        if temp.exists():
            temp.unlink()
    return info


def current_expiries(state: dict[str, Any], targets: list[tuple[str, str, list[str]]]) -> dict[str, dt.datetime]:
    values = state.get("installed_profile_expiries", {})
    result: dict[str, dt.datetime] = {}
    for bundle_id, _, _ in targets:
        raw = values.get(bundle_id)
        # The first version with Top Shelf has no previously installed
        # extension profile. Its initial comparison baseline is the host app's
        # profile date; future renewals require a strict increase for both.
        if not raw and bundle_id == EXT_BUNDLE_ID:
            raw = values.get(APP_BUNDLE_ID)
        if not raw and state.get("last_action") == "install-first":
            raw = state.get("installed_profile_expiry_utc")
        if not raw and not state.get("installed_profile_expiry_utc"):
            raw = now_utc().isoformat()
        if not raw:
            raise ProvisioningError(f"no installed profile expiry recorded for {bundle_id}")
        result[bundle_id] = as_utc(raw)
    return result


def build_and_install(
    mode: str,
    config: dict[str, Any],
    state: dict[str, Any],
    ipa_info: IpaInfo,
    logger: logging.Logger,
    manual: bool = False,
) -> tuple[str, dict[str, str]]:
    targets = target_for_extension(ipa_info.has_topshelf)
    old_expiries = current_expiries(state, targets)
    identities = identity_count()
    if identities < 1:
        raise ProvisioningError("no valid Apple Development identity is available; create one in Xcode first")
    SUPPORT.mkdir(parents=True, exist_ok=True, mode=0o700)
    with tempfile.TemporaryDirectory(prefix="renew-", dir=str(SUPPORT)) as temp_name:
        work = Path(temp_name)
        profiles: dict[str, Path] = {}
        new_expiries: dict[str, dt.datetime] = {}
        allow_equal = mode == "install-first"
        for bundle_id, _, _ in targets:
            path, expiry = build_profile(bundle_id, old_expiries[bundle_id], allow_equal, work, identities, logger)
            if not profile_progress(old_expiries[bundle_id], expiry, allow_equal=allow_equal):
                raise ProvisioningError("profile date did not advance; no install allowed")
            profiles[bundle_id] = path
            new_expiries[bundle_id] = expiry
        # Force file access to fail closed before signing if the staged input changed.
        if hash_file(IPA_PATH) != ipa_info.sha256:
            raise SafetyError("staged IPA changed after validation")
        try:
            app = sign_app(IPA_PATH, ipa_info, profiles, find_identity_hash(profiles), work)
        except (subprocess.CalledProcessError, TimeoutError) as exc:
            raise ProvisioningError(f"codesign or signature verification failed: {type(exc).__name__}") from exc
        row = install_no_launch(app, logger)
        expiries = {bundle: value.isoformat() for bundle, value in new_expiries.items()}
        state.update({
            "installed_profile_expiries": expiries,
            "installed_profile_expiry_utc": min(new_expiries.values()).isoformat(),
            "installed_ipa_sha256": ipa_info.sha256,
            "installed_version": ipa_info.version,
            "installed_build": ipa_info.build,
            "last_success_utc": now_utc().isoformat(),
            "last_action": mode,
            "failures": 0,
            "next_retry_at_utc": None,
        })
        safe_json_write(STATE_PATH, state)
        return row, {bundle: value.isoformat() for bundle, value in new_expiries.items()}


def find_identity_hash(profiles: dict[str, Path]) -> str:
    available = set(development_identity_hashes())
    profile_sets = [profile_certificate_hashes(path) for path in profiles.values()]
    common = set.intersection(*profile_sets) if profile_sets else set()
    matches = sorted(available & common)
    if not matches:
        raise ProvisioningError("no Apple Development certificate matches every generated provisioning profile")
    return matches[0]


async def active_reacttube_playback(logger: logging.Logger) -> bool | None:
    # The portable edition avoids pairing storage and pairing credentials.
    return None


def active_reacttube_playback_sync(logger: logging.Logger) -> bool | None:
    import asyncio
    return asyncio.run(active_reacttube_playback(logger))


def playback_defer_allowed(expiry: dt.datetime, now: dt.datetime, max_defer: dt.timedelta = dt.timedelta(hours=12)) -> bool:
    return as_utc(expiry) - as_utc(now) > max_defer


def should_defer_for_playback(playback: bool | None, pid_present: bool | None, expiry: dt.datetime, now: dt.datetime, mode: str) -> bool:
    if mode == "install-first" or not playback_defer_allowed(expiry, now):
        return False
    return playback is True or (playback is None and pid_present is True)


def reacttube_pid_present() -> bool | None:
    """Check only this app's executable path; a PID alone is never indefinite."""
    try:
        proc = subprocess.run(
            ["xcrun", "devicectl", "device", "info", "processes", "--device", DEVICE_UDID,
             "--json-output", "-", "--timeout", "5"],
            capture_output=True, text=True, timeout=8,
        )
        if proc.returncode != 0:
            return None
        data = json.loads(proc.stdout)
        processes = data.get("result", {}).get("runningProcesses", [])
        return any(
            str(item.get("executable", "")).lower().endswith("/reacttube.app/reacttube")
            for item in processes if isinstance(item, dict)
        )
    except (OSError, subprocess.SubprocessError, json.JSONDecodeError):
        return None


def next_retry(state: dict[str, Any], now: dt.datetime) -> None:
    failures = int(state.get("failures", 0)) + 1
    state["failures"] = failures
    state["next_retry_at_utc"] = (as_utc(now) + retry_delay(failures)).isoformat()


def do_action(mode: str, manual: bool = False) -> int:
    logger = configure_logger()
    try:
        config = load_config()
        state = load_state()
        if not config.get("active", False):
            log_event(logger, "inactive", mode=mode)
            print("NOT ACTIVE: ReactTube renewal agent remains disabled.")
            return 10
        if config.get("bundle_id") != APP_BUNDLE_ID or config.get("device_udid") != DEVICE_UDID or config.get("team_id") != TEAM_ID:
            raise SafetyError("activation config target mismatch")
        approved_sha = read_approved_sha()
        state_hash = state.get("installed_ipa_sha256")
        now = now_utc()
        if mode != "install-first" and state_hash != approved_sha:
            log_event(logger, "build-requires-manual-install-first", approved_sha=approved_sha[:12], installed_sha=(state_hash or "missing")[:12])
            print("A new approved IPA is staged. Only install-first may change app content.")
            return 10
        raw_expiries = state.get("installed_profile_expiries", {})
        if not raw_expiries and mode != "install-first":
            raise ProvisioningError("installed profile expiry state is missing")
        expiries = {bundle: as_utc(value) for bundle, value in raw_expiries.items()}
        earliest = min(expiries.values()) if expiries else now
        if mode != "install-first" and due_state(earliest, now) == "not-due":
            log_event(logger, "not-due", expires_local=earliest.astimezone().isoformat(), sha_checked="manifest-vs-installed")
            print(f"NOT DUE: current profile expires {earliest.astimezone().strftime('%Y-%m-%d %H:%M:%S %Z (UTC%z)')}")
            return 0
        if not retry_is_due(state.get("next_retry_at_utc"), now, manual=manual):
            log_event(logger, "retry-backoff", next_retry_at=state.get("next_retry_at_utc"))
            return 10
        # Full file hash, ZIP CRC, bundle ID, platform, and extension list are
        # checked only when an install/signing attempt is actually due.
        ipa_info = inspect_ipa(IPA_PATH, approved_sha)
        if mode != "install-first" and state_hash != ipa_info.sha256:
            raise SafetyError("staged IPA bytes do not match installed content")
        ensure_device(logger, allow_wake=False)
        if mode != "install-first":
            playback = active_reacttube_playback_sync(logger)
            running = reacttube_pid_present()
            if should_defer_for_playback(playback, running, earliest, now, mode):
                reason = "ReactTube is actively playing" if playback is True else "ReactTube process is present and Companion playback is unavailable"
                raise PlaybackDeferred(reason + "; retrying in one hour")
        row, renewed = build_and_install(mode, config, state, ipa_info, logger, manual=manual)
        minimum = min(as_utc(value) for value in renewed.values())
        print(f"Verified installed app: {row}")
        print(f"Profile expiry (local): {minimum.astimezone().strftime('%Y-%m-%d %H:%M:%S %Z (UTC%z)')}")
        print("The app was installed without launching it.")
        return 0
    except PlaybackDeferred as exc:
        state = load_state()
        state["next_retry_at_utc"] = (now_utc() + dt.timedelta(hours=1)).isoformat()
        state["playback_deferrals"] = int(state.get("playback_deferrals", 0)) + 1
        safe_json_write(STATE_PATH, state)
        log_event(logger, "playback-deferred", reason=str(exc), next_retry_at=state["next_retry_at_utc"])
        print(f"DEFERRED: {exc}")
        return 10
    except Deferred as exc:
        state = load_state()
        next_retry(state, now_utc())
        safe_json_write(STATE_PATH, state)
        log_event(logger, "deferred", reason=str(exc), next_retry_at=state["next_retry_at_utc"])
        print(f"DEFERRED: {exc}")
        return 10
    except SafetyError as exc:
        log_event(logger, "safety-stop", reason=str(exc))
        print(f"SAFETY STOP: {exc}", file=sys.stderr)
        return 20
    except (ProvisioningError, TimeoutError) as exc:
        state = load_state()
        next_retry(state, now_utc())
        safe_json_write(STATE_PATH, state)
        log_event(logger, "provisioning-failure", reason=str(exc), next_retry_at=state["next_retry_at_utc"])
        print(f"PROVISIONING FAILURE: {exc}", file=sys.stderr)
        return 30
    except InstallError as exc:
        state = load_state()
        next_retry(state, now_utc())
        safe_json_write(STATE_PATH, state)
        log_event(logger, "install-failure", reason=str(exc), next_retry_at=state["next_retry_at_utc"])
        print(f"INSTALL FAILURE: {exc}", file=sys.stderr)
        return 40


def run_locked(mode: str, manual: bool = False) -> int:
    SUPPORT.mkdir(parents=True, exist_ok=True, mode=0o700)
    os.chmod(SUPPORT, 0o700)
    lock_path = SUPPORT / "runner.lock"
    with lock_path.open("a+") as lock:
        os.chmod(lock_path, 0o600)
        try:
            fcntl.flock(lock.fileno(), fcntl.LOCK_EX | fcntl.LOCK_NB)
        except BlockingIOError:
            logger = configure_logger()
            log_event(logger, "already-running")
            return 10
        return do_action(mode, manual=manual)


def self_test() -> int:
    checks = 0
    now = dt.datetime(2026, 12, 24, 12, tzinfo=dt.timezone.utc)
    assert due_state(now + dt.timedelta(days=3), now) == "not-due"; checks += 1
    assert due_state(now + dt.timedelta(hours=48), now) == "renew"; checks += 1
    assert due_state(now - dt.timedelta(seconds=1), now) == "expired"; checks += 1
    assert retry_delay(1) == dt.timedelta(hours=1); checks += 1
    assert retry_delay(2) == dt.timedelta(hours=2); checks += 1
    assert retry_delay(3) == dt.timedelta(hours=4); checks += 1
    assert retry_delay(4) == dt.timedelta(hours=8); checks += 1
    assert retry_delay(12) == dt.timedelta(hours=8); checks += 1
    assert retry_is_due((now + dt.timedelta(hours=1)).isoformat(), now) is False; checks += 1
    assert retry_is_due((now + dt.timedelta(hours=1)).isoformat(), now, manual=True) is True; checks += 1
    expiry = now + dt.timedelta(days=7)
    assert profile_progress(expiry, expiry, allow_equal=True); checks += 1
    assert not profile_progress(expiry, expiry, allow_equal=False); checks += 1
    assert profile_progress(expiry, expiry + dt.timedelta(seconds=1)); checks += 1
    assert not profile_progress(expiry, expiry - dt.timedelta(seconds=1), allow_equal=True); checks += 1
    assert group_is_allowed(APP_OWN_GROUP, [TEAM_ID + ".*"]); checks += 1
    assert group_is_allowed(SHARED_GROUP, [TEAM_ID + ".*"]); checks += 1
    assert not group_is_allowed("OTHERTEAM.com.example.app", [TEAM_ID + ".*"]); checks += 1
    assert in_quiet_hours(dt.datetime(2026, 12, 24, 23, 0)); checks += 1
    assert in_quiet_hours(dt.datetime(2026, 12, 25, 8, 59)); checks += 1
    assert not in_quiet_hours(dt.datetime(2026, 12, 24, 9, 0)); checks += 1
    assert not in_quiet_hours(dt.datetime(2026, 12, 24, 22, 59)); checks += 1
    assert target_for_extension(False)[0][0] == APP_BUNDLE_ID; checks += 1
    assert len(target_for_extension(False)) == 1; checks += 1
    assert len(target_for_extension(True)) == 2; checks += 1

    with tempfile.TemporaryDirectory(prefix="reacttube-selftest-") as temp_name:
        temp = Path(temp_name)
        state_path = temp / "state.json"
        safe_json_write(state_path, {"active": False, "ok": True})
        assert json.loads(state_path.read_text()) == {"active": False, "ok": True}; checks += 1
        assert state_path.stat().st_mode & 0o777 == 0o600; checks += 1
        log_dir = temp / "logs"
        log_dir.mkdir(mode=0o700)
        log = logging.getLogger("selftest-rotate")
        log.handlers.clear(); log.setLevel(logging.INFO)
        handler = RotatingFileHandler(log_dir / "test.log", maxBytes=1024, backupCount=2, encoding="utf-8")
        log.addHandler(handler)
        for _ in range(120): log.info("test-entry-xxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxx")
        handler.flush(); handler.close(); log.removeHandler(handler)
        assert (log_dir / "test.log").exists() and (log_dir / "test.log.1").exists(); checks += 1
        # A simulated hang is bounded and does not reach device/install commands.
        started = time.monotonic()
        try:
            run_command([sys.executable, "-c", "import time; time.sleep(1)"], timeout=0.05)
            raise AssertionError("timeout was not raised")
        except TimeoutError:
            checks += 1
        assert time.monotonic() - started < 1; checks += 1

    import importlib.util
    test_path = SUPPORT / "test_reacttube_renewal.py"
    if test_path.is_file():
        spec = importlib.util.spec_from_file_location("test_reacttube_renewal", test_path)
        if spec is None or spec.loader is None:
            raise RuntimeError("could not load offline tests")
        module = importlib.util.module_from_spec(spec)
        sys.modules[spec.name] = module
        spec.loader.exec_module(module)
        import unittest
        suite = unittest.defaultTestLoader.loadTestsFromModule(module)
        result = unittest.TextTestRunner(stream=sys.stdout, verbosity=1).run(suite)
        checks += result.testsRun
        if not result.wasSuccessful():
            print(f"SELF-TEST: FAIL ({checks} checks)")
            return 1
    print(f"SELF-TEST: PASS ({checks} checks; no device, signing, install, or launch calls)")
    return 0


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(description="ReactTube tvOS profile renewal for ReactTube Community")
    sub = parser.add_subparsers(dest="command", required=True)
    sub.add_parser("run", help="scheduled safe check")
    sub.add_parser("manual", help="manual check; bypass retry delay only")
    sub.add_parser("install-first", help="explicit initial/replacement install; never launches the app")
    stage = sub.add_parser("stage-source", help="copy one approved IPA into owner-only Application Support")
    stage.add_argument("--source", type=Path, required=True)
    stage.add_argument("--sha256", required=True)
    sub.add_parser("self-test", help="offline state-machine and safety tests")
    args = parser.parse_args(argv)
    if args.command == "self-test":
        return self_test()
    if args.command == "stage-source":
        info = stage_source(args.source, args.sha256)
        print(f"Staged ReactTube-RU {info.version} ({info.build}), SHA-256 {info.sha256}")
        print(f"Top Shelf extension: {'present' if info.has_topshelf else 'not present'}")
        return 0
    if args.command == "run":
        return run_locked("renewal", manual=False)
    if args.command == "manual":
        return run_locked("renewal", manual=True)
    if args.command == "install-first":
        return run_locked("install-first", manual=True)
    return 20


if __name__ == "__main__":
    raise SystemExit(main())
