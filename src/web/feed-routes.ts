import { parseFeedKey, type FeedItem, type FeedRef } from "../feed/types.ts";
import type { FeedRunOutcome } from "../kernel/feed/run.ts";

/** Separate, authenticated endpoints: no Feed ID is converted to an issue number. */
export type FeedWebSource = {
  list(): Promise<FeedItem[]>;
  get(ref: FeedRef): Promise<FeedItem>;
  run(
    ref: FeedRef,
    choices: { proposalFeed?: string; publish?: "hold" | "auto" },
  ): Promise<FeedRunOutcome>;
  release(ref: FeedRef): Promise<FeedItem>;
};
type FeedResponse = { status: number; body: unknown; allow?: string };
function invalid(message: string): FeedResponse {
  return {
    status: 400,
    body: { error: { code: "invalid_feed_request", message } },
  };
}
export async function serveFeedRoute(
  target: string,
  method: string,
  feed?: FeedWebSource,
): Promise<FeedResponse> {
  if (!feed)
    return {
      status: 404,
      body: {
        error: { code: "not_found", message: "Feed mode is not active." },
      },
    };
  const path = target.split("?", 1)[0]!;
  const match = /^\/api\/feed\/items(?:\/([^/]+)(?:\/(run|release))?)?$/.exec(
    path,
  );
  if (!match)
    return {
      status: 404,
      body: { error: { code: "not_found", message: "Unknown Feed route." } },
    };
  const key = match[1];
  const operation = match[2];
  let ref: FeedRef | undefined;
  if (key) {
    try {
      ref = parseFeedKey(decodeURIComponent(key));
    } catch {
      return invalid("Use an encoded Feed key: source, kind, and opaque ID.");
    }
  }
  const allowed = operation ? "POST" : "GET, HEAD";
  if (!(operation ? method === "POST" : method === "GET" || method === "HEAD"))
    return {
      status: 405,
      allow: allowed,
      body: {
        error: { code: "method_not_allowed", message: `Use ${allowed}.` },
      },
    };
  if (operation === "release")
    return { status: 200, body: await feed.release(ref!) };
  if (operation === "run") {
    const params = new URL(target, "http://localhost").searchParams;
    const names = params.getAll("proposal-feed");
    const publication = params.getAll("publish");
    if (
      names.length > 1 ||
      publication.length > 1 ||
      (names.length === 1 && !names[0]?.trim()) ||
      (publication.length === 1 &&
        publication[0] !== "hold" &&
        publication[0] !== "auto")
    )
      return invalid("Use one proposal-feed name and publish=hold|auto.");
    return {
      status: 200,
      body: await feed.run(ref!, {
        ...(names.length ? { proposalFeed: names[0]! } : {}),
        ...(publication.length
          ? { publish: publication[0]! as "hold" | "auto" }
          : {}),
      }),
    };
  }
  return { status: 200, body: ref ? await feed.get(ref) : await feed.list() };
}
