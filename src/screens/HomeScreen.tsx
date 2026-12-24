import {useFocusEffect} from "@react-navigation/native";
import React, {useEffect, useMemo, useState} from "react";
import {Platform, TVEventControl} from "react-native";

import {useAppData} from "@/context/AppDataContext";
import useHomeScreen from "@/hooks/tv/useHomeScreen";
import usePhoneOrientationLocker from "@/hooks/ui/usePhoneOrientationLocker";
import {prepareTVHomeFeed} from "@/screens/tv/homeFeedModel";
import {MediaFeed} from "@/ui/patterns";
import Logger from "@/utils/Logger";
import {clearTopShelfCache, updateTopShelfFromHome} from "@/utils/topShelf";

const LOGGER = Logger.extend("HOME");

/** Half a day. After that the feed is stale enough to refetch on focus. */
const refreshAfter = 43200000;

// TODO: Do not fetch Home if not logged in?
// Alternative: Show trending screen instead?

export default function HomeScreen() {
  const [fetchDate, setFetchDate] = useState(Date.now());
  const {content, fetchMore, refresh, refreshing, loading, error} =
    useHomeScreen();
  const {appSettings} = useAppData();
  const items = useMemo(
    () => (Platform.isTV ? prepareTVHomeFeed(content) : content),
    [content],
  );

  useEffect(() => {
    if (Platform.OS !== "ios" || !Platform.isTV) return;
    if (appSettings.topShelfEnabled === false) {
      clearTopShelfCache();
      return;
    }
    if (content.length > 0) {
      updateTopShelfFromHome(content);
    }
  }, [appSettings.topShelfEnabled, content]);

  useFocusEffect(() => {
    if (Math.abs(Date.now() - fetchDate) > refreshAfter) {
      LOGGER.debug("Triggering refresh home content");
      refresh();
      setFetchDate(Date.now());
    } else {
      LOGGER.debug("Last fetch has been recently. Skipping refresh");
    }
  });

  useFocusEffect(() => {
    if (Platform.isTV) {
      TVEventControl.disableTVMenuKey();
    }
  });

  usePhoneOrientationLocker();

  return (
    <MediaFeed
      error={error}
      items={items}
      loading={loading}
      onEndReached={fetchMore}
      onRefresh={refresh}
      onRetry={refresh}
      refreshing={refreshing}
      gridColumnsOverride={3}
      testID={"home-feed"}
    />
  );
}
