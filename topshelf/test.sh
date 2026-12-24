#!/bin/bash
set -euo pipefail

ROOT="$(cd -- "$(dirname -- "$0")" && pwd)"
TEMP_DIR="$(mktemp -d "${TMPDIR:-/tmp}/reacttube-topshelf-test.XXXXXX")"
trap 'python3 -c "import shutil,sys; shutil.rmtree(sys.argv[1], ignore_errors=True)" "$TEMP_DIR"' EXIT

swiftc \
  "$ROOT/TopShelfSnapshot.swift" \
  "$ROOT/tests/TopShelfSnapshotTests.swift" \
  -o "$TEMP_DIR/topshelf-snapshot-tests"
"$TEMP_DIR/topshelf-snapshot-tests"

SDK_PATH="$(xcrun --sdk appletvos --show-sdk-path)"
xcrun swiftc \
  -typecheck \
  -target arm64-apple-tvos16.0 \
  -sdk "$SDK_PATH" \
  -framework Foundation \
  -framework Security \
  -framework TVServices \
  "$ROOT/TopShelfSnapshot.swift" \
  "$ROOT/ReactTubeTopShelfStore.swift" \
  "$ROOT/ContentProvider.swift"

/usr/bin/plutil -lint "$ROOT/Info.plist" "$ROOT/ReactTubeTopShelf.entitlements"
echo "Top Shelf tvOS source typecheck passed"
