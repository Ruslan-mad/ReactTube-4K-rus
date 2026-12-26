import assert from "node:assert/strict";
import {readFileSync} from "node:fs";
import test from "node:test";

import {
  canFocusRailItem,
  createRailFocusController,
} from "../src/navigation/tv/tvRailFocusController.ts";
import {
  appChromeMetrics,
  getChromeLayout,
  getContentPlaneOffset,
  getContentPlaneWidth,
  getNavigationMode,
  getTVRailGrowth,
  getTVRailWidth,
  resolveTVRailState,
  tvRailMetrics,
} from "../src/ui/layout/appShell.ts";
import {findActiveRouteName} from "../src/ui/navigation/activeRoute.ts";
import {
  getPrimaryDestinationByRoute,
  getPrimaryDestinations,
  getTVRailDestinations,
} from "../src/ui/navigation/destinations.ts";

const noInsets = {top: 0, bottom: 0, left: 0, right: 0};

test("keeps five stable primary destinations for signed in and signed out users", () => {
  const destinations = getPrimaryDestinations();

  assert.deepEqual(
    destinations.map(destination => destination.key),
    ["home", "subscriptions", "music", "downloads", "you"],
  );
  assert.equal(
    destinations.filter(destination => destination.requiresAccount).length,
    1,
  );
  assert.equal(getPrimaryDestinationByRoute("You")?.key, "you");
  assert.equal(getPrimaryDestinationByRoute("Settings"), undefined);
});

test("keeps the music destination on its own search surface", () => {
  // Music search filters by playlists, songs and clips, so the header action
  // opens the music search screen instead of the video search.
  assert.equal(
    getPrimaryDestinationByRoute("MusicHomeFeed")?.searchRoute,
    "MusicSearchScreen",
  );
  for (const route of ["HomeFeed", "Subscriptions", "Download", "You"]) {
    assert.equal(getPrimaryDestinationByRoute(route)?.searchRoute, "Search");
  }
});

test("keeps the music library one tap away from the music header", () => {
  const destinations = getPrimaryDestinations();

  assert.deepEqual(
    destinations
      .filter(destination => destination.headerAction)
      .map(destination => [destination.key, destination.headerAction.route]),
    [["music", "MusicLibraryScreen"]],
  );
});

test("keeps every TV destination reachable in both account states", () => {
  const signedIn = getTVRailDestinations(true).map(({key}) => key);
  const signedOut = getTVRailDestinations(false).map(({key}) => key);

  assert.deepEqual(signedIn, [
    "search",
    "home",
    "subscriptions",
    "shorts",
    "history",
    "myYoutube",
    "settings",
  ]);
  assert.deepEqual(signedOut, [
    "search",
    "home",
    "shorts",
    "login",
    "settings",
  ]);
  assert.ok(!signedIn.includes("library"));
  assert.ok(!signedIn.includes("login"));
  assert.ok(signedOut.includes("login"));
  assert.ok(!signedOut.includes("subscriptions"));
  assert.deepEqual(
    getTVRailDestinations(true)
      .filter(destination => destination.placement === "bottom")
      .map(({key}) => key),
    ["settings"],
  );
});

test("keeps the bottom navigation on every touch layout", () => {
  // A tablet adapts through content density, not through a second navigation
  // pattern, so the destinations sit in the same place on every touch device.
  assert.equal(getNavigationMode("compact"), "bottomTabs");
  assert.equal(getNavigationMode("medium"), "bottomTabs");
  assert.equal(getNavigationMode("expanded"), "bottomTabs");
  assert.equal(getNavigationMode("tv"), "tvRail");
});

