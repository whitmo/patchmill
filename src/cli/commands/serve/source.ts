import { loadConfig } from "../../../config/config.ts";
import { workMode } from "../../../config/work.ts";
import { feedItems } from "../../../feed/paging.ts";
import { runOneFeedItem } from "../../../kernel/feed/run.ts";
import { createFeedRuntime, feedProposalRoute } from "../run-once/feed.ts";
import { createHost } from "../../../host/factory.ts";
import { createKernelGit } from "../../../kernel/git.ts";
import type { CommandRunner } from "../../../process/command.ts";
import { createFileRunDataSource } from "../../../web/file-run-data.ts";
import { createSampleRunDataSource } from "../../../web/sample-data.ts";
import type { RunDataSource } from "../../../web/run-data.ts";
import { join } from "node:path";
import { probeIssueLock } from "../../../kernel/lock.ts";
import { consoleLockHeld } from "../../../console/console-lock.ts";
import { createSessionHub } from "../../../web/session/hub.ts";
import type { SessionHub } from "../../../web/session/types.ts";
import { createPresence, type Presence } from "../../../web/presence.ts";
import { createSessionLauncher } from "./session-launcher.ts";

export async function createServeSource(input: {
  sample: boolean;
  repoRoot: string;
  runner: CommandRunner;
  warn: (message: string) => void;
  createFeedRuntime?: typeof createFeedRuntime;
  runOneFeedItem?: typeof runOneFeedItem;
}): Promise<{
  source: RunDataSource;
  sessions?: SessionHub;
  presence?: Presence;
}> {
  // Sample data stays view only: it has no Session hub and no presence.
  if (input.sample) return { source: createSampleRunDataSource() };
  const config = await loadConfig(input.repoRoot);
  if (workMode(config) === "feed") {
    const runtime = await (input.createFeedRuntime ?? createFeedRuntime)(
      config,
      input.repoRoot,
      input.runner,
    );
    return {
      source: {
        async snapshot() {
          return {
            repository: { name: "Feed", url: "" },
            source: "live" as const,
            revision: "feed",
            syncedAt: null,
            sessions: false,
            issues: [],
            details: {},
          };
        },
        subscribe: () => () => {},
        feed: {
          list: () => feedItems(runtime.feed),
          get: (ref) => runtime.feed.get(ref),
          async run(ref, choices) {
            const item = await runtime.feed.get(ref);
            const route = await feedProposalRoute(runtime, item, choices);
            return (input.runOneFeedItem ?? runOneFeedItem)(ref, runtime, {
              route,
            });
          },
          release: (ref) => runtime.publication.releaseProposal(ref),
        },
      },
    };
  }
  const host = createHost(config, input.runner, input.repoRoot);
  const repository = await host.repository();
  const slug = `${repository.owner}/${repository.repo}`;
  const target = await host.getRepository({ ...repository, slug });
  if (!target) throw Error("Could not resolve the repository URL.");
  const pushSlug = await host.pushRepository();
  const [owner, repo] = pushSlug.split("/") as [string, string];
  const pushed =
    slug.toLowerCase() === pushSlug.toLowerCase()
      ? target
      : await host.getRepository({ owner, repo, slug: pushSlug });
  if (!pushed) throw Error("Could not resolve the push repository URL.");
  const baseBranch =
    config.git.baseBranch ??
    (await createKernelGit(
      input.runner,
      input.repoRoot,
    ).remoteDefaultBranch()) ??
    repository.defaultBranch;
  const { repoRoot, runner, warn } = input;
  const sessions = createSessionHub({
    launch: createSessionLauncher({ config, repoRoot, runner }),
    lockHeld: async (issue) =>
      (await probeIssueLock(
        join(repoRoot, config.paths.runsDir, `issue-${issue}`, "lock"),
      )) || (await consoleLockHeld(repoRoot, config.paths.runsDir, issue)),
    warn,
  });
  const source = createFileRunDataSource({
    ...input,
    config,
    sessions,
    host,
    now: () => new Date(),
    metadata: {
      repository: { name: slug, url: target.publicUrl },
      baseBranch,
      pushRepository: { slug: pushSlug, url: pushed.publicUrl },
    },
  });
  const presence = createPresence({
    clock: {
      after(ms, fn) {
        const timer = setTimeout(fn, ms);
        timer.unref();
        return () => clearTimeout(timer);
      },
    },
  });
  return { source, sessions, presence };
}
