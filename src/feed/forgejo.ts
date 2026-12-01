import { ForgejoHost } from "../host/forgejo-tea.ts";
import type { CommandRunner } from "../process/command.ts";
import { providerFeed, type FeedHost, type ProviderInput } from "./provider.ts";

/** Built-in Forgejo Feed. `host` is only an internal test transport. */
export function createForgejoFeed(
  input: ProviderInput & { runner?: CommandRunner },
) {
  const host = (input.host ??
    new ForgejoHost({
      repoRoot: input.repoRoot,
      login: input.config.host.login,
      runner:
        input.runner ??
        (() => {
          throw new Error("A command runner is required");
        }),
    })) as FeedHost;
  return providerFeed("forgejo", input, host);
}
