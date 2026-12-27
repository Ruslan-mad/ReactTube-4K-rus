import React from "react";
import {StyleSheet, Text, View} from "react-native";

import type {TVLiveChatState} from "@/hooks/video/useTVLiveChat";
import type {TranslationKey} from "@/localization/en";

interface Props {
  chat: TVLiveChatState;
  visible: boolean;
  showUnavailable: boolean;
  t: (key: TranslationKey) => string;
}

export function TVLiveChatOverlay({chat, visible, showUnavailable, t}: Props) {
  if (!visible) return null;

  if (chat.messages.length === 0) {
    if (!showUnavailable || chat.status === "idle") return null;
    const message =
      chat.status === "loading"
        ? t("video.liveChat.loading")
        : t("video.liveChat.unavailable");
    return (
      <View pointerEvents={"none"} style={styles.statusWrap}>
        <Text style={styles.status}>{message}</Text>
      </View>
    );
  }

  return (
    <View pointerEvents={"none"} style={styles.list}>
      {chat.messages.map(message => (
        <View key={message.id} style={styles.card}>
          <Text numberOfLines={1} style={styles.author}>
            {message.author || t("video.liveChat.viewer")}
            {message.amount ? ` · ${message.amount}` : ""}
          </Text>
          {message.text ? (
            <Text numberOfLines={3} style={styles.message}>
              {message.text}
            </Text>
          ) : null}
        </View>
      ))}
    </View>
  );
}

const styles = StyleSheet.create({
  list: {
    position: "absolute",
    top: 100,
    right: 54,
    bottom: 350,
    width: 520,
    justifyContent: "flex-end",
    gap: 8,
    zIndex: 30,
  },
  card: {
    alignSelf: "flex-end",
    maxWidth: "100%",
    backgroundColor: "rgba(8, 12, 18, 0.78)",
    borderRadius: 12,
    paddingHorizontal: 14,
    paddingVertical: 8,
  },
  author: {
    color: "#a9d8ff",
    fontSize: 17,
    fontWeight: "700",
  },
  message: {
    color: "white",
    fontSize: 19,
    lineHeight: 24,
    marginTop: 2,
  },
  statusWrap: {
    position: "absolute",
    top: 108,
    right: 54,
    zIndex: 30,
  },
  status: {
    backgroundColor: "rgba(8, 12, 18, 0.78)",
    borderRadius: 12,
    color: "white",
    fontSize: 18,
    paddingHorizontal: 14,
    paddingVertical: 10,
  },
});
