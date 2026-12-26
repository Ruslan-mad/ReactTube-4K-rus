import {useEffect, useRef, useState} from "react";

import {showMessage} from "./ShowFlashMessageHelper";

import {useTranslation} from "@/localization";
import {createTimedAbortController} from "@/utils/TimedAbortController";
import {valueForVideo} from "@/utils/VideoBoundState";

interface SkipSegment {
  startSegment: number;
  endSegment: number;
  category: string;
}

interface APIResponse {
  UUID: string;
  segment: number[];
  category: string;
  actionType: string;
  videoDuration: number;
  votes: number;
  description: string;
}

export async function getSponsorBlockValues(id: string, signal?: AbortSignal) {
  const result = await fetch(
    "https://sponsor.ajay.app/api/skipSegments?" +
      new URLSearchParams({
        videoID: id,
      }),
    {signal},
  );

  if (result.status !== 200) return [];
  const json: APIResponse[] = await result.json();
  // TODO: Maybe sort by startTimestamp if not done by API?

  const skipSegments = json.map(mapToSkipSegment);
  return skipSegments;
}

function mapToSkipSegment(response: APIResponse) {
  return {
    startSegment: response.segment[0],
    endSegment: response.segment[1],
    category: mapCategory(response.category),
  } as SkipSegment;
}

// Map to normal language
function mapCategory(category: string) {
  switch (category) {
    case "sponsor":
      return "Sponsor";
    default:
      return category;
  }
}

export function useSponsorBlock(
  videoID: string,
  currentTime: number,
  seek: (seconds: number) => void,
) {
  const {t} = useTranslation();
  const [segmentData, setSegmentData] = useState<{
    videoID: string;
    value: SkipSegment[];
  }>();
  const segments = valueForVideo(segmentData, videoID) ?? [];
  const currentSegment = useRef(0);

  // TODO: Add check of settings if enabled?

  useEffect(() => {
    const request = createTimedAbortController(12_000);
    let active = true;
    currentSegment.current = 0;
    getSponsorBlockValues(videoID, request.signal)
      .then(result => {
        if (active && !request.signal.aborted) {
          setSegmentData({videoID, value: result});
        }
      })
      .catch(error => {
        if (active && !request.signal.aborted) {
          console.warn(
            "SponsorBlock request failed",
            error instanceof Error ? error.name : "unknown",
          );
        }
      })
      .finally(request.dispose);
    return () => {
      active = false;
      request.abort();
      request.dispose();
    };
  }, [videoID]);

  useEffect(() => {
    const segment = segments[currentSegment.current];
    if (
      segment &&
      segment.startSegment <= currentTime &&
      segment.endSegment > currentTime
    ) {
      console.log("Skipping to end of segment: ", segment.endSegment);
      showMessage({
        message: t("sponsorBlock.skipping", {category: segment.category}),
      });
      currentSegment.current += 1;
      seek?.(segment.endSegment);
    } else if (segment && currentTime > segment.endSegment) {
      // Check if skipped manually
      currentSegment.current += 1;
    }
  }, [currentTime, seek, segments, t]);
}
