import assert from "node:assert/strict";
import test from "node:test";

import {
  TOP_SHELF_CACHE_LIMIT,
  areTopShelfCardsEqual,
  createTopShelfCards,
  createTopShelfSnapshot,
} from "../src/utils/topShelfModel.ts";

function video(index, overrides = {}) {
  return {
    type: "video",
    id: `v${String(index).padStart(10, "0")}`,
    title: `Video ${index}`,
    subtitle: `Channel ${index}`,
    thumbnailImage: {
      url: `https://i.ytimg.com/vi/v${String(index).padStart(10, "0")}/hqdefault.jpg`,
    },
    ...overrides,
  };
}

test("caches only unique ordinary YouTube videos from real Home sections", () => {
  const cards = createTopShelfCards([
    {
      title: "Recommended",
      parsedData: [
        video(0),
        video(1, {type: "reel"}),
        video(2, {type: "mix"}),
        video(3, {music: true}),
        video(4, {livestream: true}),
        video(5, {id: "bad-id"}),
        video(6, {
          thumbnailImage: {url: "http://i.ytimg.com/vi/video/hqdefault.jpg"},
        }),
        video(0),
        ...Array.from({length: 40}, (_, index) => video(index + 10)),
      ],
    },
  ]);

  assert.equal(cards.length, TOP_SHELF_CACHE_LIMIT);
  assert.equal(cards[0].id, video(0).id);
  assert.equal(new Set(cards.map(card => card.id)).size, cards.length);
  assert.ok(cards.every(card => card.type === undefined));
});

test("recognizes unchanged recommendation cards across fresh parses", () => {
  const first = createTopShelfCards([
    {title: "Recommended", parsedData: [video(1)]},
  ]);
  const repeated = createTopShelfCards([
    {title: "Recommended", parsedData: [video(1)]},
  ]);
  const changed = createTopShelfCards([
    {title: "Recommended", parsedData: [video(1, {title: "Changed title"})]},
  ]);

  assert.notEqual(first, repeated);
  assert.equal(areTopShelfCardsEqual(first, repeated), true);
  assert.equal(areTopShelfCardsEqual(first, changed), false);
});

test("uses recognized recommendations before movie, showcase, or premiere shelves", () => {
  const cards = createTopShelfCards([
    {
      title: "Films and series for you",
      parsedData: [video(80)],
    },
    {
      title: "Sports highlights",
      parsedData: [video(81)],
    },
    {
      title: "Premieres",
      parsedData: [video(82)],
    },
    {
      title: "Recommended",
      parsedData: [
        video(0),
        video(1, {upcoming: true}),
        video(2, {title: "Unknown title"}),
        video(3, {title: "Без названия"}),
        video(4, {title: "Film review from a creator"}),
      ],
    },
  ]);

  assert.deepEqual(
    cards.map(card => card.id),
    [video(0).id, video(4).id],
  );
});

test("fallback uses ordinary videos with an author and duration only", () => {
  const cards = createTopShelfCards([
    {
      title: "Fresh uploads",
      parsedData: [
        video(0, {author: {name: "A channel"}, duration: "12:00"}),
        video(1, {author: {name: "A channel"}}),
        video(2, {duration: "8:00"}),
      ],
    },
    {
      title: "Movies and shows for you",
      parsedData: [video(3, {author: {name: "A channel"}, duration: "12:00"})],
    },
  ]);

  assert.deepEqual(
    cards.map(card => card.id),
    [video(0).id],
  );
});

test("serializes only the versioned video-card schema", () => {
  const [card] = createTopShelfCards([
    {title: "Recommended", parsedData: [video(0)]},
  ]);
  const snapshot = createTopShelfSnapshot([card], 1234);
  assert.equal(snapshot?.v, 1);
  assert.equal(snapshot?.enabled, true);
  assert.equal(snapshot?.updatedAt, 1234);
  assert.deepEqual(Object.keys(snapshot?.items[0] ?? {}).sort(), [
    "channel",
    "id",
    "imageURL",
    "title",
  ]);
  assert.equal(JSON.stringify(snapshot).includes("access_token"), false);
  assert.equal(JSON.stringify(snapshot).includes("refresh_token"), false);
});

test("does not create an empty recommendation cache", () => {
  assert.equal(createTopShelfSnapshot([], 1234), undefined);
});
