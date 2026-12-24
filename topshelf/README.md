# ReactTube Top Shelf

This folder contains a tvOS Top Shelf app extension and the host-app Keychain bridge type.

## Shared snapshot contract

The host app watches the React Native `Settings.set` value named `ReactTubeTopShelf` in its own process. It passes the JSON string to `ReactTubeTopShelfStore.sync(jsonString:)`. The store validates and writes only this v1 payload to the shared Keychain group:

```json
{
  "v": 1,
  "enabled": true,
  "updatedAt": 1735000000000,
  "items": [
    {
      "id": "abcdefghijk",
      "title": "Video title",
      "channel": "Channel",
      "imageURL": "https://i.ytimg.com/vi/abcdefghijk/hqdefault.jpg"
    }
  ]
}
```

The payload contains 1–36 unique, regular YouTube video cards. It has no account identifier or credentials. A missing, disabled, malformed, or invalid value calls `ReactTubeTopShelfStore.clear()`. Both operations call `TVTopShelfContentProvider.topShelfContentDidChange()` after the Keychain operation.

The app and extension must both sign with `topshelf/ReactTubeTopShelf.entitlements`. The extension reads the same Keychain item and returns a rotating set of up to 12 items. It does not make network requests. Returning `nil` tells tvOS to use the containing app's static Top Shelf image.

## Build and tests

`./topshelf/test.sh` runs snapshot validation tests and typechecks the provider against the installed tvOS SDK. `./topshelf/build-extension.sh /path/to/empty/ReactTubeTopShelf.appex` builds an unsigned arm64 `.appex`; the containing app must sign and embed it at `PlugIns/ReactTubeTopShelf.appex`.
