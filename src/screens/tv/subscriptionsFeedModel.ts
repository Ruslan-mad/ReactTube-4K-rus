import type {HorizontalData} from "@/extraction/ShelfExtraction";
import type {ElementData, VideoData} from "@/extraction/Types";
import type {FeedItem} from "@/ui/patterns/feedLayout";

export interface SubscriptionFeedPage {
  sections: HorizontalData[];
  receivedAt: number;
}

export interface SubscriptionFeedLabels {
  live: string;
  other: string;
  shorts: string;
  upcoming: string;
}

type PublishedRange = {start: number; end: number};
type PublishedKind = "live" | "upcoming" | "dated" | "unknown";
type VideoRecord = {
  item: VideoData;
  sourceIndex: number;
  range?: PublishedRange;
};

const minute = 60_000;
const hour = 60 * minute;
const day = 24 * hour;
const month = 30.4375 * day;
const year = 365.25 * day;

function getRelativeUnitMs(unit: string): number | undefined {
  const value = unit.toLocaleLowerCase().replace(/\./g, "");
  if (
    /^(?:seconds?|secs?|sekunden?|sek|секунд[ауые]?|секунду|секунды)$/iu.test(
      value,
    )
  )
    return 1_000;
  if (/^(?:minutes?|mins?|minuten?|min|минут[ауые]?|мин)$/iu.test(value))
    return minute;
  if (/^(?:hours?|hrs?|h|stunden?|час(?:а|ов|ы)?|ч)$/iu.test(value))
    return hour;
  if (/^(?:days?|d|tage?n?|д(?:ень|ня|ней|ни|н))$/iu.test(value)) return day;
  if (/^(?:weeks?|w|wochen?|недел(?:ю|и|я|ь)|нед)$/iu.test(value))
    return 7 * day;
  if (/^(?:months?|mos?|monaten?|monat|мес(?:яц(?:а|ев)?|)?)$/iu.test(value))
    return month;
  if (/^(?:years?|yrs?|y|jahren?|jahr|лет|год(?:а|ов)?|г)$/iu.test(value))
    return year;
  return undefined;
}

function getSectionKind(title?: string): PublishedKind | undefined {
  const value = (title ?? "")
    .normalize("NFKC")
    .trim()
    .toLocaleLowerCase()
    .replace(/\s+/g, " ");
  if (
    /\b(?:upcoming|premieres?|scheduled|demnächst|bevorstehend)\b/u.test(
      value,
    ) ||
    /предстоящ|запланирован|скоро/u.test(value)
  ) {
    return "upcoming";
  }
  if (
    /\b(?:live|livestreams?|streaming now|live now)\b/u.test(value) ||
    /в эфире|прям(?:ой|ые) эфир|трансляции сейчас/u.test(value)
  ) {
    return "live";
  }
  return undefined;
}

function parsePublishedKind(value?: string): PublishedKind | undefined {
  const text = (value ?? "").normalize("NFKC").trim().toLocaleLowerCase();
  if (!text) return undefined;

  if (
    /\b(?:streaming now|live now|currently live|live)\b/u.test(text) ||
    /сейчас в эфире|прямой эфир|идёт трансляция/u.test(text)
  ) {
    return "live";
  }
  if (
    /\b(?:upcoming|premiere in|premieres in|scheduled for|starts in)\b/u.test(
      text,
    ) ||
    /(?:премьера|начало|начн[её]тся|запланирован)[^.!?]*через/u.test(text) ||
    /\b(?:premiere|beginnt|startet)\b[^.!?]*\bin\b/u.test(text) ||
    /\b(?:premiere|beginnt|startet)\b[^.!?]*\b(?:in|nach)\b/u.test(text)
  ) {
    return "upcoming";
  }
  return undefined;
}

function parseAbsoluteRange(text: string): PublishedRange | undefined {
  if (!/^\d{4}-\d{2}-\d{2}(?:[tT ][\d:.+-]+(?:[zZ]|\s*UTC)?)?$/.test(text)) {
    return undefined;
  }
  const parsed = Date.parse(text);
  if (!Number.isFinite(parsed)) return undefined;
  if (/^\d{4}-\d{2}-\d{2}$/.test(text)) {
    return {start: parsed, end: parsed + day - 1};
  }
  return {start: parsed, end: parsed};
}

function getPublishedRange(
  value: string | undefined,
  receivedAt: number,
): PublishedRange | undefined {
  if (!value) return undefined;
  const text = value.normalize("NFKC").trim();
  const absolute = parseAbsoluteRange(text);
  if (absolute) return absolute;

  if (/^(?:yesterday|gestern|вчера)$/iu.test(text)) {
    return {start: receivedAt - 2 * day, end: receivedAt - day};
  }
  if (/^(?:today|heute|сегодня)$/iu.test(text)) {
    return {start: receivedAt - day, end: receivedAt};
  }
  if (/^(?:just now|now|gerade eben|сейчас|только что)$/iu.test(text)) {
    return {start: receivedAt - minute, end: receivedAt};
  }

  const relative = text.match(
    /(?<amount>\d+(?:[.,]\d+)?)\s*(?<unit>seconds?|secs?|sekunden?|sek|minutes?|mins?|minuten?|min|hours?|hrs?|h|stunden?|days?|d|tage?n?|weeks?|w|wochen?|months?|mos?|monaten?|monat|years?|yrs?|y|jahren?|jahr|секунд[ауые]?|секунду|секунды|минут[ауые]?|мин|час(?:а|ов|ы)?|ч|д(?:ень|ня|ней|ни|н)|недел(?:ю|и|я|ь)|нед|мес(?:яц(?:а|ев)?|)?|лет|год(?:а|ов)?|г)\.?/iu,
  );
  if (!relative?.groups) return undefined;

  const amount = Number(relative.groups.amount.replace(",", "."));
  if (!Number.isFinite(amount)) return undefined;
  const unit = relative.groups.unit;
  const unitMs = getRelativeUnitMs(unit);
  if (!unitMs) return undefined;

  const statedAge = amount * unitMs;
  return {start: receivedAt - statedAge - unitMs, end: receivedAt - statedAge};
}

