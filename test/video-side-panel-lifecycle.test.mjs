import {
  CommonActions,
  StackActions,
  StackRouter,
} from "@react-navigation/routers";
import assert from "node:assert/strict";
import {readFileSync} from "node:fs";
import test from "node:test";
import {URL} from "node:url";

import {createCommentReplyRequestGate} from "../src/hooks/comments/commentReplyRequestGate.ts";
import {
  createCommentReplySelection,
  shouldLoadCommentRepliesPage,
  shouldShowCommentRepliesLoading,
} from "../src/ui/patterns/commentRepliesNavigation.ts";
import {
  isVideoInfoPanelOverRoute,
  shouldPauseForNavigation,
  shouldPauseShortPlayer,
} from "../src/utils/navigation/videoInfoPlayback.ts";

const source = path => readFileSync(new URL(path, import.meta.url), "utf8");

function videoStack() {
  const options = {
    routeNames: ["VideoScreen", "VideoPlayerInfo", "VideoCommentReplies"],
    routeParamList: {},
    routeGetIdList: {},
  };
  const router = StackRouter({initialRouteName: "VideoScreen"});
  let state = router.getInitialState(options);
  return {
    active: () => state.routes[state.index],
    dispatch(action) {
      const next = router.getStateForAction(state, action, options);
      assert.ok(next, "the stack must handle the action");
      state = next;
      return state;
    },
  };
}

test("native Menu and JS Back pop exactly one level across repeated panel opens", () => {
  const stack = videoStack();
  const video = stack.active();
  const selection = createCommentReplySelection();
  for (let i = 0; i < 10; i++) {
    stack.dispatch(CommonActions.navigate("VideoPlayerInfo"));
    const panel = stack.active();
    const parent = {id: "comment-" + i, thread: {getReplies() {}}};
    const sessionKey = selection.select(parent);
    const replies = stack.dispatch(
      CommonActions.navigate("VideoCommentReplies", {
        sessionKey,
        panelKey: panel.key,
      }),
    );
    assert.equal(selection.read(stack.active().params.sessionKey), parent);
    const overPlayer = isVideoInfoPanelOverRoute(replies, video.key);
    assert.equal(overPlayer, true);
    assert.equal(shouldPauseForNavigation(false, overPlayer), false);
    assert.equal(
      shouldPauseShortPlayer({
        isActive: true,
        manuallyPaused: false,
        isFocused: false,
        isVideoInfoPanelOpen: overPlayer,
      }),
      false,
    );
    assert.equal(
      shouldPauseShortPlayer({
        isActive: true,
        manuallyPaused: true,
        isFocused: false,
        isVideoInfoPanelOpen: overPlayer,
      }),
      true,
    );
    const back =
      i % 2 === 0
        ? {
            ...StackActions.pop(1),
            source: stack.active().key,
            target: replies.key,
          }
        : CommonActions.goBack();
    const list = stack.dispatch(back);
    assert.equal(stack.active().key, panel.key);
    assert.equal(isVideoInfoPanelOverRoute(list, video.key), true);
    selection.release(sessionKey);
    stack.dispatch(CommonActions.goBack());
    assert.equal(stack.active().key, video.key);
  }
});

test("replies use a separate transparent native route with no competing back interceptors", () => {
  const screen = source("../src/components/video/tv/VideoSidePanelScreen.tsx");
  const list = source("../src/ui/patterns/CommentList.tsx");
  const routes = source("../src/navigation/RootStackNavigator.tsx");
  assert.match(
    routes,
    /name=\{"VideoCommentReplies"\}[\s\S]*?component=\{VideoCommentRepliesScreen\}[\s\S]*?presentation: "transparentModal"/,
  );
  assert.doesNotMatch(
    screen + list,
    /usePreventRemove|BackHandler\.addEventListener|<Modal/,
  );
  assert.match(screen, /focusReturnRef\.current = control/);
  assert.match(
    screen,
    /useFocusEffect[\s\S]*?focusReturnRef\.current\?\.requestTVFocus\(\)/,
  );
  assert.match(screen, /cancelAnimationFrame\(frame\)/);
  assert.match(
    source("../src/components/video/tv/VideoSidePanel.tsx"),
    /width: "36%"/,
  );
});

