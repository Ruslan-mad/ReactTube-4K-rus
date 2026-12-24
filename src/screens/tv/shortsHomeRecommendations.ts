import type {useYoutubeTVContext} from "@/context/YoutubeContext";
import {parseArrayHorizontalData} from "@/extraction/ArrayExtraction";
import type {HorizontalData} from "@/extraction/ShelfExtraction";
import {getShortsFeedItems} from "@/screens/tv/shortsFeedModel";

type TVYoutubeClient = NonNullable<ReturnType<typeof useYoutubeTVContext>>;

const MAX_CONTINUATIONS = 3;

/** Load only Shorts from the signed-in TV client's Home recommendations. */
export async function fetchPersonalShortsFromHome(
  youtube: TVYoutubeClient,
  excludedIds: readonly string[] = [],
  isAuthorized: () => boolean = () => youtube.session.logged_in,
) {
  if (!isAuthorized()) return [];
  let feed = await youtube.tv.getHomeFeed();
  if (!isAuthorized()) return [];
  const sections: HorizontalData[] = [];
  const excluded = new Set(excludedIds);

  for (let page = 0; page <= MAX_CONTINUATIONS; page += 1) {
    if (feed.sections) {
      sections.push(...parseArrayHorizontalData(Array.from(feed.sections)));
    }
    const items = getShortsFeedItems(sections);
    if (items.some(item => !excluded.has(item.id)) || !feed.has_continuation) {
      break;
    }
    if (page === MAX_CONTINUATIONS) break;
    if (!isAuthorized()) return [];
    feed = await feed.getContinuation();
    if (!isAuthorized()) return [];
  }

  return getShortsFeedItems(sections);
}
