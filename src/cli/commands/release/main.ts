import { stateTrackingMode } from "../../../kernel/state-tracking-mode.ts";
import { resolve } from "node:path";
import { loadConfig } from "../../../config/config.ts";
import { workMode } from "../../../config/work.ts";
import { feedKey, parseFeedKey } from "../../../feed/types.ts";
import { createFeedRuntime } from "../run-once/feed.ts";
import { createHost } from "../../../host/factory.ts";
import { createWorkflowState } from "../../../kernel/workflow-factory.ts";
import { acquireLock, LockHeldError } from "../../../kernel/lock.ts";
import { runCommand, type CommandRunner } from "../../../process/command.ts";
import type { CliOutput } from "../../main.ts";

const HELP = `Usage: patchmill release --issue N | --item FEED_KEY
Host mode resets an issue to ready; Feed mode publishes a held proposal.`;

type Options = {
  runner?: CommandRunner;
  output?: CliOutput;
  repoRoot?: string;
  createFeedRuntime?: typeof createFeedRuntime;
};

export async function main(
  args: string[] = process.argv.slice(2),
  options: Options = {},
): Promise<number> {
  const output = options.output ?? {
    stdout: console.log,
    stderr: console.error,
  };
  if (args.length === 1 && ["--help", "-h", "help"].includes(args[0]!)) {
    output.stdout(HELP);
    return 0;
  }
  const feedArgument = args.length === 2 && args[0] === "--item" && !!args[1];
  const hostArgument =
    args.length === 2 &&
    args[0] === "--issue" &&
    /^[1-9]\d*$/.test(args[1]!) &&
    Number.isSafeInteger(Number(args[1]));
  if (!feedArgument && !hostArgument) {
    output.stderr("Use --issue N with a positive integer issue number.");
    output.stderr(HELP);
    return 1;
  }
  try {
    const repoRoot = options.repoRoot ?? process.cwd();
    const config = await loadConfig(repoRoot);
    if (workMode(config) === "feed") {
      if (!feedArgument)
        throw new Error("Feed release requires --item FEED_KEY (not --issue).");
      const ref = parseFeedKey(args[1]!);
      const runtime = await (options.createFeedRuntime ?? createFeedRuntime)(
        config,
        repoRoot,
        options.runner ?? runCommand,
      );
      const created = await runtime.publication!.releaseProposal(ref);
      output.stdout(`Published Feed proposal ${feedKey(created.ref)}.`);
      return 0;
    }
    if (feedArgument)
      throw new Error("--item requires Feed mode (work.mode=feed).");
    const issueNumber = Number(args[1]);
    const lock = await acquireLock(
      resolve(repoRoot, config.paths.runsDir, `issue-${issueNumber}`, "lock"),
    );
    try {
      const host = createHost(config, options.runner ?? runCommand, repoRoot);
      const workflow = createWorkflowState({
        config,
        host,
        repoRoot,
        now: () => new Date(),
        warn: (message) => output.stderr(`Warning: ${message}`),
      });
      const issue = await workflow.issue(issueNumber);
      const { ready, inProgress } =
        stateTrackingMode(config).statusTitles(config);
      if (issue.status !== "inProgress") {
        output.stdout(`Issue #${issueNumber}: nothing to release.`);
      } else {
        await workflow.setStatus(issueNumber, { status: "ready" });
        output.stdout(`Issue #${issueNumber}: ${inProgress} -> ${ready}.`);
      }
    } finally {
      await lock.release();
    }
    return 0;
  } catch (error) {
    output.stderr(
      error instanceof LockHeldError
        ? "Run attempt is active"
        : error instanceof Error
          ? error.message
          : String(error),
    );
    return 1;
  }
}
