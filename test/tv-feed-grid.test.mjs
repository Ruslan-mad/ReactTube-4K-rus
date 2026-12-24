import assert from "node:assert/strict";
import test from "node:test";

import {
  getFeedGridLayout,
  getFeedMetrics,
} from "../src/ui/patterns/feedLayout.ts";

test("TV subscription and history grids can use three full-width cards", () => {
  const result = getFeedGridLayout(
    "tv",
    900,
    getFeedMetrics("tv"),
    48,
    false,
    3,
  );

  assert.equal(result.metrics.columns, 3);
  assert.equal(result.metrics.skeletonCount, 6);
  assert.equal(result.cardWidth, 268);
});

test("column overrides do not change the default TV grid or Shorts layout", () => {
  const metrics = getFeedMetrics("tv");
  const grid = getFeedGridLayout("tv", 900, metrics, 48, false);
  const shorts = getFeedGridLayout("tv", 900, metrics, 48, true, 3);

  assert.equal(grid.metrics.columns, 4);
  assert.equal(shorts.metrics.columns, 3);
  assert.equal(shorts.cardWidth, metrics.reelCardWidth);
});
