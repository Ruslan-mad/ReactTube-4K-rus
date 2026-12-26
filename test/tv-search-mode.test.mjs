import assert from "node:assert/strict";
import {readFileSync} from "node:fs";
import test from "node:test";
import {URL} from "node:url";

import {
  createTvSearchState,
  reduceTvSearchState,
  resolveSubmittedTvSearchText,
} from "../src/components/search/tv/tvSearchModel.ts";

test("TV search opens editing for a new query and results for a restored query", () => {
  assert.equal(createTvSearchState("").mode, "editing");
  assert.equal(createTvSearchState("space news").mode, "results");
});

test("submit and edit-ended produce one immediate search and show full results", () => {
  const first = reduceTvSearchState(createTvSearchState(""), {
    type: "submit",
    text: "space news",
    time: 100,
  });
  const editEnded = reduceTvSearchState(first.state, {
    type: "submit",
    text: "space news",
    time: 120,
  });

  assert.equal(first.state.mode, "results");
  assert.equal(first.searchText, "space news");
  assert.equal(editEnded.searchText, undefined);
  assert.equal(editEnded.state.mode, "results");

  const component = readFileSync(
    new URL("../src/components/search/tv/SearchBarScreen.tsx", import.meta.url),
    "utf8",
  );
  assert.match(component, /if \(!editing\)[\s\S]*?<SearchResultFeed/);
  assert.doesNotMatch(
    component,
    /<RnNativeSearchBarView[\s\S]*?<\/RnNativeSearchBarView>[\s\S]*?<SearchResultFeed/,
  );
  assert.match(component, /text=\{searchText\}/);
  assert.match(component, /if \(!isFocused \|\| shouldDeferSearchFocus\)/);
  assert.match(component, /style=\{\{flex: 1, minWidth: 0\}\}/);
  assert.equal(resolveSubmittedTvSearchText("", "space news"), "space news");
  assert.equal(resolveSubmittedTvSearchText("", ""), "");
});

test("editing restores the submitted text and a new submit searches again", () => {
  const submitted = reduceTvSearchState(createTvSearchState(""), {
    type: "submit",
    text: "space news",
    time: 100,
  });
  const edit = reduceTvSearchState(submitted.state, {type: "edit"});
  const newSubmit = reduceTvSearchState(edit.state, {
    type: "submit",
    text: "space news tonight",
    time: 150,
  });

  assert.equal(edit.state.mode, "editing");
  assert.equal(newSubmit.state.mode, "results");
  assert.equal(newSubmit.searchText, "space news tonight");
});
