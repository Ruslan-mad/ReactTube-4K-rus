import {useCallback, useEffect, useRef, useState} from "react";

import {useAccountContext} from "@/context/AccountContext";
import {useYoutubeTVContext} from "@/context/YoutubeContext";
import type {VideoData} from "@/extraction/Types";
import {fetchPersonalShortsFromHome} from "@/screens/tv/shortsHomeRecommendations";
import Logger from "@/utils/Logger";
import {
  getShortsHomeCacheGeneration,
  setShortsHomeCache,
} from "@/utils/shortsHomeCache";

const LOGGER = Logger.extend("SHORTS_FEED");
/** Load Shorts only from the authenticated TV Home recommendations. */
export default function useShortsFeed() {
  const youtube = useYoutubeTVContext();
  const {loginData, loginSuccess, autoLoginFinished} = useAccountContext();
  const hasAccount = loginData.accounts.length > 0;
  const channelIdentity = loginData.activeChannel?.pageId ?? "";
  const cacheGeneration = getShortsHomeCacheGeneration();
  const sessionIdentityRef = useRef({cacheGeneration, channelIdentity});
  sessionIdentityRef.current = {cacheGeneration, channelIdentity};
  const authenticated = Boolean(hasAccount && youtube?.session.logged_in);
  const waitingForAuthentication = hasAccount && !autoLoginFinished;
  const requestId = useRef(0);
  const [items, setItems] = useState<VideoData[]>([]);
  const [loading, setLoading] = useState(true);
  const [refreshing, setRefreshing] = useState(false);
  const [error, setError] = useState<unknown>();
  const loadFirstPages = useCallback(
    async (refreshingNow: boolean) => {
      const currentRequest = ++requestId.current;
      setItems([]);
      setError(undefined);
      setLoading(true);
      setRefreshing(refreshingNow);

      if (waitingForAuthentication) return;
      if (!authenticated || !youtube) {
        setShortsHomeCache([]);
        setLoading(false);
        setRefreshing(false);
        return;
      }

      try {
        const isCurrentSession = () =>
          currentRequest === requestId.current &&
          cacheGeneration === getShortsHomeCacheGeneration() &&
          sessionIdentityRef.current.cacheGeneration === cacheGeneration &&
          sessionIdentityRef.current.channelIdentity === channelIdentity &&
          youtube.session.logged_in;
        const foundItems = await fetchPersonalShortsFromHome(
          youtube,
          [],
          isCurrentSession,
        );
        if (
          currentRequest !== requestId.current ||
          cacheGeneration !== getShortsHomeCacheGeneration() ||
          !youtube.session.logged_in
        ) {
          return;
        }
        setItems(foundItems);
        setShortsHomeCache(foundItems);
      } catch (reason) {
        if (currentRequest !== requestId.current) return;
        LOGGER.warn("Could not load Shorts from Home feed", reason);
        setError(reason);
      } finally {
        if (currentRequest === requestId.current) {
          setLoading(false);
          setRefreshing(false);
        }
      }
    },
    [
      authenticated,
      cacheGeneration,
      channelIdentity,
      waitingForAuthentication,
      youtube,
    ],
  );

  useEffect(() => {
    loadFirstPages(false);
    return () => {
      requestId.current += 1;
    };
  }, [loadFirstPages, loginSuccess]);

  const refresh = useCallback(() => {
    loadFirstPages(true);
  }, [loadFirstPages]);

  return {
    data: items,
    loading: loading || waitingForAuthentication,
    requiresLogin: !waitingForAuthentication && !authenticated,
    error,
    refresh,
    refreshing,
  };
}
