import assert from "node:assert/strict";
import {readFileSync} from "node:fs";
import test from "node:test";

test("TV Shorts try one signed source before anonymous reserve clients", () => {
  const source = readFileSync("src/utils/PlaybackSource.ts", "utf8");
  const preferred = source.indexOf("options?.preferSignedIn");
  const anonymous = source.indexOf(
    "let resolved = await resolvePlaybackInfo(youtube, target",
    preferred,
  );

  assert.ok(preferred >= 0);
  assert.ok(anonymous > preferred);
  assert.match(source.slice(preferred, anonymous), /resolveSignedInSource\(/);
  assert.match(source.slice(preferred, anonymous), /catch \{/);
  assert.match(source.slice(preferred, anonymous), /signedInAttempted = true/);
  assert.match(
    source.slice(anonymous),
    /!signedInAttempted\s*&&\s*shouldTrySignedInPlayback/,
  );
});

test("TV Shorts report preparation time without content or account identifiers", () => {
  const hook = readFileSync("src/hooks/useVideoDetails.ts", "utf8");
  const status = readFileSync("src/utils/Vp9HlsStatus.ts", "utf8");
  assert.match(
    hook,
    /prepMs: Math\.max\(0, Date\.now\(\) - sourceResolutionStartedAt\)/,
  );
  assert.match(status, /prepMs\?: number/);
  assert.doesNotMatch(hook, /writeVp9HlsStatus\([\s\S]{0,400}videoId:/);
});
