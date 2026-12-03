import type { Feed, FeedItem } from "./types.ts";

/** Read a bounded, non-cycling snapshot of an adapter's Feed items. */
export async function feedItems(feed: Feed): Promise<FeedItem[]> {
  const items: FeedItem[] = [];
  const cursors = new Set<string>();
  let cursor: string | undefined;
  for (let pageNumber = 0; pageNumber < 100; pageNumber++) {
    const page = await feed.list(cursor);
    items.push(...page.items);
    if (!page.cursor) return items;
    if (cursors.has(page.cursor))
      throw new Error(`Feed ${feed.source} repeated a cursor`);
    cursors.add(page.cursor);
    cursor = page.cursor;
  }
  throw new Error(
    `Feed ${feed.source} exceeded 100 pages; snapshot incomplete`,
  );
}
