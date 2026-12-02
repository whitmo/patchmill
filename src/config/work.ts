import type { FeedConfig } from "../feed/factory.ts";
import type { FeedKind } from "../feed/types.ts";

export type WorkConfig =
  | { mode: "host" }
  | {
      mode: "feed";
      feeds: Record<string, FeedConfig>;
      intake: FeedConfig;
      routes: Partial<Record<FeedKind, string>>;
      publish: { proposal: "hold" | "auto" };
    };

function object(value: unknown, path: string): Record<string, unknown> {
  if (!value || typeof value !== "object" || Array.isArray(value))
    throw new Error(`Expected object for ${path}`);
  return value as Record<string, unknown>;
}
function only(
  value: Record<string, unknown>,
  allowed: readonly string[],
  path: string,
) {
  for (const key of Object.keys(value)) {
    if (!allowed.includes(key) || key.includes("."))
      throw new Error(`Unknown config key: ${path}.${key}`);
  }
}
function spec(value: unknown, path: string): FeedConfig {
  const input = object(value, path);
  if (typeof input.plugin !== "string" || !input.plugin.trim())
    throw new Error(`Invalid ${path}.plugin`);
  if (input.plugin === "bundle") {
    only(input, ["plugin", "members"], path);
    if (
      !Array.isArray(input.members) ||
      !input.members.length ||
      !input.members.every(
        (member) => typeof member === "string" && member.trim(),
      )
    )
      throw new Error(`Invalid ${path}.members`);
    return { plugin: "bundle", members: input.members as string[] };
  }
  only(input, ["plugin", "options"], path);
  const options =
    input.options === undefined ? {} : object(input.options, `${path}.options`);
  if (Object.values(options).some((option) => typeof option !== "string"))
    throw new Error(`Invalid ${path}.options: values must be strings`);
  return { plugin: input.plugin, options: options as Record<string, string> };
}

export function parseWork(value: unknown): WorkConfig {
  const input = object(value, "work");
  const mode = input.mode ?? "host";
  if (mode === "host") {
    only(input, ["mode"], "work");
    return { mode: "host" };
  }
  if (mode !== "feed") throw new Error("Invalid value for work.mode");
  only(input, ["mode", "feeds", "intake", "routes", "publish"], "work");
  const rawFeeds = object(input.feeds, "work.feeds");
  const feeds: Record<string, FeedConfig> = {};
  for (const [name, value] of Object.entries(rawFeeds)) {
    if (!name.trim() || name === "source" || name.includes("."))
      throw new Error(`Invalid work.feeds destination: ${name}`);
    feeds[name] = spec(value, `work.feeds.${name}`);
  }
  if (!Object.keys(feeds).length)
    throw new Error("work.feeds needs a destination");
  const intake = spec(input.intake, "work.intake");
  const rawRoutes =
    input.routes === undefined ? {} : object(input.routes, "work.routes");
  only(rawRoutes, ["request", "comment", "proposal"], "work.routes");
  const routes: Partial<Record<FeedKind, string>> = {};
  for (const [kind, destination] of Object.entries(rawRoutes)) {
    if (
      typeof destination !== "string" ||
      (destination !== "source" && !(destination in feeds))
    )
      throw new Error(`Unknown Feed destination for work.routes.${kind}`);
    routes[kind as FeedKind] = destination;
  }
  const rawPublish =
    input.publish === undefined ? {} : object(input.publish, "work.publish");
  only(rawPublish, ["proposal"], "work.publish");
  const policy = rawPublish.proposal ?? "hold";
  if (policy !== "hold" && policy !== "auto")
    throw new Error("Invalid work.publish.proposal");
  return { mode: "feed", feeds, intake, routes, publish: { proposal: policy } };
}

/** Missing work config is the supported legacy Host mode. */
export function workMode(config: { work?: WorkConfig }): "host" | "feed" {
  return config.work?.mode ?? "host";
}
