#!/bin/bash
set -euo pipefail

ROOT="$(cd -- "$(dirname -- "$0")" && pwd)"
OUTPUT="${1:-$ROOT/build/ReactTubeTopShelf.appex}"
if [[ -e "$OUTPUT" ]]; then
  echo "Output already exists; choose an empty path: $OUTPUT" >&2
  exit 1
fi
SDK_PATH="$(xcrun --sdk appletvos --show-sdk-path)"
MINIMUM_OS="${TVOS_DEPLOYMENT_TARGET:-16.4}"
EXECUTABLE="ReactTubeTopShelf"

mkdir -p "$OUTPUT"
if ! xcrun swiftc \
  -parse-as-library \
  -emit-executable \
  -application-extension \
  -target "arm64-apple-tvos$MINIMUM_OS" \
  -sdk "$SDK_PATH" \
  -module-name ReactTubeTopShelf \
  -framework Foundation \
  -framework Security \
  -framework TVServices \
  "$ROOT/TopShelfSnapshot.swift" \
  "$ROOT/ReactTubeTopShelfStore.swift" \
  "$ROOT/ContentProvider.swift" \
  -Xlinker -e -Xlinker _NSExtensionMain \
  -o "$OUTPUT/$EXECUTABLE"; then
  python3 -c 'import shutil,sys; shutil.rmtree(sys.argv[1], ignore_errors=True)' "$OUTPUT"
  exit 1
fi
cp "$ROOT/Info.plist" "$OUTPUT/Info.plist"
BUNDLE_ID="${APP_BUNDLE_ID:-com.reacttube.community}"
/usr/libexec/PlistBuddy -c "Set :CFBundleIdentifier $BUNDLE_ID.topshelf" "$OUTPUT/Info.plist"
/usr/libexec/PlistBuddy -c "Set :ReactTubeTopShelfKeychainService $BUNDLE_ID.topshelf" "$OUTPUT/Info.plist"
/usr/libexec/PlistBuddy -c "Set :ReactTubeTopShelfAccessGroup \$(AppIdentifierPrefix)$BUNDLE_ID.topshelf.shared" "$OUTPUT/Info.plist"
/usr/bin/plutil -lint "$OUTPUT/Info.plist"
printf 'Built unsigned tvOS extension bundle: %s\n' "$OUTPUT"
