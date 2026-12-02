import { ForgejoHost } from "../host/forgejo-tea.ts";
import type { CommandRunner } from "../process/command.ts";
import { providerFeed, type FeedHost, type ProviderInput } from "./provider.ts";

type Config = Omit<ProviderInput, "host">;
/** Built-in Forgejo Feed; constructs its own provider-bound transport. */
export function createForgejoFeed(input: Config & { runner: CommandRunner }) {
  return providerFeed(
    "forgejo",
    input,
    new ForgejoHost({
      repoRoot: input.repoRoot,
      login: input.config.host.login,
      instance: input.instance,
      runner: input.runner,
    }),
  );
}
/** Internal adapter fixture; not exported from the package entry point. */
export function createForgejoFeedWithHost(input: Config & { host: FeedHost }) {
  return providerFeed("forgejo", input, input.host);
}
