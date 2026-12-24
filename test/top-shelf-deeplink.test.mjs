import assert from "node:assert/strict";
import test from "node:test";

import {videoIdFromReactTubeUrl} from "../src/navigation/reactTubeDeepLink.ts";

test("accepts a valid Top Shelf video URL", () => {
  assert.equal(
    videoIdFromReactTubeUrl("reacttube://watch?v=dQw4w9WgXcQ"),
    "dQw4w9WgXcQ",
  );
});

test("rejects malformed or unrelated URLs", () => {
  for (const url of [
    "https://youtube.com/watch?v=dQw4w9WgXcQ",
    "reacttube://other?v=dQw4w9WgXcQ",
    "reacttube://watch?v=short",
    "reacttube://watch?v=dQw4w9WgXcQ&v=aaaaaaaaaaa",
    "reacttube://watch/extra?v=dQw4w9WgXcQ",
    "not a URL",
  ]) {
    assert.equal(videoIdFromReactTubeUrl(url), undefined, url);
  }
});
