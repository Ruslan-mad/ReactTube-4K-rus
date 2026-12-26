export type TvSearchMode = "editing" | "results";

export interface TvSearchState {
  mode: TvSearchMode;
  lastSubmit?: {text: string; time: number};
}

export type TvSearchAction =
  | {type: "edit"}
  | {type: "show-results"}
  | {type: "submit"; text: string; time: number};

export interface TvSearchTransition {
  state: TvSearchState;
  searchText?: string;
}

export function resolveSubmittedTvSearchText(
  eventText: string,
  currentText: string,
): string {
  return !eventText.trim() && currentText.trim() ? currentText : eventText;
}

export function createTvSearchState(query: string): TvSearchState {
  return {mode: query.trim() ? "results" : "editing"};
}

export function reduceTvSearchState(
  state: TvSearchState,
  action: TvSearchAction,
): TvSearchTransition {
  if (action.type === "edit") {
    return {state: {...state, mode: "editing"}};
  }
  if (action.type === "show-results") {
    return {state: {...state, mode: "results"}};
  }

  const duplicate =
    state.lastSubmit?.text === action.text &&
    action.time - state.lastSubmit.time < 1_000;
  return {
    state: {
      mode: "results",
      lastSubmit: duplicate
        ? state.lastSubmit
        : {text: action.text, time: action.time},
    },
    searchText: duplicate ? undefined : action.text,
  };
}
