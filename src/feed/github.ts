import { GitHubHost } from "../host/github-gh.ts";
import type { CommandRunner } from "../process/command.ts";
import { providerFeed, type FeedHost, type ProviderInput } from "./provider.ts";

type Config = Omit<ProviderInput, "host">;
/** Built-in GitHub Feed; constructs its own provider-bound transport. */
export function createGitHubFeed(input: Config & { runner: CommandRunner }) {
  return providerFeed(
    "github",
    input,
    new GitHubHost({ repoRoot: input.repoRoot, runner: input.runner }),
  );
}
/** Internal adapter fixture; not exported from the package entry point. */
export function createGitHubFeedWithHost(input: Config & { host: FeedHost }) {
  return providerFeed("github", input, input.host);
}
