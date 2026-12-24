import {useIsFocused, useNavigation} from "@react-navigation/native";
import type {NativeStackNavigationProp} from "@react-navigation/native-stack";
import React, {useEffect, useRef} from "react";
import {ActivityIndicator, StyleSheet, View} from "react-native";

import useShortsFeed from "@/hooks/tv/useShortsFeed";
import {useTranslation} from "@/localization";
import type {RootStackParamList} from "@/navigation/RootStackNavigator";
import {shortsStartSelector} from "@/screens/tv/shortsFeedModel";
import {AppText, EmptyState, ErrorState} from "@/ui/components";
import {useAppTheme} from "@/ui/theme";

/** Root-stack loading route. It replaces itself with one Shorts player route. */
export default function ShortsLaunchScreen() {
  const {data, loading, error, refresh, requiresLogin} = useShortsFeed();
  const navigation =
    useNavigation<NativeStackNavigationProp<RootStackParamList>>();
  const isFocused = useIsFocused();
  const started = useRef(false);
  const {theme} = useAppTheme();
  const {t} = useTranslation();

  useEffect(() => {
    if (!isFocused || started.current || data.length === 0) return;
    const videoId = shortsStartSelector.take(data);
    if (!videoId) return;
    started.current = true;
    navigation.replace("VideoScreen", {videoId, reel: true});
  }, [data, isFocused, navigation]);

  return (
    <View style={[styles.root, {backgroundColor: theme.colors.background}]}>
      {requiresLogin ? (
        <EmptyState
          actionLabel={t("navigation.login")}
          message={t("shorts.login.message")}
          onAction={() => navigation.navigate("LoginScreen")}
          title={t("shorts.login.title")}
        />
      ) : error ? (
        <ErrorState
          message={t("shorts.feed.emptyMessage")}
          onRetry={refresh}
          title={t("shorts.feed.empty")}
        />
      ) : loading ? (
        <View style={styles.loading}>
          <ActivityIndicator color={theme.colors.textSecondary} size={48} />
          <AppText color={"textSecondary"} variant={"body"}>
            {t("shorts.feed.emptyMessage")}
          </AppText>
        </View>
      ) : (
        <EmptyState
          message={t("shorts.feed.emptyMessage")}
          title={t("shorts.feed.empty")}
        />
      )}
    </View>
  );
}

const styles = StyleSheet.create({
  root: {
    flex: 1,
    justifyContent: "center",
    padding: 48,
  },
  loading: {
    alignItems: "center",
    gap: 20,
  },
});
