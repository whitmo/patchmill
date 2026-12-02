import type { FeedItem } from "../../feed/types.ts";

export type FeedTriageDeps = {
  /** An explicit operator or triage-agent decision; never implicit for comments. */
  decide?: (item: FeedItem, context: FeedItem[]) => Promise<"act" | "defer">;
};
export async function triageFeedItem(
  item: FeedItem,
  context: FeedItem[],
  deps: FeedTriageDeps,
): Promise<"act" | "defer"> {
  if (deps.decide) return deps.decide(item, context);
  return item.kind === "request" &&
    item.state === "open" &&
    item.status === "ready"
    ? "act"
    : "defer";
}