test("the reply arrow goes back once and X removes both related screens", () => {
  const screen = source("../src/components/video/tv/VideoSidePanelScreen.tsx");
  const list = source("../src/ui/patterns/CommentList.tsx");
  assert.match(list, /icon=\{"arrow-back"\}[\s\S]*?onPress=\{onBack\}/);
  assert.match(list, /icon=\{"close"\}[\s\S]*?onPress=\{onClosePanel\}/);
  assert.match(screen, /onBack=\{[\s\S]*?navigation\.goBack\(\)/);
  assert.match(screen, /navigation\.pop\([\s\S]*?=== panelKey \? 2 : 1/);
  const stack = videoStack();
  const video = stack.active();
  stack.dispatch(CommonActions.navigate("VideoPlayerInfo"));
  stack.dispatch(
    CommonActions.navigate("VideoCommentReplies", {
      panelKey: stack.active().key,
      sessionKey: 1,
    }),
  );
  stack.dispatch(StackActions.pop(2));
  assert.equal(stack.active().key, video.key);
});

test("a previous route cannot release the thread of a newer reply session", () => {
  const selection = createCommentReplySelection();
  const first = selection.select({id: "old"});
  const next = selection.select({id: "new"});
  selection.release(first);
  assert.equal(selection.read(first), undefined);
  assert.equal(selection.read(next).id, "new");
  selection.release(next);
  assert.equal(selection.read(next), undefined);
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
  assert.match(list, /shouldLoadCommentRepliesPage/);
  assert.match(list, /onEndReached\(\)/);

  const pageState = {
    loading: false,
    loadingMore: false,
    hasMore: true,
    hasError: false,
    contentHeight: 0,
    viewportHeight: 500,
    loadedPageCount: 0,
    maxAutomaticPages: 3,
  };
  assert.equal(shouldLoadCommentRepliesPage(pageState), true);
  assert.equal(
    shouldLoadCommentRepliesPage({...pageState, loadedPageCount: 3}),
    false,
  );
  assert.equal(
    shouldLoadCommentRepliesPage({...pageState, contentHeight: 600}),
    false,
  );
  assert.equal(
    shouldShowCommentRepliesLoading({
      loading: false,
      loadingMore: false,
      hasMore: true,
      commentCount: 0,
      automaticPageLimitReached: true,
      hasError: false,
    }),
    false,
  );
  assert.equal(
    shouldShowCommentRepliesLoading({
      loading: false,
      loadingMore: true,
      hasMore: true,
      commentCount: 0,
      automaticPageLimitReached: true,
      hasError: false,
    }),
    true,
  );
  assert.equal(
    shouldShowCommentRepliesLoading({
      loading: false,
      loadingMore: true,
      hasMore: true,
      commentCount: 0,
      automaticPageLimitReached: false,
      hasError: true,
    }),
    false,
  );
  assert.equal(
    shouldShowCommentRepliesLoading({
      loading: false,
      loadingMore: true,
      hasMore: true,
      commentCount: 3,
      automaticPageLimitReached: false,
      hasError: false,
    }),
    false,
  );
});

test("each reopened reply view starts empty while an older request settles", () => {
  const replies = source("../src/hooks/comments/useCommentReplies.ts");
  const screen = source("../src/components/video/tv/VideoSidePanelScreen.tsx");

  assert.match(replies, /state\.sessionKey !== sessionKey/);
  assert.match(replies, /if \(!active\) return/);
  assert.match(replies, /requestGateRef\.current\.isCurrent\(currentRequest\)/);
  assert.match(
    screen,
    /useCommentReplies\(\s*parent\?\.thread,\s*Boolean\(parent\),\s*sessionKey,?\s*\)/,
  );

  const gate = createCommentReplyRequestGate();
  const firstOpen = gate.start();
  gate.invalidate(firstOpen);
  const reopened = gate.start();
  assert.equal(gate.isCurrent(firstOpen), false);
  assert.equal(gate.isCurrent(reopened), true);
});

test("late video comment continuations cannot append into a new request", () => {
  const comments = source("../src/hooks/comments/useVideoComments.ts");

  assert.match(comments, /const currentRequest = \+\+requestId\.current/);
  assert.match(comments, /if \(currentRequest !== requestId\.current\)/);
  assert.match(comments, /setLoadingMore\(false\)/);
  assert.match(
    comments,
    /if \(active && requestId\.current === currentRequest\)/,
  );
});
