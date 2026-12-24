import assert from "node:assert/strict";
import {readFileSync} from "node:fs";
import test from "node:test";

import {
  getShortsFeedItems,
  ShortsStartSelector,
} from "../src/screens/tv/shortsFeedModel.ts";

const video = (id, type = "reel") => ({id, type, title: id});

test("TV Shorts feed contains unique Shorts from real feed sections only", () => {
  const items = getShortsFeedItems([
    {parsedData: [video("short-a"), video("regular", "video")]},
    {parsedData: [video("short-b"), video("short-a")]},
  ]);

  assert.deepEqual(
    items.map(item => item.id),
    ["short-a", "short-b"],
  );
  assert.ok(items.every(item => item.type === "reel"));
  const selector = new ShortsStartSelector();
  assert.equal(selector.take(items), "short-a");
  assert.equal(selector.take(items), "short-b");
  assert.equal(selector.take(items), "short-a");
});

test("starts with each cached Short once before repeating the first", () => {
  const items = [video("a"), video("b"), video("c"), video("d")];
  const selector = new ShortsStartSelector();

  assert.deepEqual(
    Array.from({length: 5}, () => selector.take(items)),
    ["a", "b", "c", "d", "a"],
  );
});

test("an active Down short is skipped on the next entry, but not its preload", () => {
  const items = [video("A"), video("B"), video("C"), video("D")];
  const selector = new ShortsStartSelector();

  assert.equal(selector.take(items), "A");
  selector.markSeen("B");
  assert.equal(selector.take(items), "C");
  assert.equal(selector.hasSeen("B"), true);

  const screen = readFileSync("src/screens/tv/ShortsScreen.tsx", "utf8");
  assert.match(screen, /const activeVideoId = videoIds\[index\]/);
  assert.match(screen, /shortsStartSelector\.markSeen\(activeVideoId\)/);
});

test("the next pass avoids the last Short when other candidates exist", () => {
  const items = [video("A"), video("B"), video("C")];
  const selector = new ShortsStartSelector();

  assert.equal(selector.take(items), "A");
  assert.equal(selector.take(items), "B");
  assert.equal(selector.take(items), "C");
  assert.equal(selector.take(items), "A");
});

test("can clear the no-repeat sequence when the account changes", () => {
  const items = [video("a"), video("b")];
  const selector = new ShortsStartSelector();

  assert.equal(selector.take(items), "a");
  selector.reset();
  assert.equal(selector.take(items), "a");
});

test("Shorts rail uses one root transition and keeps the source screen underneath", () => {
  const rail = readFileSync(
    "src/navigation/tv/TVNavigationRailShell.tsx",
    "utf8",
  );
  const launch = readFileSync("src/screens/tv/ShortsLaunchScreen.tsx", "utf8");
  const queue = readFileSync("src/hooks/video/useShortsQueue.ts", "utf8");
  const feed = readFileSync("src/hooks/tv/useShortsFeed.ts", "utf8");
  const personalHome = readFileSync(
    "src/screens/tv/shortsHomeRecommendations.ts",
    "utf8",
  );
  const home = readFileSync("src/screens/HomeScreen.tsx", "utf8");
  const cache = readFileSync("src/utils/shortsHomeCache.ts", "utf8");
  const drawer = readFileSync(
    "src/navigation/DrawerStackNavigator.tsx",
    "utf8",
  );
  const phone = readFileSync("src/screens/phone/ReelVideoScreen.tsx", "utf8");
  const shortsScreen = readFileSync("src/screens/tv/ShortsScreen.tsx", "utf8");

  assert.match(
    rail,
    /navigation\.navigate\("VideoScreen", \{videoId, reel: true\}\)/,
  );
  assert.match(rail, /navigation\.navigate\("ShortsLaunchScreen"\)/);
  assert.match(
    launch,
    /navigation\.replace\("VideoScreen", \{videoId, reel: true\}\)/,
  );
  assert.match(launch, /!isFocused/);
  assert.match(rail, /shortsStartSelector\.take\(getShortsHomeCache\(\)\)/);
  assert.match(launch, /shortsStartSelector\.take\(data\)/);
  assert.match(
    queue,
    /getShortsVideoInfo\(\s*initialVideoId,\s*personalizedOnly \|\| legacySession\.personalized \? "TV" : undefined/,
  );
  assert.match(queue, /fetchPersonalShortsFromHome/);
  assert.match(feed, /youtube\?\.session\.logged_in/);
  const tvBranch = queue.match(
    /personalizedOnly\s*\?\s*\{([\s\S]*?)\}\s*: legacySession\.personalized/,
  )?.[1];
  assert.ok(tvBranch);
  assert.doesNotMatch(tvBranch, /loadGuest|youtube\.getShortsVideoInfo/);
  assert.match(
    shortsScreen,
    /useShortsQueue\(videoId, \{personalizedOnly: true\}\)/,
  );
  assert.match(phone, /useShortsQueue\(videoId\)/);
  assert.doesNotMatch(feed, /getShortsVideoInfo/);
  assert.doesNotMatch(home, /setShortsHomeCache/);
  assert.match(cache, /cacheGeneration \+= 1/);
  assert.match(
    personalHome,
    /if \(!isAuthorized\(\)\) return \[\];\s+let feed = await youtube\.tv\.getHomeFeed\(\)/,
  );
  assert.match(
    personalHome,
    /if \(!isAuthorized\(\)\) return \[\];\s+feed = await feed\.getContinuation\(\)/,
  );
  assert.doesNotMatch(rail, /navigation\.replace\("HomeFeed"\)/);
  assert.doesNotMatch(drawer, /ShortsFeedScreen/);
});
