import { GitHubHost } from "../host/github-gh.ts";
import type { CommandRunner } from "../process/command.ts";
import { providerFeed, type FeedHost, type ProviderInput } from "./provider.ts";

/** Built-in GitHub Feed. `host` is only an internal test transport. */
export function createGitHubFeed(
  input: ProviderInput & { runner?: CommandRunner },
) {
  const host = (input.host ??
    new GitHubHost({
      repoRoot: input.repoRoot,
      runner:
        input.runner ??
        (() => {
          throw new Error("A command runner is required");
        }),
    })) as FeedHost;
  return providerFeed("github", input, host);
}