test("moves the TV content plane by exactly the rail growth", () => {
  assert.equal(getTVRailWidth("collapsed"), tvRailMetrics.collapsedWidth);
  assert.equal(getTVRailWidth("expanded"), tvRailMetrics.expandedWidth);
  assert.equal(getTVRailWidth("hidden"), 0);
  assert.equal(getTVRailGrowth(), 224);
  assert.equal(getContentPlaneOffset("collapsed"), 0);
  assert.equal(
    getContentPlaneOffset("expanded") - getContentPlaneOffset("collapsed"),
    getTVRailWidth("expanded") - getTVRailWidth("collapsed"),
  );
  assert.equal(getContentPlaneOffset("hidden"), -tvRailMetrics.collapsedWidth);
});

test("keeps the TV content plane width independent from the rail state", () => {
  const width = getContentPlaneWidth(1920);

  assert.equal(width, 1920 - tvRailMetrics.collapsedWidth);
  assert.equal(getContentPlaneWidth(0), 0);
});

test("resolves the rail state with hidden taking precedence", () => {
  assert.equal(resolveTVRailState(false, false), "collapsed");
  assert.equal(resolveTVRailState(false, true), "expanded");
  assert.equal(resolveTVRailState(true, true), "hidden");
});

test("derives header, rail, and mini player geometry from one system", () => {
  const phone = getChromeLayout({
    layout: "compact",
    insets: {...noInsets, top: 44, bottom: 34},
    miniPlayerVisible: true,
  });

  assert.equal(phone.navigationMode, "bottomTabs");
  assert.equal(phone.headerHeight, appChromeMetrics.compactHeaderHeight);
  assert.equal(
    phone.headerTotalHeight,
    appChromeMetrics.compactHeaderHeight + 44,
  );
  assert.equal(phone.railWidth, 0);
  assert.equal(phone.miniPlayerHeight, appChromeMetrics.miniPlayerHeight);
  assert.deepEqual(phone.miniPlayerOffset, {left: 0, right: 0, bottom: 0});

  const tablet = getChromeLayout({
    layout: "expanded",
    insets: {top: 24, bottom: 20, left: 16, right: 12},
    miniPlayerVisible: true,
  });

  assert.equal(tablet.navigationMode, "bottomTabs");
  assert.equal(tablet.headerHeight, appChromeMetrics.expandedHeaderHeight);
  assert.equal(tablet.railWidth, 0);
  assert.deepEqual(tablet.miniPlayerOffset, {left: 0, right: 0, bottom: 0});

  const tv = getChromeLayout({
    layout: "tv",
    insets: noInsets,
    miniPlayerVisible: false,
  });

  assert.equal(tv.navigationMode, "tvRail");
  assert.equal(tv.headerHeight, 0);
  assert.equal(tv.railWidth, tvRailMetrics.collapsedWidth);
  assert.equal(tv.miniPlayerHeight, 0);
});

test("resolves the focused leaf route of a nested navigation state", () => {
  const state = {
    index: 0,
    routes: [
      {
        name: "Home",
        state: {
          index: 1,
          routes: [{name: "HomeFeed"}, {name: "LibraryScreen"}],
        },
      },
      {name: "Search"},
    ],
  };

  assert.equal(findActiveRouteName(state), "LibraryScreen");
  assert.equal(
    findActiveRouteName({index: 0, routes: [{name: "Search"}]}),
    "Search",
  );
  assert.equal(findActiveRouteName(undefined), undefined);
  assert.equal(findActiveRouteName({routes: []}), undefined);
});

test("a fresh Apple TV rail starts at Home before refs arrive, then Up selects Search immediately", () => {
  for (const signedIn of [false, true]) {
    const keys = getTVRailDestinations(signedIn).map(({key}) => key);
    const visits = [];
    const controller = createRailFocusController(key => visits.push(key));
    assert.deepEqual(keys.slice(0, 2), ["search", "home"]);
    const initial = keys.filter(key => canFocusRailItem(key, true));
    assert.deepEqual(initial, ["home"]);
    controller.focus(initial[0]);
    assert.deepEqual(
      keys.filter(key => canFocusRailItem(key, false)),
      keys,
    );
    controller.focus(keys[0]);
    assert.deepEqual(visits, ["home", "search"]);
    controller.cancel();
    assert.equal(canFocusRailItem("search", false), true);
  }
});

