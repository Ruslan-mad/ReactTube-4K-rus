import {DeviceEventEmitter, Platform, Settings} from "react-native";

import {
  createTopShelfCards,
  createTopShelfSnapshot,
  type TopShelfCard,
  type TopShelfSourceSection,
} from "./topShelfModel";

const TOP_SHELF_DEFAULTS_KEY = "ReactTubeTopShelf";
const MINIMUM_REFRESH_ITEMS = 1;

let latestCards: TopShelfCard[] = [];

function isAppleTV() {
  return Platform.OS === "ios" && Platform.isTV;
}

function writeSnapshot(cards: TopShelfCard[]) {
  if (!isAppleTV()) return;
  const snapshot = createTopShelfSnapshot(cards);
  if (!snapshot) {
    Settings.set({[TOP_SHELF_DEFAULTS_KEY]: ""});
    return;
  }
  Settings.set({[TOP_SHELF_DEFAULTS_KEY]: JSON.stringify(snapshot)});
}

export function updateTopShelfFromHome(
  sections: readonly TopShelfSourceSection[],
) {
  if (!isAppleTV()) return;
  const cards = createTopShelfCards(sections);
  if (cards.length < MINIMUM_REFRESH_ITEMS) return;
  latestCards = cards;
  writeSnapshot(cards);
}

export function clearTopShelfCache() {
  latestCards = [];
  if (!isAppleTV()) return;
  Settings.set({[TOP_SHELF_DEFAULTS_KEY]: ""});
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
