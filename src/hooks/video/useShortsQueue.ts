import {useCallback, useEffect, useRef, useState} from "react";

import {useAccountContext} from "@/context/AccountContext";
import {useYoutubeContext, useYoutubeTVContext} from "@/context/YoutubeContext";
import {
  ShortsQueueLoader,
  selectShortsSequenceSession,
  type ShortsQueueState,
} from "@/hooks/video/shortsQueueLoader";
import {shortsStartSelector} from "@/screens/tv/shortsFeedModel";
import {fetchPersonalShortsFromHome} from "@/screens/tv/shortsHomeRecommendations";
import Logger from "@/utils/Logger";
import {
  getShortsHomeCache,
  getShortsHomeCacheGeneration,
  setShortsHomeCache,
} from "@/utils/shortsHomeCache";

const LOGGER = Logger.extend("SHORTS");

/** Shared sequence for touch paging and TV remote navigation. */
export function useShortsQueue(
  initialVideoId: string,
  options: {personalizedOnly?: boolean} = {},
) {
  const youtube = useYoutubeContext();
  const tvYoutube = useYoutubeTVContext();
  const personalizedOnly = options.personalizedOnly === true;
  const legacySession = selectShortsSequenceSession(tvYoutube, youtube);
  const primaryYoutube = personalizedOnly ? tvYoutube : legacySession.client;
  const {loginSuccess, loginData, autoLoginFinished} = useAccountContext();
  const cacheGeneration = getShortsHomeCacheGeneration();
  const channelIdentity = loginData.activeChannel?.pageId ?? "";
  const sessionIdentityRef = useRef({cacheGeneration, channelIdentity});
  sessionIdentityRef.current = {cacheGeneration, channelIdentity};
  const hasAccount = loginData.accounts.length > 0;
  const signedInTV = Boolean(hasAccount && primaryYoutube?.session.logged_in);
  const authenticated = personalizedOnly ? signedInTV : true;
  const waitingForAuthentication =
    personalizedOnly && hasAccount && !autoLoginFinished;
  const [state, setState] = useState<ShortsQueueState>({
    videoIds: [initialVideoId],
    hasMore: true,
  });
  const queueRef = useRef<ShortsQueueLoader>(undefined);

  useEffect(() => {
    setState({videoIds: [initialVideoId], hasMore: authenticated});
    if (!primaryYoutube || (personalizedOnly && !authenticated)) return;

    const queue = new ShortsQueueLoader(
      initialVideoId,
      () => {
        if (personalizedOnly && !tvYoutube?.session.logged_in) {
          throw new Error("Personal Shorts require a signed-in TV session");
        }
        return primaryYoutube.getShortsVideoInfo(
          initialVideoId,
          personalizedOnly || legacySession.personalized ? "TV" : undefined,
        );
      },
      setState,
      () => LOGGER.debug("Shorts sequence fallback unavailable"),
      personalizedOnly
        ? {
            isAuthorized: () =>
              sessionIdentityRef.current.cacheGeneration === cacheGeneration &&
              sessionIdentityRef.current.channelIdentity === channelIdentity &&
              Boolean(tvYoutube?.session.logged_in),
            homeVideoIds: getShortsHomeCache().map(item => item.id),
            getHomeVideoIds: () =>
              sessionIdentityRef.current.cacheGeneration === cacheGeneration &&
              sessionIdentityRef.current.channelIdentity === channelIdentity &&
              tvYoutube?.session.logged_in
                ? getShortsHomeCache().map(item => item.id)
                : [],
            isHomeVideoSeen: id => shortsStartSelector.hasSeen(id),
            loadPersonalHome: async excludedIds => {
              if (
                sessionIdentityRef.current.cacheGeneration !==
                  cacheGeneration ||
                sessionIdentityRef.current.channelIdentity !==
                  channelIdentity ||
                !tvYoutube?.session.logged_in
              ) {
                return [];
              }
              const items = await fetchPersonalShortsFromHome(
                tvYoutube,
                [
                  ...excludedIds,
                  ...getShortsHomeCache()
                    .filter(item => shortsStartSelector.hasSeen(item.id))
                    .map(item => item.id),
                ],
                () =>
                  sessionIdentityRef.current.cacheGeneration ===
                    cacheGeneration &&
                  sessionIdentityRef.current.channelIdentity ===
                    channelIdentity &&
                  Boolean(tvYoutube.session.logged_in),
              );
              if (
                sessionIdentityRef.current.cacheGeneration ===
                  cacheGeneration &&
                sessionIdentityRef.current.channelIdentity ===
                  channelIdentity &&
                tvYoutube.session.logged_in
              ) {
                setShortsHomeCache(items);
              }
              return items.map(item => item.id);
            },
          }
        : legacySession.personalized
          ? {
              homeVideoIds: getShortsHomeCache().map(item => item.id),
              isHomeVideoSeen: id => shortsStartSelector.hasSeen(id),
              loadGuest: youtube
                ? () => youtube.getShortsVideoInfo(initialVideoId)
                : undefined,
            }
          : {homeVideoIds: getShortsHomeCache().map(item => item.id)},
    );
    queueRef.current = queue;
    queue.fetchMore();
    return () => {
      queue.dispose();
      queueRef.current = undefined;
    };
  }, [
    authenticated,
    cacheGeneration,
    channelIdentity,
    initialVideoId,
    loginSuccess,
    legacySession.personalized,
    primaryYoutube,
    personalizedOnly,
    tvYoutube,
    youtube,
  ]);

  const fetchMore = useCallback(() => {
    queueRef.current?.fetchMore();
  }, []);

  const retry = useCallback(() => {
    queueRef.current?.retry();
  }, []);

  return {
    ...state,
    fetchMore,
    retry,
    authenticated,
    waitingForAuthentication,
  };
}
