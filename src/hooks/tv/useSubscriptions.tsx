import {useCallback, useEffect, useMemo, useRef, useState} from "react";

import {createSingleFlightGate} from "./singleFlightGate";

import {useYoutubeTVContext} from "@/context/YoutubeContext";
import {parseObservedArrayHorizontalData} from "@/extraction/ArrayExtraction";
import {
  parseSubscribedChannels,
  SubscribedChannel,
} from "@/extraction/subscribedChannels";
import {useTranslation} from "@/localization";
import {
  buildSubscriptionFeed,
  type SubscriptionFeedPage,
} from "@/screens/tv/subscriptionsFeedModel";
import Logger from "@/utils/Logger";
import {YTNodes, YTTV} from "@/utils/Youtube";

const LOGGER = Logger.extend("SUBS");

export default function useSubscriptions() {
  const youtube = useYoutubeTVContext();
  const {t} = useTranslation();
  const labels = useMemo(
    () => ({
      live: t("subscriptions.feed.live"),
      other: t("subscriptions.feed.other"),
      shorts: t("subscriptions.feed.shorts"),
      upcoming: t("subscriptions.feed.upcoming"),
    }),
    [t],
  );
  const subFeed = useRef<YTTV.SubscriptionsFeed>(undefined);
  const pages = useRef<SubscriptionFeedPage[]>([]);
  const continuationGate = useRef(createSingleFlightGate());
  // Each fetch takes a number, so a response that arrives after the user has
  // switched to another channel is dropped instead of replacing the feed.
  const fetchCount = useRef(0);
  const [data, setData] = useState<
    import("@/ui/patterns/feedLayout").FeedItem[]
  >([]);
  const [channels, setChannels] = useState<SubscribedChannel[]>([]);
  const [selectedChannel, setSelectedChannel] = useState<SubscribedChannel>();
  const [loading, setLoading] = useState(true);
  const [refreshing, setRefreshing] = useState(false);
  const [error, setError] = useState<unknown>();

  const fetchFeed = useCallback(
    (channel?: SubscribedChannel) => {
      if (!youtube) {
        return;
      }

      const fetchId = ++fetchCount.current;
      continuationGate.current.reset();
      setError(undefined);
      // The filtered page is the one a channel tab of the TV subscriptions
      // page opens; it has the same layout as the unfiltered one.
      const request = channel
        ? new YTNodes.NavigationEndpoint({
            browseEndpoint: {
              browseId: "FEsubscriptions",
              params: channel.feedParams,
            },
          })
            .call(youtube.actions, {client: "TV"})
            .then(
              response => new YTTV.SubscriptionsFeed(response, youtube.actions),
            )
        : youtube.tv.getSubscriptionsFeed();

      request
        .then(value => {
          if (fetchId !== fetchCount.current) {
            return;
          }
          subFeed.current = value;
          pages.current = [
            {
              sections: parseObservedArrayHorizontalData(value.items),
              receivedAt: Date.now(),
            },
          ];
          setData(buildSubscriptionFeed(pages.current, labels));
          // Only the first page of the unfiltered feed lists the channels;
          // continuations and filtered pages carry none.
          if (!channel) {
            setChannels(parseSubscribedChannels(value.channels));
          }
        })
        .catch(reason => {
          if (fetchId !== fetchCount.current) {
            return;
          }
          LOGGER.warn("Error fetching subscriptions feed: ", reason);
          setError(reason);
        })
        .finally(() => {
          if (fetchId !== fetchCount.current) {
            return;
          }
          setLoading(false);
          setRefreshing(false);
        });
    },
    [labels, youtube],
  );

  useEffect(() => {
    fetchFeed();
  }, [fetchFeed]);

  const fetchMore = useCallback(async () => {
    const current = subFeed.current;
    if (!current?.has_continuation) {
      LOGGER.debug("No continuation available");
      return;
    }

    const fetchId = fetchCount.current;
    const requestId = continuationGate.current.start();
    if (requestId === undefined) return;
    try {
      const update = await current.getContinuation();
      // A refresh or channel switch invalidates this continuation response.
      if (subFeed.current !== current || fetchCount.current !== fetchId) {
        return;
      }
      subFeed.current = update;
      pages.current = [
        ...pages.current,
        {
          sections: parseObservedArrayHorizontalData(update.items),
          // One clock anchor keeps the same relative label stable across pages.
          receivedAt: pages.current[0]?.receivedAt ?? Date.now(),
        },
      ];
      setData(buildSubscriptionFeed(pages.current, labels));
    } catch (reason) {
      if (fetchCount.current !== fetchId) return;
      LOGGER.warn("Error fetching subscriptions continuation: ", reason);
      setError(reason);
    } finally {
      continuationGate.current.finish(requestId);
    }
  }, [labels]);

  const refresh = useCallback(() => {
    setRefreshing(true);
    fetchFeed(selectedChannel);
  }, [fetchFeed, selectedChannel]);

  /** Filters the feed to one channel, or shows all channels again. */
  const selectChannel = useCallback(
    (channel?: SubscribedChannel) => {
      setSelectedChannel(channel);
      subFeed.current = undefined;
      pages.current = [];
      setData([]);
      setLoading(true);
      setRefreshing(false);
      fetchFeed(channel);
    },
    [fetchFeed],
  );

  return {
    data,
    channels,
    selectedChannel,
    selectChannel,
    fetchMore,
    refresh,
    refreshing,
    loading: loading || !youtube,
    error,
  };
}
