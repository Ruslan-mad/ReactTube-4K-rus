import assert from "node:assert/strict";
import test from "node:test";

import {createSingleFlightGate} from "../src/hooks/tv/singleFlightGate.ts";
import {
  buildSubscriptionFeed,
  parseSubscriptionPublishedRange,
} from "../src/screens/tv/subscriptionsFeedModel.ts";

const labels = {
  live: "Live now",
  other: "Other videos",
  shorts: "Shorts",
  upcoming: "Upcoming",
};

function video(id, publishDate, extra = {}) {
  const originalNode = {id};
  return {
    type: "video",
    id,
    title: id,
    originalNode,
    publishDate,
    thumbnailImage: {url: "", width: 1, height: 1},
    ...extra,
  };
}

function reel(id) {
  return {...video(id), type: "reel"};
}

function section(items, title = "Uploads") {
  return {
    originalNode: {type: "ItemSection"},
    data: items.map(item => item.originalNode),
    parsedData: items,
    loadMore() {},
    id: title,
    title,
  };
}

function page(items, receivedAt, title = "Uploads") {
  return {sections: [section(items, title)], receivedAt};
}

function ids(items) {
  return items.filter(item => item.type !== undefined).map(item => item.id);
}

test("subscription continuation allows one request per feed generation", () => {
  const gate = createSingleFlightGate();
  const oldRequest = gate.start();
  assert.notEqual(oldRequest, undefined);
  assert.equal(gate.start(), undefined);

  gate.reset();
  const currentRequest = gate.start();
  assert.notEqual(currentRequest, undefined);
  gate.finish(oldRequest);
  assert.equal(gate.isCurrent(currentRequest), true);
  assert.equal(gate.start(), undefined);
  gate.finish(currentRequest);
  assert.notEqual(gate.start(), undefined);
});

test("sorts ordinary uploads newest first across pages and removes overlaps", () => {
  const receivedAt = Date.UTC(2026, 11, 24, 12);
  const result = buildSubscriptionFeed(
    [
      page(
        [video("old", "3 hours ago"), video("new", "1 hour ago")],
        receivedAt,
      ),
      page(
        [video("middle", "2 hours ago"), video("new", "1 hour ago")],
        receivedAt,
      ),
    ],
    labels,
  );
  assert.deepEqual(ids(result), ["new", "middle", "old"]);
});

test("uses one stable clock anchor for equal relative labels across pages", () => {
  const anchor = Date.UTC(2026, 11, 24, 12);
  const result = buildSubscriptionFeed(
    [
      page([video("first", "1 hour ago")], anchor),
      page([video("second", "1 hour ago")], anchor),
    ],
    labels,
  );
  assert.deepEqual(ids(result), ["first", "second"]);
});

test("parses Russian, English, German, streamed, premiere and timestamp dates", () => {
  const now = Date.UTC(2026, 11, 24, 12);
  for (const value of [
    "1 минуту назад",
    "2 часа назад",
    "3 дня назад",
    "Трансляция 4 дня назад",
    "Streamed 5 months ago",
    "vor 6 Tagen",
    "Premiere 2 days ago",
    "2026-12-20T09:00:00Z",
  ]) {
    assert.ok(parseSubscriptionPublishedRange(value, now), value);
  }
  assert.equal(
    parseSubscriptionPublishedRange("Премьера через 1 день", now),
    undefined,
  );
});

test("keeps unknown dates at the end in stable source order", () => {
  const now = Date.UTC(2026, 11, 24, 12);
  const result = buildSubscriptionFeed(
    [
      page(
        [
          video("unknown-a", "N/A"),
          video("known", "2 days ago"),
          video("unknown-b", ""),
        ],
        now,
      ),
    ],
    labels,
  );
  assert.deepEqual(ids(result), ["known", "unknown-a", "unknown-b"]);
});

test("separates live and upcoming while keeping mixed Shorts out of the timeline", () => {
  const now = Date.UTC(2026, 11, 24, 12);
  const result = buildSubscriptionFeed(
    [
      page(
        [
          video("old", "3 days ago"),
          reel("short"),
          video("new", "1 day ago"),
          video("live", "", {livestream: true}),
          video("premiere", "Премьера через 2 часа"),
        ],
        now,
      ),
    ],
    labels,
  );
  assert.deepEqual(
    result.slice(0, 2).map(item => item.id),
    ["new", "old"],
  );
  assert.deepEqual(
    result.slice(2).map(item => item.title),
    ["Live now", "Upcoming", "Shorts"],
  );
  assert.deepEqual(
    result[4].parsedData.map(item => item.id),
    ["short"],
  );
});

test("keeps dedicated Shorts shelves in the source order", () => {
  const now = Date.UTC(2026, 11, 24, 12);
  const shorts = section([reel("short-a"), reel("short-b")], "Shorts");
  const result = buildSubscriptionFeed(
    [
      {
        sections: [section([video("old", "2 days ago")]), shorts],
        receivedAt: now,
      },
    ],
    labels,
  );
  assert.equal(result[1], shorts);
});
