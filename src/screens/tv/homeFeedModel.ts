import type {HorizontalData} from "@/extraction/ShelfExtraction";
import type {ElementData, VideoData} from "@/extraction/Types";

const upcomingPlaceholderDurations = new Set(["скоро", "upcoming"]);

function isUnnamedUpcomingTile(item: ElementData): item is VideoData {
  if (item.type !== "video") return false;

  const duration = (item.duration ?? "").trim().toLocaleLowerCase();
  const isUpcoming =
    item.upcoming === true || upcomingPlaceholderDurations.has(duration);

  return (
    (item.title ?? "").trim().length === 0 &&
    !(item.author?.name ?? "").trim() &&
    isUpcoming
  );
}

function isUnnamedUpcomingRow(section: HorizontalData): boolean {
  return (
    section.parsedData.length > 0 &&
    section.parsedData.every(isUnnamedUpcomingTile)
  );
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

function isRecommendedSection(section: HorizontalData): boolean {
  const title = (section.title ?? "")
    .normalize("NFKC")
    .trim()
    .toLocaleLowerCase()
    .replace(/\s+/g, " ");
  return recommendationSectionTitles.has(title);
}

/** Hide only empty-header rows made entirely of anonymous upcoming tiles. */
export function prepareTVHomeFeed(
  sections: HorizontalData[],
): HorizontalData[] {
  const recommended: HorizontalData[] = [];
  const remaining: HorizontalData[] = [];

  for (const section of sections) {
    if (isUnnamedUpcomingRow(section)) continue;
    (isRecommendedSection(section) ? recommended : remaining).push(section);
  }

  return [...recommended, ...remaining];
}
