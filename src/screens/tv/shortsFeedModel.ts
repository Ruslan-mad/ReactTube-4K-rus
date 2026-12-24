import type {HorizontalData} from "@/extraction/ShelfExtraction";
import type {VideoData} from "@/extraction/Types";

/** Keep only actual Shorts parsed from YouTube feed sections. */
export function getShortsFeedItems(
  sections: readonly Pick<HorizontalData, "parsedData">[],
): VideoData[] {
  const seen = new Set<string>();
  const items: VideoData[] = [];

  for (const section of sections) {
    for (const item of section.parsedData) {
      if (item.type !== "reel" || !item.id || seen.has(item.id)) continue;
      seen.add(item.id);
      items.push(item);
    }
  }

  return items;
}

/** Selects each cached Short once, then starts a new pass in feed order. */
export class ShortsStartSelector {
  private readonly usedIds = new Set<string>();
  private lastSeenId?: string;

  take(items: readonly VideoData[]): string | undefined {
    const ids = [...new Set(items.map(item => item.id).filter(Boolean))];
    if (ids.length === 0) return undefined;

    let next = ids.find(id => !this.usedIds.has(id));
    if (!next) {
      this.usedIds.clear();
      next = ids.find(id => id !== this.lastSeenId) ?? ids[0];
    }

    this.markSeen(next);
    return next;
  }

  markSeen(id: string) {
    if (!id) return;
    this.usedIds.add(id);
    this.lastSeenId = id;
  }

  hasSeen(id: string) {
    return this.usedIds.has(id);
  }

  reset() {
    this.usedIds.clear();
    this.lastSeenId = undefined;
  }
}

export const shortsStartSelector = new ShortsStartSelector();
