export interface TVLiveChatMessage {
  id: string;
  author: string;
  text: string;
  kind: "text" | "paid" | "membership";
  amount?: string;
}

const MAX_MESSAGES = 5;

function nodeType(value: unknown): string | undefined {
  if (!value || typeof value !== "object") return undefined;
  const type = (value as {type?: unknown}).type;
  return typeof type === "string" ? type : undefined;
}

function plainText(value: unknown): string {
  if (typeof value === "string") return value.trim();
  if (!value || typeof value !== "object") return "";
  const stringify = (value as {toString?: unknown}).toString;
  if (typeof stringify !== "function") return "";
  const result = stringify.call(value);
  return typeof result === "string" && result !== "[object Object]"
    ? result.trim()
    : "";
}

function entryFromItem(value: unknown): TVLiveChatMessage | undefined {
  if (!value || typeof value !== "object") return undefined;
  const item = value as Record<string, any>;
  const type = nodeType(item);
  const author = typeof item.author?.name === "string" ? item.author.name : "";
  let text = "";
  let kind: TVLiveChatMessage["kind"];
  let amount: string | undefined;

  if (type === "LiveChatTextMessage") {
    kind = "text";
    text = plainText(item.message);
  } else if (type === "LiveChatPaidMessage") {
    kind = "paid";
    text = plainText(item.message);
    amount = plainText(item.purchase_amount);
  } else if (type === "LiveChatMembershipItem") {
    kind = "membership";
    text =
      plainText(item.message) ||
      plainText(item.header_primary_text) ||
      plainText(item.header_subtext);
  } else {
    return undefined;
  }

  if (!text && !amount) return undefined;
  const id = typeof item.id === "string" ? item.id : "";
  const timestamp = String(item.timestamp_usec ?? item.timestamp ?? "");
  return {
    id: id || `${kind}:${timestamp}:${author}:${text}:${amount ?? ""}`,
    author,
    text,
    kind,
    amount,
  };
}

function actionEntry(action: unknown): TVLiveChatMessage | undefined {
  if (nodeType(action) !== "AddChatItemAction") return undefined;
  return entryFromItem((action as {item?: unknown}).item);
}

export function countTVLiveChatMessageActions(
  actions: readonly unknown[],
): number {
  let count = 0;
  for (const action of actions) {
    const type = nodeType(action);
    if (type === "AddChatItemAction" && actionEntry(action)) count += 1;
    else if (type === "ReplayChatItemAction") {
      const nested = (action as {actions?: unknown}).actions;
      if (Array.isArray(nested)) count += countTVLiveChatMessageActions(nested);
    }
  }
  return count;
}

export function applyTVLiveChatActions(
  current: TVLiveChatMessage[],
  actions: readonly unknown[],
): TVLiveChatMessage[] {
  let next = current;
  for (const action of actions) {
    const type = nodeType(action);
    if (type === "AddChatItemAction") {
      const entry = actionEntry(action);
      if (entry && !next.some(item => item.id === entry.id)) {
        next = [...next, entry].slice(-MAX_MESSAGES);
      }
    } else if (type === "RemoveChatItemAction") {
      const id = (action as {target_item_id?: unknown}).target_item_id;
      if (typeof id === "string") next = next.filter(item => item.id !== id);
    } else if (type === "ReplaceChatItemAction") {
      const replace = action as {
        target_item_id?: unknown;
        replacement_item?: unknown;
      };
      const entry = entryFromItem(replace.replacement_item);
      if (typeof replace.target_item_id === "string") {
        next = next.filter(item => item.id !== replace.target_item_id);
      }
      if (entry) next = [...next, entry].slice(-MAX_MESSAGES);
    } else if (type === "ReplayChatItemAction") {
      const nested = (action as {actions?: unknown}).actions;
      if (Array.isArray(nested)) next = applyTVLiveChatActions(next, nested);
    }
  }
  return next;
}
