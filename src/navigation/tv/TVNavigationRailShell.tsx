import {useNavigation, useNavigationState} from "@react-navigation/native";
import React, {useCallback, useEffect, useMemo, useRef, useState} from "react";
import {
  AppState,
  Platform,
  StyleSheet,
  TVFocusGuideView,
  useWindowDimensions,
  View,
  type PressableInstance,
} from "react-native";
import Animated, {
  useAnimatedStyle,
  useSharedValue,
  withTiming,
} from "react-native-reanimated";

import {TVRailItem} from "./TVNavigationRail";
import {
  canFocusRailItem,
  createRailFocusController,
  type RailFocusController,
} from "./tvRailFocusController";

import {useAccountContext} from "@/context/AccountContext";
import {useYoutubeTVContext} from "@/context/YoutubeContext";
import DrawerContextProvider from "@/navigation/DrawerContext";
import type {NativeStackProp} from "@/navigation/types";
import {shortsStartSelector} from "@/screens/tv/shortsFeedModel";
import {
  getContentPlaneOffset,
  getContentPlaneWidth,
  getTVOverscanInsets,
  getTVRailWidth,
  resolveTVRailState,
  tvRailMetrics,
} from "@/ui/layout";
import {
  findActiveRouteName,
  getTVRailDestinations,
  type TVRailDestinationKey,
} from "@/ui/navigation";
import {useAppTheme} from "@/ui/theme";
import {useTVRemoteEvent} from "@/ui/tv";
import {getShortsHomeCache} from "@/utils/shortsHomeCache";

/**
 * Focus can leave a rail item shortly before the next one reports focus. The
 * rail waits this long before collapsing so moving inside it does not flicker.
 */
const COLLAPSE_DELAY = 50;

const railRouteNames: Record<TVRailDestinationKey, string> = {
  search: "SearchScreen",
  home: "HomeFeed",
  subscriptions: "SubscriptionScreen",
  shorts: "ShortsLaunchScreen",
  history: "HistoryScreen",
  myYoutube: "MyYoutubeScreen",
  login: "LoginScreen",
  settings: "SettingsScreen",
};

const settingsRouteNames = new Set([
  "Root",
  "LanguageSelector",
  "UILanguageSelector",
  "PlayerSelector",
  "PlayerResolutionSelector",
  "VideoQualitySelector",
  "TrackingSelector",
  "LoudnessNormalizationSelector",
  "PlaybackDiagnostics",
  "ChannelSelector",
  "SiriSettings",
]);

interface TVNavigationRailShellProps {
  children: React.ReactNode;
}

/**
 * TV app shell. The rail is the only main navigation: it grows from collapsed
 * to expanded while the content plane keeps its width and is translated by
 * exactly the rail growth, so columns, card sizes, and scroll position stay
 * unchanged.
 */
