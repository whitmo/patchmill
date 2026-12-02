import type { PatchmillConfig } from "../config/config.ts";
import type { Feed, FeedKind, FeedRef } from "../feed/types.ts";

export type LoadedFeeds = {
  intake: Feed;
  destinations: ReadonlyMap<string, Feed>;
};
export function workMode(config: PatchmillConfig): "host" | "feed" {
  return config.work?.mode ?? "host";
}
export function proposalPolicy(
  config: PatchmillConfig,
  override?: "hold" | "auto",
): "hold" | "auto" {
  return (
    override ??
    (config.work?.mode === "feed" ? config.work.publish.proposal : "hold")
  );
}
export function selectFeedDestination(
  config: PatchmillConfig,
  feeds: LoadedFeeds,
  kind: FeedKind,
  options: { destination?: string; source?: FeedRef } = {},
): Feed {
  if (config.work?.mode !== "feed") throw new Error("Feed mode is not enabled");
  const target = options.destination ?? config.work.routes[kind];
  let selected: Feed | undefined;
  if (target === "source") {
    const source = options.source?.source;
    if (!source) throw new Error(`Feed ${kind} source reference is required`);
    selected = [...feeds.destinations.values(), feeds.intake].find(
      (feed) => feed.source === source,
    );
  } else if (target) {
    selected = feeds.destinations.get(target);
  } else {
    const candidates = [...feeds.destinations.values()].filter((feed) =>
      feed.describe().write.includes(kind),
    );
    if (candidates.length !== 1)
      throw new Error(
        candidates.length
          ? `Ambiguous Feed ${kind} destination`
          : `No Feed ${kind} destination`,
      );
    selected = candidates[0];
  }
  if (!selected)
    throw new Error(
      `Unknown Feed ${kind} destination: ${target ?? options.source?.source}`,
    );
  if (!selected.describe().write.includes(kind))
    throw new Error(
      `Feed ${kind} destination ${selected.source} cannot create ${kind}`,
    );
  return selected;
}
export function validateFeedRoutes(
  config: PatchmillConfig,
  feeds: LoadedFeeds,
): void {
  if (config.work?.mode !== "feed") return;
  const sources = new Set<string>();
  for (const feed of feeds.destinations.values()) {
    if (sources.has(feed.source))
      throw new Error(`Duplicate Feed source identity: ${feed.source}`);
    sources.add(feed.source);
  }
  for (const kind of ["request", "comment", "proposal"] as const) {
    const route = config.work.routes[kind];
    if (route === "source") continue;
    if (
      route ||
      [...feeds.destinations.values()].filter((feed) =>
        feed.describe().write.includes(kind),
      ).length > 1
    )
      selectFeedDestination(config, feeds, kind);
  }
}
