import { createRequire } from "node:module";
import { isAbsolute, resolve, join } from "node:path";
import type { LegacyFeed } from "./types.ts";

/** Programmatic operator-selected plugin loading; never derived from issue content. */
export function loadFeed(input: {
  repoRoot: string;
  plugin: string;
  options: Record<string, string>;
  load?: (path: string) => unknown;
}): LegacyFeed {
  if (!input.plugin.trim()) throw new Error("Feed plugin path is empty");
  const require = createRequire(join(resolve(input.repoRoot), "package.json"));
  const path =
    input.plugin.startsWith(".") || isAbsolute(input.plugin)
      ? resolve(input.repoRoot, input.plugin)
      : input.plugin;
  let exported: unknown;
  try {
    exported = (input.load ?? require)(path);
  } catch (error) {
    throw new Error(`Cannot load Feed plugin ${path}: ${String(error)}`, {
      cause: error,
    });
  }
  const factory =
    typeof exported === "function"
      ? exported
      : exported && typeof exported === "object" && "default" in exported
        ? exported.default
        : undefined;
  if (typeof factory !== "function")
    throw new Error(`Feed plugin must export a factory: ${path}`);
  let feed: unknown;
  try {
    feed = factory({ repoRoot: input.repoRoot, options: input.options });
  } catch (error) {
    throw new Error(`Feed plugin ${path} failed: ${String(error)}`, {
      cause: error,
    });
  }
  if (
    !feed ||
    typeof feed !== "object" ||
    typeof (feed as LegacyFeed).source !== "string" ||
    !(feed as LegacyFeed).source.trim() ||
    ![
      "listWorkItems",
      "getWorkItem",
      "getProposal",
      "addReply",
      "setStatus",
      "updateProposalBody",
    ].every(
      (method) =>
        typeof (feed as unknown as Record<string, unknown>)[method] ===
        "function",
    )
  )
    throw new Error(`Feed plugin returned an invalid Feed: ${path}`);
  return feed as LegacyFeed;
}