export function TVNavigationRailShell({children}: TVNavigationRailShellProps) {
  const {width, height} = useWindowDimensions();
  const {theme, reduceMotion} = useAppTheme();
  const navigation = useNavigation<NativeStackProp>();
  const {loginData} = useAccountContext();
  const youtubeTV = useYoutubeTVContext();
  const signedIn = loginData?.accounts?.length > 0;
  const authenticated = Boolean(signedIn && youtubeTV?.session.logged_in);

  // tvOS may autofocus the first button before the guide receives its refs.
  // Limit only the first entry into this mounted rail, never an app resume.
  const [initialHomeFocus, setInitialHomeFocus] = useState(
    Platform.OS === "ios",
  );
  const [expanded, setExpanded] = useState(false);
  const [hidden, setHidden] = useState(false);
  const [focusedKey, setFocusedKey] = useState<TVRailDestinationKey>();
  const [lastFocusedKey, setLastFocusedKey] =
    useState<TVRailDestinationKey>("home");
  const [railDestinationRefs, setRailDestinationRefs] = useState<
    PressableInstance[]
  >([]);

  const itemRefs = useRef<
    Partial<Record<TVRailDestinationKey, PressableInstance | null>>
  >({});
  const collapseTimeout = useRef<ReturnType<typeof setTimeout>>(undefined);
  const shortsLaunchPending = useRef(false);
  const suppressShortsAutoFocus = useRef(false);
  const focusedKeyRef = useRef<TVRailDestinationKey | undefined>(undefined);
  const openDestinationRef = useRef<
    ((key: TVRailDestinationKey, automatic: boolean) => void) | undefined
  >(undefined);
  const focusControllerRef = useRef<RailFocusController | undefined>(undefined);
  if (!focusControllerRef.current) {
    focusControllerRef.current = createRailFocusController((key, automatic) =>
      openDestinationRef.current?.(key, automatic),
    );
  }
  const focusController = focusControllerRef.current;

  const destinations = useMemo(
    () => getTVRailDestinations(signedIn),
    [signedIn],
  );
  const railState = resolveTVRailState(hidden, expanded);
  const duration = reduceMotion ? 0 : theme.motion.duration.standard;
  // The rail is chrome at the screen edge: it keeps the vertical margin, where
  // a crop would take a whole destination, and only half the horizontal one —
  // see `tvRailMetrics.leadingInset`. The content beside it keeps the full
  // margin, which the rail's own width already covers.
  const overscan = useMemo(
    () => getTVOverscanInsets({width, height}),
    [height, width],
  );

  const activeRouteName = useNavigationState(findActiveRouteName);
  const selectedKey = useMemo(() => {
    const match = destinations.find(
      destination => railRouteNames[destination.key] === activeRouteName,
    )?.key;

    // The nested stack reports its own route only after it has mounted; until
    // then the shell itself is the active route and shows the start entry.
    if (match) return match;
    if (activeRouteName === "Home") return "home";
    if (settingsRouteNames.has(activeRouteName ?? "")) return "settings";
    return undefined;
  }, [activeRouteName, destinations]);

  const railWidth = useSharedValue(getTVRailWidth(railState));
  const planeOffset = useSharedValue(getContentPlaneOffset(railState));

  useEffect(() => {
    railWidth.value = withTiming(getTVRailWidth(railState), {duration});
    planeOffset.value = withTiming(getContentPlaneOffset(railState), {
      duration,
    });
  }, [duration, planeOffset, railState, railWidth]);

  useEffect(() => {
    // Restore the remembered destination when focus returns to the rail.
    //
    // The remembered one can be gone: signing in and out changes which
    // destinations exist, and the one that was focused last may have
    // unmounted since. Fall back to the first destination that is actually
    // mounted, because a guide without destinations stops being a guide —
    // see the `autoFocus` note on the `TVFocusGuideView` below.
    const target =
      itemRefs.current[lastFocusedKey] ??
      destinations
        .map(destination => itemRefs.current[destination.key])
        .find(Boolean);

    setRailDestinationRefs(target ? [target] : []);
  }, [destinations, lastFocusedKey]);

  useEffect(
    () => () => {
      clearTimeout(collapseTimeout.current);
      focusController.cancel();
    },
    [focusController],
  );

  const cancelCollapse = useCallback(() => {
    clearTimeout(collapseTimeout.current);
  }, []);

  const collapse = useCallback(() => {
    cancelCollapse();
    setExpanded(false);
  }, [cancelCollapse]);

  const scheduleCollapse = useCallback(() => {
    cancelCollapse();
    collapseTimeout.current = setTimeout(
      () => setExpanded(false),
      COLLAPSE_DELAY,
    );
  }, [cancelCollapse]);

  useEffect(() => {
    // A screen that hid the rail must not keep it hidden for the next screen.
    setHidden(false);
  }, [activeRouteName]);

  useEffect(() => {
    if (hidden) focusController.cancel();
  }, [focusController, hidden]);

  useEffect(() => {
    if (
      activeRouteName === "VideoScreen" ||
      activeRouteName === "ShortsLaunchScreen"
    ) {
      suppressShortsAutoFocus.current = true;
      focusController.cancel();
    }
  }, [activeRouteName, focusController]);

  useEffect(() => {
    const subscription = AppState.addEventListener("change", nextState => {
      if (nextState !== "active") {
        suppressShortsAutoFocus.current = true;
        focusController.cancel();
      }
    });
    return () => subscription.remove();
  }, [focusController]);

  useEffect(() => {
    if (
      activeRouteName !== "ShortsLaunchScreen" &&
      activeRouteName !== "VideoScreen" &&
      selectedKey
    ) {
      shortsLaunchPending.current = false;
    }
  }, [activeRouteName, selectedKey]);

  useTVRemoteEvent(event => {
    if (hidden && event.eventType === "left") {
      // Bring a hidden rail back so focus can never get stuck in the content.
      setHidden(false);
      return;
    }

    // Back closes the rail before it leaves the current screen.
    if (expanded && event.eventType === "menu") {
      focusController.cancel();
      collapse();
    }
  }, true);

  const openDestination = useCallback(
    (key: TVRailDestinationKey, automatic = false) => {
      if (!automatic) collapse();

      if (key === "shorts") {
        if (!authenticated) {
          if (automatic) return;
          if (!shortsLaunchPending.current) {
            shortsLaunchPending.current = true;
            navigation.navigate("ShortsLaunchScreen");
          }
          return;
        }
        if (shortsLaunchPending.current) return;
        shortsLaunchPending.current = true;
        suppressShortsAutoFocus.current = true;
        const videoId = shortsStartSelector.take(getShortsHomeCache());
        if (videoId) {
          navigation.navigate("VideoScreen", {videoId, reel: true});
          return;
        }
        navigation.navigate("ShortsLaunchScreen");
        return;
      }

      switch (key) {
        case "login":
          navigation.navigate("LoginScreen");
          return;
        default: {
          const routeName = railRouteNames[key];
          if (selectedKey === key) return;
          // @ts-ignore nested Home tab routes
          navigation.navigate("Home", {screen: routeName});
        }
      }
    },
    [authenticated, collapse, navigation, selectedKey],
  );
  openDestinationRef.current = openDestination;

  const railStyle = useAnimatedStyle(() => ({width: railWidth.value}));
  const planeStyle = useAnimatedStyle(() => ({
    transform: [{translateX: planeOffset.value}],
  }));

  const topDestinations = destinations.filter(
    destination => destination.placement === "top",
  );
  const bottomDestinations = destinations.filter(
    destination => destination.placement === "bottom",
  );

  const renderItem = (key: TVRailDestinationKey) => {
    const destination = destinations.find(entry => entry.key === key);

    if (!destination) {
      return null;
    }

    return (
      <TVRailItem
        destination={destination}
        focusable={canFocusRailItem(key, initialHomeFocus)}
        focused={focusedKey === key}
        key={key}
        onBlur={() => {
          focusController.blur(key);
          if (focusedKeyRef.current === key) focusedKeyRef.current = undefined;
          setFocusedKey(current => (current === key ? undefined : current));
          scheduleCollapse();
        }}
        onFocus={() => {
          if (!canFocusRailItem(key, initialHomeFocus)) return;
          setInitialHomeFocus(false);
          // A Top Shelf link may already have opened a player above Home.
          if (Platform.OS === "ios" && !navigation.isFocused()) return;
          cancelCollapse();
          focusedKeyRef.current = key;
          setFocusedKey(key);
          setLastFocusedKey(key);
          setExpanded(true);
          setHidden(false);
          if (key !== "shorts") suppressShortsAutoFocus.current = false;
          focusController.focus(key, {
            authenticated,
            suppressShortsAutoFocus: suppressShortsAutoFocus.current,
          });
        }}
        onPress={() => focusController.activate(key)}
        railWidth={railWidth}
        ref={instance => {
          itemRefs.current[key] = instance;
        }}
        selected={selectedKey === key}
      />
    );
  };

  return (
    <DrawerContextProvider
      onScreenFocused={collapse}
      setHideDrawer={setHidden}
      shouldDeferSearchFocus={expanded}>
      <View style={[styles.root, {backgroundColor: theme.colors.background}]}>
        <Animated.View
          style={[
            styles.plane,
            {
              start: tvRailMetrics.collapsedWidth,
              width: getContentPlaneWidth(width),
            },
            planeStyle,
          ]}>
          {children}
        </Animated.View>
        <Animated.View
          style={[
            styles.rail,
            {backgroundColor: theme.colors.surface},
            railStyle,
          ]}>
          {/*
           * `destinations` sends focus to the remembered destination, and
           * `autoFocus` is what the guide falls back to while there is none:
           * an empty `destinations` array removes the underlying
           * `UIFocusGuide` entirely, and the view then answers
           * `canBecomeFocused` with its own `isTVSelectable`, which this one
           * has. The rail would become one focusable box spanning its whole
           * frame — it would take focus, never report it to a destination, so
           * it would neither expand nor let any of its buttons be selected.
           */}
          <TVFocusGuideView
            autoFocus
            destinations={railDestinationRefs}
            style={[
              styles.railContent,
              {
                paddingStart: tvRailMetrics.leadingInset,
                paddingVertical: overscan.top,
              },
            ]}>
            <View style={styles.railGroup}>
              {topDestinations.map(destination => renderItem(destination.key))}
            </View>
            <View style={styles.railGroup}>
              {bottomDestinations.map(destination =>
                renderItem(destination.key),
              )}
            </View>
          </TVFocusGuideView>
        </Animated.View>
      </View>
    </DrawerContextProvider>
  );
}

const styles = StyleSheet.create({
  root: {
    flex: 1,
    overflow: "hidden",
  },
  plane: {
    position: "absolute",
    top: 0,
    bottom: 0,
  },
  rail: {
    position: "absolute",
    top: 0,
    bottom: 0,
    start: 0,
    overflow: "hidden",
  },
  railContent: {
    // No fixed width: the rail content follows the animated rail width, so no
    // focusable item ever reaches into the content plane or gets clipped. The
    // padding is the overscan margin and comes from the screen size.
    flex: 1,
    alignSelf: "stretch",
    justifyContent: "space-between",
  },
  railGroup: {
    alignSelf: "stretch",
  },
});
