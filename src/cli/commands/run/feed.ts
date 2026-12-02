import { setTimeout as delay } from "node:timers/promises";
import type { PatchmillConfig } from "../../../config/config.ts";
import { feedItems } from "../../../feed/paging.ts";
import { feedKey } from "../../../feed/types.ts";
import { runOneFeedItem } from "../../../kernel/feed/run.ts";
import {
  acquireLifetimeLock,
  LifetimeLockHeldError,
} from "../../../kernel/runner/lifetime-lock.ts";
import { runRunnerShell } from "../../../kernel/runner/shell.ts";
import type { CommandRunner } from "../../../process/command.ts";
import type { CliOutput } from "../../output.ts";
import { createFeedRuntime, feedProposalRoute } from "../run-once/feed.ts";

export type FeedRunHooks = {
  createFeedRuntime: typeof createFeedRuntime;
  runOneFeedItem: typeof runOneFeedItem;
  acquireLifetimeLock: typeof acquireLifetimeLock;
  runRunnerShell: typeof runRunnerShell;
};

export async function runFeedContinuous(
  config: PatchmillConfig,
  repoRoot: string,
  runner: CommandRunner,
  output: CliOutput,
  choices: { proposalFeed?: string; publish?: "hold" | "auto" },
  signal: AbortSignal,
  onSignal: () => void,
  hooks: FeedRunHooks,
): Promise<number> {
  const runtime = await hooks.createFeedRuntime(config, repoRoot, runner);
  let lock;
  try {
    lock = await hooks.acquireLifetimeLock({
      repoRoot,
      runner,
      now: () => new Date(),
      log: output.stderr,
    });
  } catch (error) {
    if (error instanceof LifetimeLockHeldError) {
      output.stderr(`patchmill run: ${error.message}`);
      return 2;
    }
    throw error;
  }
  try {
    process.on("SIGINT", onSignal);
    process.on("SIGTERM", onSignal);
    output.stderr(
      `patchmill run: Feed started (instance ${lock.record.instanceId})`,
    );
    const result = await hooks.runRunnerShell({
      workSource: {
        async pass(passSignal) {
          await runtime.queue.ingest(await feedItems(runtime.feed));
          const next = await runtime.queue.next();
          if (!next) return { kind: "idle", reason: "No eligible Feed item" };
          const route = await feedProposalRoute(runtime, next, choices);
          const outcome = await hooks.runOneFeedItem(next.ref, runtime, {
            route,
            signal: passSignal,
          });
          output.stdout(`${outcome.status}: ${feedKey(next.ref)}`);
          if (outcome.status === "stopped")
            return {
              kind: "fatal",
              reason: outcome.reason ?? "Feed work stopped",
            };
          return { kind: "worked" };
        },
      },
      triageGate: { tryGrant: async () => undefined },
      triage: async () => {},
      backoff: { idle: config.run.idleBackoff, error: config.run.errorBackoff },
      signal,
      sleep: async (ms, abort) => {
        try {
          await delay(ms, undefined, { signal: abort });
        } catch (error) {
          if ((error as Error).name !== "AbortError") throw error;
        }
      },
      random: Math.random,
      log: output.stderr,
    });
    if (result.kind === "fatal") {
      output.stderr(`patchmill run: ${result.reason}`);
      return 1;
    }
    return 0;
  } finally {
    await lock.release();
  }
}