test("rail focus selects immediately except for cancellable Shorts dwell", t => {
  t.mock.timers.enable({apis: ["setTimeout"]});
  const selections = [];
  const controller = createRailFocusController((key, automatic) => {
    selections.push([key, automatic]);
  });

  controller.focus("home", {authenticated: true});
  assert.deepEqual(selections, [["home", true]]);
  controller.focus("search", {authenticated: true});
  controller.focus("settings", {authenticated: true});
  assert.deepEqual(selections.slice(-2), [
    ["search", true],
    ["settings", true],
  ]);

  controller.focus("shorts", {authenticated: true});
  t.mock.timers.tick(499);
  assert.deepEqual(selections, [
    ["home", true],
    ["search", true],
    ["settings", true],
  ]);
  controller.blur("shorts");
  t.mock.timers.tick(1);
  assert.deepEqual(selections, [
    ["home", true],
    ["search", true],
    ["settings", true],
  ]);

  controller.focus("shorts", {authenticated: true});
  t.mock.timers.tick(500);
  assert.deepEqual(selections.at(-1), ["shorts", true]);

  controller.focus("shorts", {authenticated: true});
  controller.activate("shorts");
  t.mock.timers.tick(500);
  assert.deepEqual(selections.at(-1), ["shorts", false]);
  assert.equal(selections.filter(([key]) => key === "shorts").length, 2);

  controller.focus("login", {authenticated: false});
  assert.deepEqual(selections.at(-1), ["shorts", false]);
  controller.activate("login");
  assert.deepEqual(selections.at(-1), ["login", false]);

  controller.focus("shorts", {
    authenticated: true,
    suppressShortsAutoFocus: true,
  });
  t.mock.timers.tick(500);
  assert.deepEqual(selections.at(-1), ["login", false]);
});

test("TV destinations live in hidden lazy tabs so switching keeps each screen", () => {
  const drawer = readFileSync(
    "src/navigation/DrawerStackNavigator.tsx",
    "utf8",
  );
  const shell = readFileSync(
    "src/navigation/tv/TVNavigationRailShell.tsx",
    "utf8",
  );
  const search = readFileSync(
    "src/components/search/tv/SearchBarScreen.tsx",
    "utf8",
  );

  const item = readFileSync("src/navigation/tv/TVNavigationRail.tsx", "utf8");
  assert.match(drawer, /createBottomTabNavigator/);
  assert.match(drawer, /initialRouteName=\{"HomeFeed"\}/);
  assert.match(
    shell,
    /focusable=\{canFocusRailItem\(key, initialHomeFocus\)\}/,
  );
  assert.match(item, /focusable=\{focusable\}/);
  assert.match(
    shell,
    /setInitialHomeFocus\(false\)[\s\S]*?!navigation\.isFocused\(\)[\s\S]*?focusController\.focus/,
  );
  assert.doesNotMatch(shell, /setInitialHomeFocus\(true\)/);
  assert.match(drawer, /lazy: true/);
  assert.match(drawer, /animation: "none"/);
  assert.match(drawer, /tabBar=\{\(\) => null\}/);
  assert.match(drawer, /name=\{"SearchScreen"\}/);
  assert.match(drawer, /name=\{"SettingsScreen"\}/);
  assert.match(drawer, /name=\{"LoginScreen"\}/);
  assert.match(shell, /navigation\.navigate\("Home", \{screen: routeName\}\)/);
  assert.doesNotMatch(shell, /CommonActions\.reset/);
  assert.match(search, /shouldDeferSearchFocus/);
  assert.match(search, /!isFocused \|\| shouldDeferSearchFocus/);
  assert.match(shell, /setExpanded\(true\)[\s\S]*?focusController\.focus/);
  assert.match(shell, /if \(!automatic\) collapse\(\)/);
});
