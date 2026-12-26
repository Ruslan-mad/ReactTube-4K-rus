import {RouteProp, useNavigation, useRoute} from "@react-navigation/native";
import {NativeStackNavigationProp} from "@react-navigation/native-stack";
import React, {
  useCallback,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
} from "react";
import {Platform, StyleSheet, View} from "react-native";
import {SearchBarCommands} from "react-native-screens";

import {SearchBarSuggestions} from "@/components/search/SearchBarSuggestions";
import {SearchResultFeed} from "@/components/search/SearchResultFeed";
import {SearchBarScreen} from "@/components/search/tv/SearchBarScreen";
import useSearchScreen from "@/hooks/useSearchScreen";
import {useTranslation} from "@/localization";
import {RootStackParamList} from "@/navigation/RootStackNavigator";
import {useAppTheme} from "@/ui/theme";
import Logger from "@/utils/Logger";

const LOGGER = Logger.extend("SEARCH_SCREEN");

export default function SearchScreen() {
  const {
    search,
    query,
    fetchMore,
    searchSuggestions,
    parsedSearchResults,
    loading,
    error,
  } = useSearchScreen();
  const [searchText, setSearchText] = useState("");
  const [hints, setHints] = useState<string[]>([]);
  const {t} = useTranslation();
  const {theme} = useAppTheme();

  const navigation =
    useNavigation<NativeStackNavigationProp<RootStackParamList>>();

  const performSearch = useCallback(
    (text?: string) => {
      const nextQuery = text ?? searchText;
      search(nextQuery).catch(LOGGER.warn);

      if (text !== undefined) {
        setSearchText(text);
      }
    },
    [search, searchText],
  );

  // Phone device specific state
  const [searchBarOpen, setSearchBarOpen] = useState(false);
  const searchBarRef = useRef<SearchBarCommands>(undefined);

  useEffect(() => {
    if (searchText.trim().length < 1) {
      setHints([]);
      return;
    }

    // Responses can arrive out of order while typing, so only the one for the
    // current text may update the hints.
    let current = true;
    searchSuggestions(searchText)
      .then(nextHints => {
        if (current) {
          setHints(nextHints);
        }
      })
      .catch(LOGGER.warn);

    return () => {
      current = false;
    };
  }, [searchSuggestions, searchText]);

  // Kept in a ref so re-registering the native search bar on every keystroke
  // cannot drop its focus mid-input.
  const performSearchRef = useRef(performSearch);
  performSearchRef.current = performSearch;

  // Set when another part of the app opens the search, e.g. Siri.
  const initialQuery =
    useRoute<RouteProp<RootStackParamList, "Search">>().params?.initialQuery;
  useEffect(() => {
    if (!initialQuery) {
      return;
    }
    performSearchRef.current(initialQuery);

    // On a freshly opened screen the native search bar in the header mounts
    // after this effect, so the text is applied once its ref is there.
    let timer: ReturnType<typeof setTimeout> | undefined;
    const applyText = (attemptsLeft: number) => {
      if (searchBarRef.current) {
        searchBarRef.current.setText(initialQuery);
      } else if (attemptsLeft > 0) {
        timer = setTimeout(() => applyText(attemptsLeft - 1), 50);
      }
    };
    applyText(20);

    return () => clearTimeout(timer);
  }, [initialQuery]);

  useLayoutEffect(() => {
    if (Platform.isTV) {
      return;
    }

    navigation.setOptions({
      headerSearchBarOptions: {
        placeholder: t("search.placeholder"),
        onChangeText: event => setSearchText(event.nativeEvent.text),
        onSearchButtonPress: event => {
          // Android keeps the bar focused after submitting, and a focused bar
          // shows the suggestions instead of the results.
          searchBarRef.current?.blur();
          setSearchBarOpen(false);
          performSearchRef.current(event.nativeEvent.text);
        },
        textColor: theme.colors.textPrimary,
        headerIconColor: theme.colors.textPrimary,
        hintTextColor: theme.colors.textSecondary,
        hideWhenScrolling: false,
        // @ts-ignore
        ref: searchBarRef,
        onOpen: () => setSearchBarOpen(true),
        onFocus: () => setSearchBarOpen(true),
        onClose: () => setSearchBarOpen(false),
        onBlur: () => setSearchBarOpen(false),
      },
    });
  }, [navigation, t, theme]);

  if (Platform.isTV) {
    return (
      <SearchBarScreen
        error={error}
        fetchMore={fetchMore}
        hints={hints}
        items={parsedSearchResults}
        loading={loading}
        performSearch={performSearch}
        query={query}
        searchText={searchText}
        onSearchTextChange={setSearchText}
      />
    );
  }

  if (searchBarOpen) {
    return (
      <SearchBarSuggestions
        suggestions={hints}
        onSuggestionClick={text => {
          searchBarRef.current?.setText(text);
          searchBarRef.current?.blur();
          performSearch(text);
        }}
      />
    );
  }

  return (
    <View
      style={[
        styles.container,
        // The native search bar overlays the list on iOS.
        Platform.OS === "ios" ? {paddingTop: 100} : undefined,
      ]}>
      <SearchResultFeed
        error={error}
        fetchMore={fetchMore}
        items={parsedSearchResults}
        loading={loading}
        query={query}
      />
    </View>
  );
}

const styles = StyleSheet.create({
  container: {
    flex: 1,
  },
});
