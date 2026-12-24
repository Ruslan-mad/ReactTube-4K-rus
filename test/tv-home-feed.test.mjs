import assert from "node:assert/strict";
import test from "node:test";

import {prepareTVHomeFeed} from "../src/screens/tv/homeFeedModel.ts";

function item(overrides = {}) {
  return {
    type: "video",
    title: "",
    duration: "Скоро",
    author: undefined,
    upcoming: undefined,
    ...overrides,
  };
}

function section(title, parsedData) {
  return {title, parsedData};
}

test("hides only rows made entirely of anonymous upcoming placeholders", () => {
  const anonymousRussian = section("", [item(), item({duration: "Upcoming"})]);
  const anonymousEnglish = section("NFL", [
    item({duration: "Upcoming", upcoming: true}),
    item({duration: "Скоро", author: {name: "  "}}),
  ]);
  const mixed = section("Спорт", [item(), item({title: "Игра недели"})]);
  const namedBroadcast = section("NFL", [
    item({title: "Seattle Seahawks — Los Angeles Rams", upcoming: true}),
  ]);

  assert.deepEqual(
    prepareTVHomeFeed([
      anonymousRussian,
      mixed,
      anonymousEnglish,
      namedBroadcast,
    ]),
    [mixed, namedBroadcast],
  );
});

test("moves Russian recommendations to the top without changing other row order", () => {
  const first = section("Прямые трансляции", [item({title: "Сейчас в эфире"})]);
  const recommended = section("  РЕКОМЕНДОВАННЫЕ  ", [
    item({title: "Видео по интересам"}),
  ]);
  const next = section("Подписки", [item({title: "Новый выпуск"})]);

  assert.deepEqual(prepareTVHomeFeed([first, next, recommended]), [
    recommended,
    first,
    next,
  ]);
});

test("keeps rows with no items and never mutates the input array", () => {
  const empty = section("", []);
  const named = section("Новости", [item({title: "Новости дня"})]);
  const source = [named, empty];

  assert.deepEqual(prepareTVHomeFeed(source), source);
  assert.deepEqual(source, [named, empty]);
});
