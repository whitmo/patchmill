import { feedKey } from "./types.ts";
import type { Feed, FeedItem, FeedRef, FeedKind } from "./types.ts";

// A private registry permits nested composition without adding methods to Feed.
const registry = new WeakMap<Feed, ReadonlyMap<string, Feed>>();

export function bundleFeed(members: readonly Feed[]): Feed {
  const sources = new Map<string, Feed>();
  for (const member of members) {
    for (const [source, feed] of registry.get(member) ?? [
      [member.source, member] as const,
    ]) {
      if (sources.has(source))
        throw new Error(`Duplicate Feed source: ${source}`);
      sources.set(source, feed);
    }
  }
  if (sources.size === 0) throw new Error("A Feed bundle needs members");
  const source = `bundle:${JSON.stringify([...sources.keys()])}`;
  function origin(ref: FeedRef): Feed {
    const feed = sources.get(ref.source);
    if (!feed) throw new Error(`Unknown Feed source: ${ref.source}`);
    return feed;
  }
  function check(
    item: FeedItem,
    source: string,
    requested?: FeedRef,
  ): FeedItem {
    if (requested && feedKey(item.ref) !== feedKey(requested))
      throw new Error("Feed returned a different reference");
    if (item.ref.source !== source)
      throw new Error(`Feed returned a foreign source: ${item.ref.source}`);
    return item;
  }
  const bundle: Feed = {
    source,
    describe() {
      const read = new Set<FeedKind>();
      const write = new Map<FeedKind, number>();
      for (const feed of sources.values()) {
        for (const kind of feed.describe().read) read.add(kind);
        for (const kind of feed.describe().write)
          write.set(kind, (write.get(kind) ?? 0) + 1);
      }
      return {
        read: [...read],
        write: [...write]
          .filter(([, count]) => count === 1)
          .map(([kind]) => kind),
      };
    },
    async list(cursor) {
      let positions: Record<string, string> = {};
      if (cursor) {
        try {
          const parsed: unknown = JSON.parse(cursor);
          if (
            !parsed ||
            Array.isArray(parsed) ||
            typeof parsed !== "object" ||
            Object.values(parsed).some((value) => typeof value !== "string")
          )
            throw new Error("invalid cursor");
          positions = parsed as Record<string, string>;
        } catch {
          throw new Error("Invalid Feed bundle cursor");
        }
      }
      const items: FeedItem[] = [];
      const next: Record<string, string> = {};
      for (const [key, feed] of sources) {
        const page = await feed.list(positions[key]);
        items.push(...page.items.map((item) => check(item, key)));
        if (page.cursor) next[key] = page.cursor;
      }
      return {
        items,
        ...(Object.keys(next).length ? { cursor: JSON.stringify(next) } : {}),
      };
    },
    async get(ref) {
      const item = await origin(ref).get(ref);
      return check(item, ref.source, ref);
    },
    async update(ref, change) {
      const item = await origin(ref).update(ref, change);
      return check(item, ref.source, ref);
    },
    async create(input) {
      const candidates = [...sources.values()].filter((feed) =>
        feed.describe().write.includes(input.kind),
      );
      if (candidates.length !== 1)
        throw new Error(
          candidates.length
            ? `Ambiguous Feed ${input.kind} destination`
            : `Unsupported Feed ${input.kind} create`,
        );
      return check(await candidates[0]!.create(input), candidates[0]!.source);
    },
  };
  registry.set(bundle, sources);
  return bundle;
}

/** Recognize a direct or bundled source without broadening Feed.get's trust boundary. */
export function feedSource(feed: Feed, source: string): Feed | undefined {
  return (
    registry.get(feed)?.get(source) ??
    (feed.source === source ? feed : undefined)
  );
}
export function feedAcceptsSource(feed: Feed, source: string): boolean {
  return feedSource(feed, source) !== undefined;
}

/** Bundle output refs belong to members, never to the bundle itself. */
export function isBundleFeed(feed: Feed): boolean {
  return registry.has(feed);
}
