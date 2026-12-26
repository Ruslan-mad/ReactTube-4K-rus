import _ from "lodash";
import {useCallback, useMemo, useReducer, useRef, useState} from "react";

import {useYoutubeContext} from "../context/YoutubeContext";
import Logger from "../utils/Logger";
import {Helpers, YT} from "../utils/Youtube";

import {parseArrayHorizontalAndElement} from "@/extraction/ArrayExtraction";

const LOGGER = Logger.extend("SEARCH");

function resultReducer(
  state: Helpers.YTNode[],
  action: Helpers.YTNode[] | undefined,
) {
  if (!action) {
    return [];
  } else {
    return _.concat(state, action);
  }
}

export default function useSearchScreen() {
  const innerTube = useYoutubeContext();
  const [searchData, setSearchData] = useState<YT.Search>();
  const [searchResults, dispatch] = useReducer(resultReducer, []);
  const [query, setQuery] = useState("");
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<unknown>();
  const searchGeneration = useRef(0);
  const searchInFlight = useRef<
    {query: string; promise: Promise<void>} | undefined
  >(undefined);
  const continuationGeneration = useRef(0);
  const continuationInFlight = useRef<number | undefined>(undefined);

  const search = useCallback(
    (nextQuery: string) => {
      if (!innerTube) {
        return Promise.resolve();
      }
      if (searchInFlight.current?.query === nextQuery) {
        return searchInFlight.current.promise;
      }

      const requestId = ++searchGeneration.current;
      continuationInFlight.current = undefined;
      setQuery(nextQuery);
      setError(undefined);
      dispatch(undefined);
      setSearchData(undefined);
      // Clear results on empty query
      if (nextQuery.length === 0) {
        setLoading(false);
        return Promise.resolve();
      }

      setLoading(true);
      const promise = (async () => {
        try {
          const result = await innerTube.search(nextQuery);
          if (requestId !== searchGeneration.current) return;
          if (result.results && result.results.length > 0) {
            dispatch(result.results);
          } else {
            LOGGER.debug("No results available");
          }
          setSearchData(result);
        } catch (reason) {
          if (requestId !== searchGeneration.current) return;
          LOGGER.warn("Error while searching: ", reason);
          setError(reason);
        } finally {
          if (requestId === searchGeneration.current) setLoading(false);
        }
      })();
      searchInFlight.current = {query: nextQuery, promise};
      const clearInFlight = () => {
        if (searchInFlight.current?.promise === promise) {
          searchInFlight.current = undefined;
        }
      };
      promise.then(clearInFlight, clearInFlight);
      return promise;
    },
    [innerTube],
  );

  const fetchMore = useCallback(async () => {
    if (
      !searchData ||
      !searchData.has_continuation ||
      continuationInFlight.current !== undefined
    ) {
      return;
    }
    const requestId = searchGeneration.current;
    const continuationId = ++continuationGeneration.current;
    continuationInFlight.current = continuationId;
    try {
      const result = await searchData.getContinuation();
      if (requestId !== searchGeneration.current) return;
      if (result.results && result.results.length > 0) {
        dispatch(result.results);
      } else {
        LOGGER.debug("No results available");
      }
      setSearchData(result);
    } catch (reason) {
      if (requestId === searchGeneration.current) {
        LOGGER.warn("Error while loading more search results: ", reason);
        setError(reason);
      }
    } finally {
      if (continuationInFlight.current === continuationId) {
        continuationInFlight.current = undefined;
      }
    }
  }, [searchData]);

  const searchSuggestions = useCallback(
    async (suggestionQuery: string) => {
      if (!innerTube) {
        return [];
      }
      if (suggestionQuery.length === 0) {
        return [];
      }
      return await innerTube.getSearchSuggestions(suggestionQuery);
    },
    [innerTube],
  );

  const parsedData = useMemo(() => {
    return parseArrayHorizontalAndElement(searchResults);
  }, [searchResults]);

  return {
    search,
    query,
    searchResult: searchResults,
    parsedSearchResults: parsedData,
    fetchMore,
    searchSuggestions,
    loading,
    error,
  };
}
