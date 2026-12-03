import { createHash } from "node:crypto";
import { feedKey, type FeedRef } from "../../feed/types.ts";

/** Branch and path component bound to the complete source/kind/id reference. */
export function feedRunName(ref: FeedRef): string {
  const slug = ref.id.replace(/[^a-zA-Z0-9_-]/g, "-").slice(0, 20) || "item";
  const hash = createHash("sha256")
    .update(feedKey(ref))
    .digest("hex")
    .slice(0, 16);
  return `feed-${ref.kind}-${slug}-${hash}`;
}
export function feedRunBranch(ref: FeedRef): string {
  return `agent/${feedRunName(ref)}`;
}
