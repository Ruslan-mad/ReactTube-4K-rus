import {useEffect, useState} from "react";
import {Settings} from "react-native";

import {useYoutubeContext} from "@/context/YoutubeContext";
import type {TVLiveChatMessage} from "@/utils/TVLiveChatModel";
import {
  applyTVLiveChatActions,
  countTVLiveChatMessageActions,
} from "@/utils/TVLiveChatModel";
import {YT, YTNodes} from "@/utils/Youtube";

export type TVLiveChatStatus = "idle" | "loading" | "ready" | "unavailable";

export interface TVLiveChatState {
  status: TVLiveChatStatus;
  messages: TVLiveChatMessage[];
}

const EMPTY: TVLiveChatState = {status: "idle", messages: []};
const DIAGNOSTIC_KEY = "ReactTubeLiveChatDiagnostics";

export function useTVLiveChat(
  videoId: string,
  active: boolean,
): TVLiveChatState {
  const youtube = useYoutubeContext();
  const [state, setState] = useState<TVLiveChatState>(EMPTY);

  useEffect(() => {
    if (!active || !youtube) {
      setState(EMPTY);
      return;
    }

    let disposed = false;
    let initialCount = 0;
    let updateCount = 0;
    let lastDiagnosticWriteMs = 0;
    let liveChat: ReturnType<YT.VideoInfo["getLiveChat"]> | undefined;
    setState({status: "loading", messages: []});
    const writeDiagnostics = (status: TVLiveChatStatus, force = false) => {
      const now = Date.now();
      if (!force && now - lastDiagnosticWriteMs < 5000) return;
      lastDiagnosticWriteMs = now;
      Settings.set({
        [DIAGNOSTIC_KEY]: JSON.stringify({
          status,
          initialCount,
          updateCount,
          updatedAtMs: now,
        }),
      });
    };
    writeDiagnostics("loading", true);

    const resolveChatInfo = async () => {
      const nextResponse = await new YTNodes.NavigationEndpoint({
        watchNextEndpoint: {videoId},
      }).call(youtube.actions);
      const playerShell = {
        success: true,
        status_code: 200,
        data: {
          videoDetails: {videoId, isLive: true},
          playabilityStatus: {status: "OK"},
        },
      } as ConstructorParameters<typeof YT.VideoInfo>[0][0];
      return new YT.VideoInfo([playerShell, nextResponse], youtube.actions, "");
    };

    resolveChatInfo()
      .then(info => {
        if (disposed) return;
        if (!info.livechat) {
          setState({status: "unavailable", messages: []});
          writeDiagnostics("unavailable", true);
          return;
        }

        try {
          liveChat = info.getLiveChat();
        } catch {
          setState({status: "unavailable", messages: []});
          writeDiagnostics("unavailable", true);
          return;
        }
        if (liveChat.is_replay) {
          setState({status: "unavailable", messages: []});
          writeDiagnostics("unavailable", true);
          return;
        }

        const onStart = (initialData: {actions?: unknown[]}) => {
          if (disposed) return;
          initialCount = countTVLiveChatMessageActions(
            initialData.actions ?? [],
          );
          writeDiagnostics("ready", true);
          setState(previous => ({
            status: "ready",
            messages: applyTVLiveChatActions(
              previous.messages,
              initialData.actions ?? [],
            ),
          }));
        };
        const onUpdate = (action: unknown) => {
          if (disposed) return;
          const messageCount = countTVLiveChatMessageActions([action]);
          if (messageCount > 0) {
            updateCount += messageCount;
            writeDiagnostics("ready");
          }
          setState(previous => ({
            status: "ready",
            messages: applyTVLiveChatActions(previous.messages, [action]),
          }));
        };
        const onEnd = () => {
          if (!disposed) {
            writeDiagnostics("unavailable", true);
            setState(previous => ({...previous, status: "unavailable"}));
          }
        };

        liveChat.on("start", onStart);
        liveChat.on("chat-update", onUpdate);
        liveChat.on("end", onEnd);
        liveChat.start();
      })
      .catch(() => {
        if (!disposed) {
          writeDiagnostics("unavailable", true);
          setState({status: "unavailable", messages: []});
        }
      });

    return () => {
      disposed = true;
      if (liveChat) {
        liveChat.stop();
        liveChat.removeAllListeners();
      }
      Settings.set({[DIAGNOSTIC_KEY]: ""});
    };
  }, [active, videoId, youtube]);

  return state;
}
