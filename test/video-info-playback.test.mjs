import assert from "node:assert/strict";
import test from "node:test";

import {
  isVideoInfoPanelOverRoute,
  shouldPauseForNavigation,
  shouldPauseShortPlayer,
} from "../src/utils/navigation/videoInfoPlayback.ts";

const video = {key: "video-1", name: "VideoScreen"};
const panel = {key: "info-1", name: "VideoPlayerInfo"};

test("recognizes the information panel directly above the current video", () => {
  assert.equal(
    isVideoInfoPanelOverRoute({index: 1, routes: [video, panel]}, "video-1"),
    true,
  );
});

test("rejects an information panel over another video route", () => {
  assert.equal(
    isVideoInfoPanelOverRoute(
      {index: 1, routes: [{key: "video-2", name: "VideoScreen"}, panel]},
      "video-1",
    ),
    false,
  );
});

test("rejects other screens and non-adjacent panels", () => {
  assert.equal(
    isVideoInfoPanelOverRoute({
      index: 1,
      routes: [video, {key: "home-1", name: "HomeScreen"}],
    }),
    false,
  );
  assert.equal(
    isVideoInfoPanelOverRoute({
      index: 2,
      routes: [video, {key: "home-1", name: "HomeScreen"}, panel],
    }),
    false,
  );
});

test("keeps navigation pause off only while the panel overlays the video", () => {
  assert.equal(shouldPauseForNavigation(true, false), false);
  assert.equal(shouldPauseForNavigation(false, true), false);
  assert.equal(shouldPauseForNavigation(false, false), true);
});

test("shorts still pause when inactive or manually paused under the panel", () => {
  assert.equal(
    shouldPauseShortPlayer({
      isActive: true,
      manuallyPaused: false,
      isFocused: false,
      isVideoInfoPanelOpen: true,
    }),
    false,
  );
  assert.equal(
    shouldPauseShortPlayer({
      isActive: true,
      manuallyPaused: true,
      isFocused: false,
      isVideoInfoPanelOpen: true,
    }),
    true,
  );
  assert.equal(
    shouldPauseShortPlayer({
      isActive: false,
      manuallyPaused: false,
      isFocused: false,
      isVideoInfoPanelOpen: true,
    }),
    true,
  );
});
