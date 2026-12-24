import assert from "node:assert/strict";
import {readFileSync} from "node:fs";
import test from "node:test";
import {URL} from "node:url";

const source = path => readFileSync(new URL(path, import.meta.url), "utf8");

test("TV Menu dismisses only the replies modal and restores the comment", () => {
  const list = source("../src/ui/patterns/CommentList.tsx");

  assert.match(list, /<Modal[\s\S]*?onRequestClose=\{closeReplies\}/);
  assert.match(list, /onDismiss=\{restoreCommentFocus\}/);
  assert.match(list, /visible=\{Boolean\(replyParent\)\}/);
  assert.match(list, /focusReturnRef\.current\?\.requestTVFocus\(\)/);
  assert.match(list, /dismissRequestedRef\.current/);
  assert.match(list, /width: "36%"/);
});

test("reply arrow closes replies and X closes both layers after dismissal", () => {
  const screen = source("../src/components/video/tv/VideoSidePanelScreen.tsx");
  const list = source("../src/ui/patterns/CommentList.tsx");
  const panel = source("../src/components/video/tv/VideoSidePanel.tsx");

  assert.match(list, /icon=\{"arrow-back"\}[\s\S]*?onPress=\{onBack\}/);
  assert.match(list, /icon=\{"close"\}[\s\S]*?onPress=\{onClosePanel\}/);
  assert.match(list, /closePanelAfterRepliesRef\.current = true/);
  assert.match(list, /onDismiss=\{restoreCommentFocus\}/);
  assert.match(panel, /onClosePanel=\{onClose\}/);
  assert.match(screen, /onClose=\{\(\) => navigation\.goBack\(\)\}/);
  assert.doesNotMatch(screen, /usePreventRemove|BackHandler/);
});

test("panel cleanup clears only the data object owned by that screen", () => {
  const screen = source("../src/components/video/tv/VideoSidePanelScreen.tsx");
  const context = source("../src/context/VideoSidePanelContext.tsx");

  assert.match(screen, /if \(!data\) return;\s+return \(\) => clear\(data\)/);
  assert.match(context, /current !== expected \? current : undefined/);
});

test("opening the video info panel does not trigger the player blur pause", () => {
  const screen = source("../src/screens/VideoScreen.tsx");
  const blur = screen.match(
    /navigation\.addListener\("blur"[\s\S]*?\n  \}, \[navigation, route\.key\]\)/,
  )?.[0];

  assert.ok(blur, "expected the VideoScreen blur handler");
  assert.match(blur, /isVideoInfoPanelOverRoute\(state, route\.key\)/);
  assert.match(blur, /if \(!isVideoInfoPanelOverRoute/);
  assert.match(blur, /videoPlayerRef\.current\?\.pause\(\)/);
});

test("short reply lists fetch continuation pages until they can scroll", () => {
  const replies = source("../src/hooks/comments/useCommentReplies.ts");
  const list = source("../src/ui/patterns/CommentList.tsx");

  assert.match(replies, /hasMore: boolean/);
  assert.match(replies, /setHasMore\(Boolean\(firstPage\.has_continuation\)\)/);
  assert.match(list, /contentHeight > viewportHeight \+ 1/);
  assert.match(list, /autoPageCount\.current >= 3/);
  assert.match(list, /onEndReached\(\)/);
});
