import {useCallback, useEffect, useRef} from "react";
import {Linking, Platform} from "react-native";

import {navigationRef} from "./navigationRef";
import {videoIdFromReactTubeUrl} from "./reactTubeDeepLink";

/** Opens Top Shelf watch links after the root navigator has loaded its routes. */
export function useTopShelfDeepLinks() {
  const pendingVideoId = useRef<string | undefined>(undefined);

  const flushPending = useCallback(() => {
    const videoId = pendingVideoId.current;
    if (
      !videoId ||
      !navigationRef.isReady() ||
      !navigationRef.getRootState()?.routeNames.includes("VideoScreen")
    ) {
      return;
    }
    pendingVideoId.current = undefined;
    navigationRef.navigate("VideoScreen", {videoId});
  }, []);

  useEffect(() => {
    if (!Platform.isTV) return;
    let active = true;

    const receive = (url: string) => {
      const videoId = videoIdFromReactTubeUrl(url);
      if (!videoId) return;
      pendingVideoId.current = videoId;
      flushPending();
    };

    const subscription = Linking.addEventListener("url", ({url}) =>
      receive(url),
    );
    Linking.getInitialURL()
      .then(url => {
        if (active && url) receive(url);
      })
      .catch(() => undefined);

    return () => {
      active = false;
      subscription.remove();
    };
  }, [flushPending]);

  return flushPending;
}
