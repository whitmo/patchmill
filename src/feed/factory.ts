import { createRequire } from "node:module";
import { isAbsolute, resolve, join } from "node:path";
import type { Feed } from "./types.ts";
import type { PatchmillConfig } from "../config/config.ts";
import type { CommandRunner } from "../process/command.ts";
import { bundleFeed } from "./bundle.ts";
import { createGitHubFeed } from "./github.ts";
import { createForgejoFeed } from "./forgejo.ts";

/** Programmatic operator-selected plugin loading; never derived from issue content. */
export function loadFeed(input: {
  repoRoot: string;
  plugin: string;
  options: Record<string, string>;
  load?: (path: string) => unknown;
}): Feed {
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
    typeof (feed as Feed).source !== "string" ||
    !(feed as Feed).source.trim() ||
    !["describe", "list", "get", "create", "update"].every(
      (method) =>
        typeof (feed as unknown as Record<string, unknown>)[method] ===
        "function",
    )
  )
    throw new Error(`Feed plugin returned an invalid Feed: ${path}`);
  return feed as Feed;
}

export type FeedConfig =
  | { plugin: string; options?: Record<string, string> }
  | { plugin: "bundle"; members: readonly string[] };

/** Operator configuration is the sole source of plugin paths and destinations. */
export async function loadConfiguredFeed(
  config: PatchmillConfig & {
    work: { feeds: Record<string, FeedConfig>; intake: FeedConfig };
  },
  runner: CommandRunner,
  repoRoot: string,
): Promise<{ intake: Feed; destinations: ReadonlyMap<string, Feed> }> {
  const destinations = new Map<string, Feed>();
  const { feeds, intake } = config.work;
  async function named(
    name: string,
    visiting: ReadonlySet<string>,
  ): Promise<Feed> {
    if (visiting.has(name)) throw new Error(`Cyclic Feed bundle: ${name}`);
    const cached = destinations.get(name);
    if (cached) return cached;
    const spec = feeds[name];
    if (!spec) throw new Error(`Unknown Feed destination: ${name}`);
    const feed = await resolveSpec(spec, new Set([...visiting, name]));
    destinations.set(name, feed);
    return feed;
  }
  async function resolveSpec(
    spec: FeedConfig,
    visiting: ReadonlySet<string>,
  ): Promise<Feed> {
    if (spec.plugin === "bundle") {
      if (!("members" in spec)) throw new Error("Feed bundle requires members");
      return bundleFeed(
        await Promise.all(spec.members.map((name) => named(name, visiting))),
      );
    }
    const options = "options" in spec ? (spec.options ?? {}) : {};
    if (spec.plugin === "github" || spec.plugin === "forgejo") {
      const repository = options.repository;
      const instance =
        options.instance ??
        (spec.plugin === "github" ? "https://github.com" : undefined);
      if (!repository || !instance)
        throw new Error(`Feed ${spec.plugin} requires repository and instance`);
      const input = { repoRoot, repository, instance, config, runner };
      return spec.plugin === "github"
        ? createGitHubFeed(input)
        : createForgejoFeed(input);
    }
    return loadFeed({ repoRoot, plugin: spec.plugin, options });
  }
  for (const name of Object.keys(feeds)) await named(name, new Set());
  return { intake: await resolveSpec(intake, new Set()), destinations };
}
