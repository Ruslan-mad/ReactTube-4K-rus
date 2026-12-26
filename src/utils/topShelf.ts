import {DeviceEventEmitter, Platform, Settings} from "react-native";

import {
  areTopShelfCardsEqual,
  createTopShelfCards,
  createTopShelfSnapshot,
  type TopShelfCard,
  type TopShelfSourceSection,
} from "./topShelfModel";

const TOP_SHELF_DEFAULTS_KEY = "ReactTubeTopShelf";
const MINIMUM_REFRESH_ITEMS = 1;

let latestCards: TopShelfCard[] = [];
let lastWrittenCards: string | undefined;

function isAppleTV() {
  return Platform.OS === "ios" && Platform.isTV;
}

function writeSnapshot(cards: TopShelfCard[]) {
  if (!isAppleTV()) return;
  const serializedCards = JSON.stringify(cards);
  if (serializedCards === lastWrittenCards) return;
  const snapshot = createTopShelfSnapshot(cards);
  if (!snapshot) {
    Settings.set({[TOP_SHELF_DEFAULTS_KEY]: ""});
    lastWrittenCards = "";
    return;
  }
  Settings.set({[TOP_SHELF_DEFAULTS_KEY]: JSON.stringify(snapshot)});
  lastWrittenCards = serializedCards;
}

export function updateTopShelfFromHome(
  sections: readonly TopShelfSourceSection[],
) {
  if (!isAppleTV()) return;
  const cards = createTopShelfCards(sections);
  if (cards.length < MINIMUM_REFRESH_ITEMS) return;
  if (areTopShelfCardsEqual(latestCards, cards)) return;
  latestCards = cards;
  writeSnapshot(cards);
}

export function clearTopShelfCache() {
  latestCards = [];
  if (!isAppleTV()) return;
  if (lastWrittenCards === "") return;
  Settings.set({[TOP_SHELF_DEFAULTS_KEY]: ""});
  lastWrittenCards = "";
}

export function requestTopShelfRefresh() {
  if (!isAppleTV()) return;
  DeviceEventEmitter.emit("HomeScreenRefresh");
}

export function setTopShelfRecommendationsEnabled(enabled: boolean) {
  if (!isAppleTV()) return;
  if (!enabled) {
    clearTopShelfCache();
    return;
  }
  if (latestCards.length >= MINIMUM_REFRESH_ITEMS) {
    writeSnapshot(latestCards);
  } else {
    requestTopShelfRefresh();
  }
}
