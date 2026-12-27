import assert from "node:assert/strict";
import test from "node:test";

import {
  applyTVLiveChatActions,
  countTVLiveChatMessageActions,
} from "../src/utils/TVLiveChatModel.ts";

function add(id, author, text) {
  return {
    type: "AddChatItemAction",
    item: {
      type: "LiveChatTextMessage",
      id,
      author: {name: author},
      message: {toString: () => text},
    },
  };
}

test("TV live chat keeps only the five newest unique public messages", () => {
  const actions = [
    add("1", "viewer 1", "first"),
    add("2", "viewer 2", "second"),
    add("3", "viewer 3", "third"),
    add("4", "viewer 4", "fourth"),
    add("5", "viewer 5", "fifth"),
    add("6", "viewer 6", "sixth"),
    add("6", "viewer 6", "sixth"),
  ];
  const messages = applyTVLiveChatActions([], actions);

  assert.deepEqual(
    messages.map(message => message.id),
    ["2", "3", "4", "5", "6"],
  );
  assert.equal(countTVLiveChatMessageActions(actions), 7);
});

test("TV live chat applies remove and replacement actions", () => {
  const messages = applyTVLiveChatActions(
    [],
    [add("1", "viewer 1", "first"), add("2", "viewer 2", "second")],
  );
  const next = applyTVLiveChatActions(messages, [
    {type: "RemoveChatItemAction", target_item_id: "1"},
    {
      type: "ReplaceChatItemAction",
      target_item_id: "2",
      replacement_item: {
        type: "LiveChatPaidMessage",
        id: "2b",
        author: {name: "viewer 2"},
        message: {toString: () => "paid message"},
        purchase_amount: "$5",
      },
    },
  ]);

  assert.deepEqual(next, [
    {
      id: "2b",
      author: "viewer 2",
      text: "paid message",
      kind: "paid",
      amount: "$5",
    },
  ]);
});

test("unsupported live chat actions do not create visible messages", () => {
  assert.deepEqual(
    applyTVLiveChatActions(
      [],
      [
        {type: "AddLiveChatTickerItemAction"},
        {type: "MarkChatItemAsDeletedAction"},
      ],
    ),
    [],
  );
});
