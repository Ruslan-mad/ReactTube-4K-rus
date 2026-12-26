import {useCallback, useEffect, useRef, useState} from "react";
import {DeviceEventEmitter} from "react-native";

import {useAccountContext} from "@/context/AccountContext";
import {useYoutubeTVContext} from "@/context/YoutubeContext";
import {parseArrayHorizontalData} from "@/extraction/ArrayExtraction";
import {HorizontalData} from "@/extraction/ShelfExtraction";
import {getShortsFeedItems} from "@/screens/tv/shortsFeedModel";
import Logger from "@/utils/Logger";
import {YTTV} from "@/utils/Youtube";
import {
  getShortsHomeCache,
  getShortsHomeCacheGeneration,
  setShortsHomeCache,
} from "@/utils/shortsHomeCache";

const LOGGER = Logger.extend("HOOKS");

export default function useHomeScreen() {
  const youtube = useYoutubeTVContext();
  const homePage = useRef<YTTV.HomeFeed>(undefined);
  const [content, setContent] = useState<HorizontalData[]>([]);
  const [refreshing, setRefreshing] = useState(false);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<unknown>();

  // Only the newest request may write the feed: a signed-out answer that
  // arrives late must not replace the signed-in one requested after it.
  const requestIdRef = useRef(0);
  const continuationInFlightRef = useRef(false);
  const {loginSuccess, loginData} = useAccountContext();
  const channelIdentity = loginData.activeChannel?.pageId ?? "";
  const hasAccount = loginData.accounts.length > 0;
  const homePagePersonalRef = useRef(false);
  const sessionRef = useRef({youtube, channelIdentity, hasAccount});
  sessionRef.current = {youtube, channelIdentity, hasAccount};

  const fetchHomeContent = useCallback(() => {
    if (youtube) {
      setError(undefined);
      const requestId = ++requestIdRef.current;
      const requestCacheGeneration = getShortsHomeCacheGeneration();
      const requestChannel = channelIdentity;
      const requestHasAccount = hasAccount;
      const requestWasAuthenticated = Boolean(
        requestHasAccount && youtube.session.logged_in,
      );
      homePage.current = undefined;
      homePagePersonalRef.current = false;
      continuationInFlightRef.current = false;
      const isCurrentHomeRequest = () =>
        requestId === requestIdRef.current &&
        requestCacheGeneration === getShortsHomeCacheGeneration() &&
        sessionRef.current.youtube === youtube &&
        sessionRef.current.channelIdentity === requestChannel &&
        sessionRef.current.hasAccount === requestHasAccount;
      const canCachePersonalHome = () =>
        isCurrentHomeRequest() &&
        requestWasAuthenticated &&
        Boolean(youtube.session.logged_in);
      youtube.tv
        .getHomeFeed()
        .then(value => {
          if (!isCurrentHomeRequest()) return;
          LOGGER.debug("Fetched HomeFeed");
          homePage.current = value;
          homePagePersonalRef.current = canCachePersonalHome();
          if (value.sections) {
            const sections = parseArrayHorizontalData(value.sections);
            setContent(sections);
            if (canCachePersonalHome()) {
              const items = getShortsFeedItems(sections);
              if (items.length > 0) {
                setShortsHomeCache(items, requestCacheGeneration);
              }
            }
          }
        })
        .catch(reason => {
          if (!isCurrentHomeRequest()) return;
          LOGGER.warn("Error fetching HomeFeed: ", reason);
          setError(reason);
        })
        .finally(() => {
          if (!isCurrentHomeRequest()) return;
          setRefreshing(false);
          setLoading(false);
        });
    } else {
      LOGGER.warn("Innertube undefined");
      // Nothing was requested, so nothing would end the pull-to-refresh
      // spinner; the first fetch follows once the session exists.
      setRefreshing(false);
    }
  }, [channelIdentity, hasAccount, youtube]);

  useEffect(() => {
    fetchHomeContent();
  }, [fetchHomeContent, loginSuccess]);

  const fetchMore = useCallback(async () => {
    // Bound to onEndReached, which fires on mount while the list is still empty
    // and again once the feed has no further pages. Neither is exceptional, so
    // return quietly instead of throwing an unhandled rejection at the list.
    if (!homePage.current) {
      LOGGER.debug("Home feed not loaded yet, skipping fetchMore");
      return;
    }
    if (!homePage.current.has_continuation) {
      LOGGER.debug("Home feed has no continuation, skipping fetchMore");
      return;
    }
    if (continuationInFlightRef.current) return;
    continuationInFlightRef.current = true;
    const requestId = requestIdRef.current;
    const requestCacheGeneration = getShortsHomeCacheGeneration();
    const requestChannel = channelIdentity;
    const requestHasAccount = hasAccount;
    const requestWasAuthenticated = homePagePersonalRef.current;
    const page = homePage.current;
    const isCurrentHomeRequest = () =>
      requestId === requestIdRef.current &&
      requestCacheGeneration === getShortsHomeCacheGeneration() &&
      sessionRef.current.youtube === youtube &&
      sessionRef.current.channelIdentity === requestChannel &&
      sessionRef.current.hasAccount === requestHasAccount;
    const canCachePersonalHome = () =>
      isCurrentHomeRequest() &&
      requestHasAccount &&
      requestWasAuthenticated &&
      Boolean(youtube?.session.logged_in);
    try {
      const nextContent = await page.getContinuation();
      if (!isCurrentHomeRequest() || page !== homePage.current) return;
      homePage.current = nextContent;
      if (nextContent.sections) {
        const sections = parseArrayHorizontalData(nextContent.sections);
        setContent(prevState => [...prevState, ...sections]);
        if (canCachePersonalHome()) {
          setShortsHomeCache(
            [...getShortsHomeCache(), ...getShortsFeedItems(sections)],
            requestCacheGeneration,
          );
        }
      } else {
        LOGGER.warn("No Homepage continuation content available!");
      }
    } catch (reason) {
      if (isCurrentHomeRequest()) {
        LOGGER.warn("Error fetching Home continuation: ", reason);
      }
    } finally {
      if (requestId === requestIdRef.current) {
        continuationInFlightRef.current = false;
      }
    }
  }, [channelIdentity, hasAccount, youtube]);

  // Listen for refresh events
  useEffect(() => {
    const listener = DeviceEventEmitter.addListener("HomeScreenRefresh", () =>
      fetchHomeContent(),
    );
    return () => listener.remove();
  }, [fetchHomeContent]);

  const refresh = useCallback(() => {
    setRefreshing(true);
    fetchHomeContent();
  }, [fetchHomeContent]);

  return {
    homePage,
    content,
    fetchMore,
    refresh,
    refreshing,
    // The first fetch only starts once the Innertube session exists, so the
    // feed stays in its loading state until then instead of showing "empty".
    loading: loading || !youtube,
    error,
  };
}
