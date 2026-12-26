import {useIsFocused} from "@react-navigation/native";
import React, {useCallback, useEffect, useReducer, useRef} from "react";
import {StyleSheet, TVEventControl, View} from "react-native";
import {
  RnNativeSearchBarView,
  type RnNativeSearchBarViewRef,
} from "rn-native-search-bar";

import {
  createTvSearchState,
  reduceTvSearchState,
  resolveSubmittedTvSearchText,
} from "./tvSearchModel";

import {SearchResultFeed} from "@/components/search/SearchResultFeed";
import {useTranslation} from "@/localization";
import {useDrawerContext} from "@/navigation/DrawerContext";
import {AppButton, AppText} from "@/ui/components";
import type {FeedItem} from "@/ui/patterns";
import {useAppTheme} from "@/ui/theme";

interface SearchBarScreenProps {
  items: FeedItem[];
  hints: string[];
  query: string;
  searchText: string;
  loading: boolean;
  error: unknown;
  performSearch(text: string): void;
  onSearchTextChange(text: string): void;
  fetchMore(): Promise<unknown>;
}

export function SearchBarScreen({
  hints,
  items,
  query,
  searchText,
  loading,
  error,
  performSearch,
  onSearchTextChange,
  fetchMore,
}: SearchBarScreenProps) {
  const {t} = useTranslation();
  const {theme} = useAppTheme();
  const isFocused = useIsFocused();
  const {shouldDeferSearchFocus} = useDrawerContext();
  const [searchState, dispatch] = useReducer(
    (
      state: ReturnType<typeof createTvSearchState>,
      action: Parameters<typeof reduceTvSearchState>[1],
    ) => reduceTvSearchState(state, action).state,
    query,
    createTvSearchState,
  );
  const searchStateRef = useRef(searchState);
  const seenQuery = useRef(query);
  const searchBarRef = useRef<RnNativeSearchBarViewRef>(null);
  const editing = searchState.mode === "editing";

  const transitionState = useCallback(
    (action: Parameters<typeof reduceTvSearchState>[1]) => {
      const transition = reduceTvSearchState(searchStateRef.current, action);
      searchStateRef.current = transition.state;
      dispatch(action);
      return transition;
    },
    [],
  );

  useEffect(() => {
    if (!isFocused) return;
    TVEventControl.disableGestureHandlersCancelTouches();
    return () => TVEventControl.enableGestureHandlersCancelTouches();
  }, [isFocused]);

  useEffect(() => {
    if (seenQuery.current === query) return;
    seenQuery.current = query;
    if (query.trim()) transitionState({type: "show-results"});
  }, [query, transitionState]);

  useEffect(() => {
    if (!editing || !isFocused || shouldDeferSearchFocus) return;
    searchBarRef.current?.focus().catch(() => {});
  }, [editing, isFocused, shouldDeferSearchFocus]);

  const submit = useCallback(
    (text: string) => {
      const effectiveText = resolveSubmittedTvSearchText(text, searchText);
      onSearchTextChange(effectiveText);
      const action = {
        type: "submit",
        text: effectiveText,
        time: Date.now(),
      } as const;
      const transition = transitionState(action);
      if (transition.searchText !== undefined)
        performSearch(transition.searchText);
    },
    [onSearchTextChange, performSearch, searchText, transitionState],
  );

  if (!editing) {
    return (
      <View style={styles.results}>
        <View
          style={[
            styles.resultsHeader,
            {
              backgroundColor: theme.colors.surface,
              paddingHorizontal: theme.spacing.xl,
              paddingVertical: theme.spacing.md,
            },
          ]}>
          <AppText
            numberOfLines={1}
            style={{flex: 1, minWidth: 0}}
            variant={"titleSmall"}>
            {query || t("search.placeholder")}
          </AppText>
          <AppButton
            label={t("search.placeholder")}
            onPress={() => transitionState({type: "edit"})}
            variant={"secondary"}
          />
        </View>
        <SearchResultFeed
          error={error}
          fetchMore={fetchMore}
          items={items}
          loading={loading}
          query={query}
        />
      </View>
    );
  }

  return (
    <View style={styles.container}>
      <RnNativeSearchBarView
        ref={searchBarRef}
        style={[styles.searchBar, {backgroundColor: theme.colors.surface}]}
        placeholder={t("search.placeholder")}
        searchHints={hints}
        text={searchText}
        onSearchTextChanged={event => {
          onSearchTextChange(event.nativeEvent.text);
        }}
        onSearchButtonClicked={event => submit(event.nativeEvent.text)}
        onSearchTextEditEndedEvent={event => {
          if (!isFocused || shouldDeferSearchFocus) {
            transitionState({type: "show-results"});
            return;
          }
          submit(event.nativeEvent.text);
        }}>
        <View style={styles.editAction}>
          <AppButton
            label={t("search.placeholder")}
            onPress={() => submit(searchText)}
            variant={"secondary"}
          />
        </View>
      </RnNativeSearchBarView>
    </View>
  );
}

const styles = StyleSheet.create({
  container: {
    flex: 1,
  },
  editAction: {
    alignItems: "flex-start",
    paddingHorizontal: 48,
    paddingTop: 24,
  },
  results: {
    flex: 1,
    width: "100%",
  },
  resultsHeader: {
    alignItems: "center",
    flexDirection: "row",
    gap: 24,
    justifyContent: "space-between",
    width: "100%",
  },
  searchBar: {
    flex: 1,
    width: "100%",
  },
});
