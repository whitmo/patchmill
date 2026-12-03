import { createRequire } from "node:module";
import { resolve } from "node:path";
import type { PatchmillConfig } from "../config/config.ts";
import type { CommandRunner } from "../process/command.ts";
import { GitHubHost } from "./github-gh.ts";
import { ForgejoHost } from "./forgejo-tea.ts";
import type { Host, HostProviderId, RepositorySetupHost } from "./types.ts";

export function createHost(
  config: PatchmillConfig,
  runner: CommandRunner,
  repoRoot: string,
): Host & RepositorySetupHost {
  const host = createHostForProvider(
    config.host.provider,
    config.host.login,
    runner,
    repoRoot,
  );
  if (config.host.plugin === undefined) return host;
  const pluginPath = resolve(repoRoot, config.host.plugin);
  const plugin: unknown = createRequire(import.meta.url)(pluginPath);
  if (typeof plugin !== "function")
    throw new Error(
      `Host plugin must export a factory function: ${pluginPath}`,
    );
  const result: unknown = plugin({
    host,
    runner,
    repoRoot,
    options: config.host.pluginOptions ?? {},
  });
  if (
    result === null ||
    typeof result !== "object" ||
    typeof (result as Host).viewIssue !== "function"
  )
    throw new Error(`Host plugin did not return a host: ${pluginPath}`);
  return result as Host & RepositorySetupHost;
}

export function createHostForProvider(
  provider: HostProviderId,
  login: string,
  runner: CommandRunner,
  repoRoot: string,
): Host & RepositorySetupHost {
  if (provider === "github-gh") return new GitHubHost({ runner, repoRoot });
  return new ForgejoHost({ runner, repoRoot, login });
}
