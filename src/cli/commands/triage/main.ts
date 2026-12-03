import { loadConfig } from "../../../config/config.ts";
import { workMode } from "../../../config/work.ts";
import { feedKey, parseFeedKey, type FeedRef } from "../../../feed/types.ts";
import { feedItems } from "../../../feed/paging.ts";
import { triageFeedItem } from "../../../kernel/feed/triage.ts";
import { createFeedRuntime } from "../run-once/feed.ts";
import { createHost } from "../../../host/factory.ts";
import { createWorkflowState } from "../../../kernel/workflow-factory.ts";
import { runTriage, type TriageOptions } from "../../../kernel/triage.ts";
import { runCommand, type CommandRunner } from "../../../process/command.ts";
import type { CliOutput } from "../../main.ts";
import { resolveBundledPiCommand } from "../../pi-cli.ts";
import { createTriageProgressReporter } from "./progress-output.ts";

const HELP = `Usage: patchmill triage [--issue N | --item FEED_KEY] [--dry-run]
Classify candidate issues. Use --issue to triage any issue without a linked open pull request.
Use --dry-run to print the label and comment without applying them.`;

type Options = {
  runner?: CommandRunner;
  output?: CliOutput;
  repoRoot?: string;
  runTriage?: typeof runTriage;
  createFeedRuntime?: typeof createFeedRuntime;
};

function parseArgs(args: string[]): TriageOptions & { item?: FeedRef } {
  const options: TriageOptions & { item?: FeedRef } = {};
  for (let i = 0; i < args.length; i++) {
    const arg = args[i];
    if (arg === "--dry-run") options.dryRun = true;
    else if (arg === "--item") {
      const value = args[++i];
      if (options.item || !value)
        throw new Error("Use --item with a Feed key.");
      options.item = parseFeedKey(value);
    } else if (arg === "--issue") {
      const value = args[++i];
      if (
        options.issue !== undefined ||
        !/^[1-9]\d*$/.test(value ?? "") ||
        !Number.isSafeInteger(Number(value))
      )
        throw new Error("Use --issue N with a positive integer issue number.");
      options.issue = Number(value);
    } else throw new Error(`Unknown argument: ${arg}. Use --help for options.`);
  }
  return options;
}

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
  const controller = new AbortController();
  const abort = () => controller.abort();
  try {
    const runOptions = parseArgs(args);
    const repoRoot = options.repoRoot ?? process.cwd();
    const config = await loadConfig(repoRoot);
    if (workMode(config) === "feed") {
      if (runOptions.issue !== undefined)
        throw new Error("Feed triage requires --item, not --issue.");
      const runtime = await (options.createFeedRuntime ?? createFeedRuntime)(
        config,
        repoRoot,
        options.runner ?? runCommand,
      );
      const items = runOptions.item
        ? [await runtime.feed.get(runOptions.item)]
        : await feedItems(runtime.feed);
      for (const item of items) {
        const decision = await triageFeedItem(item, [], {});
        if (!runOptions.dryRun) {
          await runtime.queue.ingest([item]);
          if (decision === "defer")
            await runtime.queue.decide(item.ref, item.revision, "defer");
        }
        output.stdout(`${decision}: ${feedKey(item.ref)}`);
      }
      return 0;
    }
    if (runOptions.item)
      throw new Error("--item requires Feed mode (work.mode=feed).");
    const host = createHost(config, options.runner ?? runCommand, repoRoot);
    const check = await host.checkCli();
    if (!check.ok) throw new Error(check.message);
    const now = () => new Date();
    const workflow = createWorkflowState({
      config,
      host,
      repoRoot,
      now,
      warn: (message) => output.stderr(`Warning: ${message}`),
    });
    const deps = {
      host,
      workflow,
      piCommand: resolveBundledPiCommand(),
      repoRoot,
      now,
      output,
    };
    const reporter = createTriageProgressReporter({
      command: ["patchmill", "triage", ...args].join(" "),
      dryRun: runOptions.dryRun ?? false,
      writeLine: output.stdout,
    });
    process.on("SIGINT", abort);
    process.on("SIGTERM", abort);
    const outcomes = await (options.runTriage ?? runTriage)(config, deps, {
      ...runOptions,
      signal: controller.signal,
      onProgress: reporter.onProgress,
    });
    reporter.finish(outcomes.length, controller.signal.aborted);
    return 0;
  } catch (error) {
    output.stderr(error instanceof Error ? error.message : String(error));
    return 1;
  } finally {
    process.off("SIGINT", abort);
    process.off("SIGTERM", abort);
  }
}
