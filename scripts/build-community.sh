#!/bin/bash
set -euo pipefail

ROOT="$(cd -- "$(dirname -- "$0")/.." && pwd)"
OUTPUT="${1:-$ROOT/dist/ReactTube-4K-rus-unsigned.ipa}"
case "$OUTPUT" in /*) ;; *) OUTPUT="$ROOT/$OUTPUT" ;; esac
if [[ -e "$OUTPUT" ]]; then echo "Output exists; choose a new path: $OUTPUT" >&2; exit 1; fi
TEMP_ROOT="$(mktemp -d /private/tmp/reacttube-community-build.XXXXXX)"
trap 'rm -rf "$TEMP_ROOT"' EXIT
SOURCE="$TEMP_ROOT/source"
DERIVED="$TEMP_ROOT/DerivedData"
ARCHIVE="$TEMP_ROOT/ReactTube.xcarchive"
APP_BUNDLE_ID="$(node -e 'process.stdout.write(require(process.argv[1]).expo.ios.bundleIdentifier)' "$ROOT/app.json")"

for tool in rsync npm npx xcrun xcodebuild ditto plutil python3 pod; do
  command -v "$tool" >/dev/null || { echo "Missing required tool: $tool" >&2; exit 1; }
done
case "$APP_BUNDLE_ID" in
  *[!A-Za-z0-9.-]*|.*|*.) echo "Invalid iOS bundle identifier: $APP_BUNDLE_ID" >&2; exit 1 ;;
esac
mkdir -p "$SOURCE" "$(dirname -- "$OUTPUT")"
rsync -a "$ROOT/" "$SOURCE/" \
  --exclude '/.git/' --exclude '/node_modules/' --exclude '/ios/' \
  --exclude '/dist/' --exclude '/installer/' --exclude '/.expo/' \
  --exclude '/.DS_Store' --exclude '/coverage/'

cd "$SOURCE"
npm ci --legacy-peer-deps
node scripts/configure-build.js ios true false
npx expo prebuild --clean --platform ios --no-install
cd ios
pod install
BUILD_LOG="$(mktemp /private/tmp/reacttube-community-xcodebuild.XXXXXX)"
if ! xcodebuild archive \
  -workspace reacttube.xcworkspace \
  -scheme reacttube \
  -configuration Release \
  -destination 'generic/platform=tvOS' \
  -archivePath "$ARCHIVE" \
  -derivedDataPath "$DERIVED" \
  CODE_SIGNING_ALLOWED=NO CODE_SIGNING_REQUIRED=NO CODE_SIGN_IDENTITY="" >"$BUILD_LOG" 2>&1; then
  tail -100 "$BUILD_LOG" >&2
  echo "Full Xcode build log: $BUILD_LOG" >&2
  exit 1
fi

APP="$ARCHIVE/Products/Applications/reacttube.app"
test -d "$APP" || { echo "Archive has no ReactTube tvOS app: $APP" >&2; exit 1; }
APP_BUNDLE_ID="$APP_BUNDLE_ID" "$SOURCE/topshelf/build-extension.sh" "$TEMP_ROOT/ReactTubeTopShelf.appex"
mkdir -p "$APP/PlugIns"
ditto "$TEMP_ROOT/ReactTubeTopShelf.appex" "$APP/PlugIns/ReactTubeTopShelf.appex"
python3 - "$APP" "$APP_BUNDLE_ID" <<'PY'
import pathlib, plistlib, sys
app = pathlib.Path(sys.argv[1])
expected = sys.argv[2]
with (app / 'Info.plist').open('rb') as f: info = plistlib.load(f)
with (app / 'PlugIns/ReactTubeTopShelf.appex/Info.plist').open('rb') as f: ext = plistlib.load(f)
assert info['CFBundleIdentifier'] == expected, info['CFBundleIdentifier']
assert info.get('CFBundleDisplayName') == 'ReactTube'
assert info.get('CFBundleSpokenName') == 'React Tube'
assert ext['CFBundleIdentifier'] == expected + '.topshelf', ext['CFBundleIdentifier']
assert ext['ReactTubeTopShelfKeychainService'] == expected + '.topshelf'
assert ext['NSExtension']['NSExtensionPointIdentifier'] == 'com.apple.tv-top-shelf'
schemes = [s for item in info.get('CFBundleURLTypes', []) for s in item.get('CFBundleURLSchemes', [])]
assert 'reacttube' in schemes, schemes
assert (app / 'main.jsbundle').is_file()
PY

PACKAGE="$TEMP_ROOT/package"
mkdir -p "$PACKAGE/Payload"
ditto "$APP" "$PACKAGE/Payload/reacttube.app"
(cd "$PACKAGE" && ditto -c -k --sequesterRsrc --keepParent Payload "$OUTPUT")
python3 - "$OUTPUT" "$APP_BUNDLE_ID" <<'PY'
import plistlib, sys, zipfile
path, expected = sys.argv[1:]
with zipfile.ZipFile(path) as archive:
 app='Payload/reacttube.app'
 info=plistlib.loads(archive.read(f'{app}/Info.plist'))
 ext=plistlib.loads(archive.read(f'{app}/PlugIns/ReactTubeTopShelf.appex/Info.plist'))
 assert info['CFBundleIdentifier'] == expected
 assert info.get('CFBundleDisplayName') == 'ReactTube'
 assert info.get('CFBundleSpokenName') == 'React Tube'
 assert ext['CFBundleIdentifier'] == expected + '.topshelf'
 assert f'{app}/PlugIns/ReactTubeTopShelf.appex/ReactTubeTopShelf' in archive.namelist()
 assert f'{app}/main.jsbundle' in archive.namelist()
 schemes=[s for item in info.get('CFBundleURLTypes', []) for s in item.get('CFBundleURLSchemes', [])]
 assert 'reacttube' in schemes, schemes
print('Verified unsigned tvOS IPA and Top Shelf extension.')
PY
shasum -a 256 "$OUTPUT"
printf 'Unsigned IPA: %s\n' "$OUTPUT"
