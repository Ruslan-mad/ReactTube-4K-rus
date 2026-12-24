import assert from "node:assert/strict";
import {readFileSync} from "node:fs";
import test from "node:test";

const settings = readFileSync("src/screens/SettingsScreen.tsx", "utf8");
const topShelf = readFileSync("src/utils/topShelf.ts", "utf8");

test("Apple TV Top Shelf setting shows a tappable localized on/off value", () => {
  assert.match(
    settings,
    /topShelfEnabled = appSettings\.topShelfEnabled !== false/,
  );
  assert.match(
    settings,
    /<SettingsItem[\s\S]*?label=\{t\("settings\.topShelf\.enabled"\)\}/,
  );
  assert.match(settings, /t\("settings\.value\.true"\)/);
  assert.match(settings, /t\("settings\.value\.false"\)/);
  assert.match(settings, /updateTopShelfEnabled\(!topShelfEnabled\)/);
  assert.doesNotMatch(settings, /<Switch/);
});

test("disabling recommendations clears native payload; enabling rewrites or refreshes", () => {
  assert.match(topShelf, /Settings\.set\(\{\[TOP_SHELF_DEFAULTS_KEY\]: ""\}\)/);
  assert.match(topShelf, /if \(!enabled\) \{\s*clearTopShelfCache\(\)/);
  assert.match(topShelf, /writeSnapshot\(latestCards\)/);
  assert.match(topShelf, /requestTopShelfRefresh\(\)/);
});