function getVideoKind(
  item: VideoData,
  sectionKind: PublishedKind | undefined,
): PublishedKind {
  if (item.upcoming || sectionKind === "upcoming") return "upcoming";
  if (item.livestream || sectionKind === "live") return "live";
  return parsePublishedKind(item.publishDate) ?? "dated";
}

function makeSpecialShelf(
  items: ElementData[],
  title: string,
  id: string,
): HorizontalData {
  return {
    data: items.map(item => item.originalNode),
    id,
    loadMore: () => {},
    parsedData: items,
    originalNode: items[0].originalNode,
    title,
  };
}

function deduplicateShelf(
  shelf: HorizontalData,
  seen: Set<string>,
): HorizontalData | undefined {
  const parsedData = shelf.parsedData.filter(item => {
    if (!item.id || seen.has(item.id)) return false;
    seen.add(item.id);
    return true;
  });
  if (parsedData.length === 0) return undefined;
  if (parsedData.length === shelf.parsedData.length) return shelf;
  const itemNodes = new Set(parsedData.map(item => item.originalNode));
  return {
    ...shelf,
    data: shelf.data.filter(node => itemNodes.has(node)),
    parsedData,
  };
}

function sortByKnownPublicationTime(records: VideoRecord[]): VideoData[] {
  return [...records]
    .sort((a, b) => {
      if (a.range && b.range) {
        return b.range.end - a.range.end || a.sourceIndex - b.sourceIndex;
      }
      if (a.range) return -1;
      if (b.range) return 1;
      return a.sourceIndex - b.sourceIndex;
    })
    .map(record => record.item);
}

/** Flatten ordinary uploads, retain source order for special shelves, and dedupe page overlap. */
export function buildSubscriptionFeed(
  pages: SubscriptionFeedPage[],
  labels: SubscriptionFeedLabels,
): FeedItem[] {
  const ordinary: VideoRecord[] = [];
  const live: ElementData[] = [];
  const upcoming: ElementData[] = [];
  const specialShelves: HorizontalData[] = [];
  const seen = new Set<string>();
  let sourceIndex = 0;

  for (const page of pages) {
    for (const section of page.sections) {
      const sectionKind = getSectionKind(section.title);
      const regularItems = section.parsedData.filter(
        item => item.type === "video" && !item.music,
      );
      const isDedicatedSpecialShelf =
        section.music ||
        regularItems.length === 0 ||
        section.parsedData.every(item => item.type === "reel");
      if (isDedicatedSpecialShelf) {
        const shelf = deduplicateShelf(section, seen);
        if (shelf) specialShelves.push(shelf);
        sourceIndex += section.parsedData.length;
        continue;
      }

      const reels: ElementData[] = [];
      const otherItems: ElementData[] = [];
      for (const item of section.parsedData) {
        const index = sourceIndex++;
        if (!item.id || seen.has(item.id)) continue;
        seen.add(item.id);
        if (item.type === "reel") {
          reels.push(item);
          continue;
        }
        if (item.type !== "video" || item.music) {
          otherItems.push(item);
          continue;
        }

        const kind = getVideoKind(item, sectionKind);
        if (kind === "live") {
          live.push(item);
        } else if (kind === "upcoming") {
          upcoming.push(item);
        } else {
          ordinary.push({
            item,
            sourceIndex: index,
            range: getPublishedRange(item.publishDate, page.receivedAt),
          });
        }
      }
      if (reels.length > 0) {
        specialShelves.push(
          makeSpecialShelf(
            reels,
            labels.shorts,
            `subscriptions-shorts-${sourceIndex}`,
          ),
        );
      }
      if (otherItems.length > 0) {
        specialShelves.push(
          makeSpecialShelf(
            otherItems,
            section.title ?? labels.other,
            `subscriptions-other-${sourceIndex}`,
          ),
        );
      }
    }
  }
  const result: FeedItem[] = sortByKnownPublicationTime(ordinary);
  if (live.length > 0) {
    result.push(makeSpecialShelf(live, labels.live, "subscriptions-live"));
  }
  if (upcoming.length > 0) {
    result.push(
      makeSpecialShelf(upcoming, labels.upcoming, "subscriptions-upcoming"),
    );
  }
  result.push(...specialShelves);
  return result;
}

/** Exposed for focused tests and metadata diagnostics. */
export function parseSubscriptionPublishedRange(
  value: string | undefined,
  receivedAt: number,
): PublishedRange | undefined {
  const kind = parsePublishedKind(value);
  if (kind === "live" || kind === "upcoming") return undefined;
  return getPublishedRange(value, receivedAt);
}
