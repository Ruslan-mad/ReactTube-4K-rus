import React, {
  createContext,
  type ReactNode,
  useCallback,
  useContext,
  useMemo,
  useState,
} from "react";

import type {VideoSidePanelTab} from "@/components/video/tv/VideoSidePanel";
import type {ElementData, YTComment} from "@/extraction/Types";
import type {VideoDetailViewModel} from "@/ui/patterns";
import {createCommentReplySelection} from "@/ui/patterns/commentRepliesNavigation";

export interface VideoSidePanelData {
  videoId: string;
  model: VideoDetailViewModel;
  queueEntries: ElementData[];
  /** Tab the panel opens on; the description when left out. */
  initialTab?: VideoSidePanelTab;
}

interface VideoSidePanelContextValue {
  replySelection: ReturnType<typeof createCommentReplySelection<YTComment>>;
  data?: VideoSidePanelData;
  clear: (expected: VideoSidePanelData) => void;
  prepare: (data: VideoSidePanelData) => void;
}

const Context = createContext<VideoSidePanelContextValue | undefined>(
  undefined,
);

interface VideoSidePanelProviderProps {
  children: ReactNode;
}

/** Keeps rich player data out of React Navigation's serializable route state. */
export function VideoSidePanelProvider({
  children,
}: VideoSidePanelProviderProps) {
  const [replySelection] = useState(() =>
    createCommentReplySelection<YTComment>(),
  );
  const [data, setData] = useState<VideoSidePanelData>();
  const clear = useCallback((expected: VideoSidePanelData) => {
    setData(current => (current !== expected ? current : undefined));
  }, []);
  const prepare = useCallback((nextData: VideoSidePanelData) => {
    setData(nextData);
  }, []);
  const value = useMemo(
    () => ({data, clear, prepare, replySelection}),
    [clear, data, prepare, replySelection],
  );

  return <Context.Provider value={value}>{children}</Context.Provider>;
}

export function useVideoSidePanel() {
  const value = useContext(Context);

  if (!value) {
    throw new Error(
      "useVideoSidePanel must be used inside VideoSidePanelProvider",
    );
  }

  return value;
}
