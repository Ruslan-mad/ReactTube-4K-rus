export const TOP_SHELF_CACHE_LIMIT = 36;

export interface TopShelfSourceCard {
  type: string;
  id: string;
  title?: string;
  subtitle?: string;
  thumbnailImage?: {url: string};
  author?: {name: string};
  livestream?: boolean;
  upcoming?: boolean;
  music?: boolean;
  duration?: string;
}

export interface TopShelfSourceSection {
  title?: string;
  subtitle?: string;
  parsedData?: readonly TopShelfSourceCard[];
}

export interface TopShelfCard {
  id: string;
  title: string;
  channel: string;
  imageURL: string;
}

export interface TopShelfSnapshot {
  v: 1;
  enabled: true;
  updatedAt: number;
  items: TopShelfCard[];
}

export function areTopShelfCardsEqual(
  previous: readonly TopShelfCard[],
  next: readonly TopShelfCard[],
): boolean {
  return (
    previous.length === next.length &&
    previous.every((card, index) => {
      const candidate = next[index];
      if (!candidate) return false;
      return (
        card.id === candidate.id &&
        card.title === candidate.title &&
        card.channel === candidate.channel &&
        card.imageURL === candidate.imageURL
      );
    })
  );
}

export function isAllowedTopShelfImageURL(value: string) {
  try {
    const url = new URL(value);
    const host = url.hostname.toLowerCase();
    return (
      url.protocol === "https:" &&
      !url.username &&
      !url.password &&
      (host === "i.ytimg.com" ||
        host.endsWith(".ytimg.com") ||
        host === "yt3.ggpht.com" ||
        host.endsWith(".ggpht.com") ||
        host === "googleusercontent.com" ||
        host.endsWith(".googleusercontent.com"))
    );
  } catch {
    return false;
  }
}

function isVideoId(value: string) {
  return /^[A-Za-z0-9_-]{11}$/.test(value);
}

const recommendationSectionTitles = new Set([
  "recommended",
  "recommendations",
  "recommended for you",
  "for you",
  "empfohlen",
  "empfehlungen",
  "für dich",
  "für sie",
  "empfohlen für dich",
  "рекомендованные",
  "рекомендации",
  "рекомендации для вас",
  "для вас",
]);

function normalizedSectionTitle(value: string | undefined) {
  return value
    ?.normalize("NFKC")
    .trim()
    .toLocaleLowerCase()
    .replace(/\s+/g, " ");
}

function isRecommendationSection(section: TopShelfSourceSection) {
  return recommendationSectionTitles.has(
    normalizedSectionTitle(section.title) ?? "",
  );
}

const excludedSectionTerms = [
  /\bmovies?\b/i,
  /\bfilms?\b/i,
  /\bseries\b/i,
  /\btv shows?\b/i,
  /\bsports?\b/i,
  /\bmusic\b/i,
  /\bpremieres?\b/i,
  /\bupcoming\b/i,
  /\blive streams?\b/i,
  /фильм/i,
  /сериал/i,
  /(?:^|[\s—-])спорт(?:$|[\s—-])/i,
  /музык/i,
  /премьер/i,
  /трансляц/i,
  /kino/i,
  /serie/i,
  /sport/i,
  /musik/i,
  /premiere/i,
];

function isExcludedSection(section: TopShelfSourceSection) {
  const title = `${section.title ?? ""} ${section.subtitle ?? ""}`;
  return excludedSectionTerms.some(pattern => pattern.test(title));
}

const placeholderTitles = new Set([
  "unknown title",
  "unbekannter titel",
  "без названия",
  "untitled",
  "no title",
]);

function isPlaceholderTitle(title: string) {
  return placeholderTitles.has(title.trim().toLocaleLowerCase());
}

export function createTopShelfCards(
  sections: readonly TopShelfSourceSection[],
): TopShelfCard[] {
  const cards: TopShelfCard[] = [];
  const seen = new Set<string>();
  const recommendationSections = sections.filter(isRecommendationSection);
  const sourceSections = recommendationSections.length
    ? recommendationSections
    : sections.filter(section => !isExcludedSection(section));
  const usingFallback = recommendationSections.length === 0;

  for (const section of sourceSections) {
    for (const item of section.parsedData ?? []) {
      if (
        item.type !== "video" ||
        item.music ||
        item.livestream ||
        item.upcoming ||
        (usingFallback &&
          (!item.author?.name?.trim() || !item.duration?.trim())) ||
        !isVideoId(item.id) ||
        seen.has(item.id)
      ) {
        continue;
      }

      const title = (item.title ?? "").trim().slice(0, 240);
      const imageURL = item.thumbnailImage?.url ?? "";
      if (
        !title ||
        isPlaceholderTitle(title) ||
        !isAllowedTopShelfImageURL(imageURL)
      ) {
        continue;
      }

      cards.push({
        id: item.id,
        title,
        channel: (item.subtitle ?? item.author?.name ?? "")
          .trim()
          .slice(0, 160),
        imageURL,
      });
      seen.add(item.id);
      if (cards.length >= TOP_SHELF_CACHE_LIMIT) return cards;
    }
  }

  return cards;
}

export function createTopShelfSnapshot(
  items: TopShelfCard[],
  updatedAt = Date.now(),
): TopShelfSnapshot | undefined {
  if (items.length === 0 || items.length > TOP_SHELF_CACHE_LIMIT)
    return undefined;
  return {v: 1, enabled: true, updatedAt, items};
}
