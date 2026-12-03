import { resolve } from "node:path";
import type { PatchmillConfig } from "../../../config/config.ts";
import {
  bundleFeed,
  feedAcceptsSource,
  isBundleFeed,
} from "../../../feed/bundle.ts";
import { loadConfiguredFeed, type FeedConfig } from "../../../feed/factory.ts";
import {
  feedKey,
  type Feed,
  type FeedItem,
  type FeedRef,
} from "../../../feed/types.ts";
import { feedItems } from "../../../feed/paging.ts";
import { runOneFeedItem } from "../../../kernel/feed/run.ts";
import type { CliOutput } from "../../output.ts";
import { createKernelGit } from "../../../kernel/git.ts";
import {
  FeedPublication,
  type ProposalRoute,
} from "../../../kernel/feed/publication.ts";
import { FeedQueue } from "../../../kernel/feed/queue.ts";
import { Provenance } from "../../../kernel/feed/provenance.ts";
import type { FeedRunDeps } from "../../../kernel/feed/run.ts";
import { rpcModeLauncher } from "../../../kernel/launch.ts";
import { resolvePiSubagentsPackageRoot } from "../../../pi/pi-subagents-package.ts";
import type { CommandRunner } from "../../../process/command.ts";
import { resolveBundledPiCommand } from "../../pi-cli.ts";

type FeedWork = NonNullable<PatchmillConfig["work"]> & { mode: "feed" };
export type FeedRuntime = Omit<FeedRunDeps, "publication"> & {
  publication: FeedPublication;
  destinations: ReadonlyMap<string, Feed>;
  intake: Feed;
  work: FeedWork;
  git: ReturnType<typeof createKernelGit>;
};

/** Feed mode creates neither a Host nor a Host workflow state. */
export async function createFeedRuntime(
  config: PatchmillConfig,
  repoRoot: string,
  runner: CommandRunner,
): Promise<FeedRuntime> {
  if (config.work?.mode !== "feed")
    throw new Error("Feed runtime requires work.mode=feed");
  const work = config.work;
  const configured = await loadConfiguredFeed(
    { ...config, work },
    runner,
    repoRoot,
  );
  const bySource = new Map<string, Feed>();
  for (const feed of [configured.intake, ...configured.destinations.values()])
    if (!bySource.has(feed.source)) bySource.set(feed.source, feed);
  const feeds = [...bySource.values()];
  const intakeFeeds = [configured.intake];
  for (const feed of configured.destinations.values())
    if (!intakeFeeds.some((member) => feedAcceptsSource(member, feed.source)))
      intakeFeeds.push(feed);
  const git = createKernelGit(runner, repoRoot);
  const publication = new FeedPublication(repoRoot, feeds, git);
  return {
    config,
    repoRoot,
    work,
    destinations: configured.destinations,
    intake: configured.intake,
    feed: intakeFeeds.length === 1 ? intakeFeeds[0]! : bundleFeed(intakeFeeds),
    queue: new FeedQueue(repoRoot, new Provenance(repoRoot)),
    publication,
    git,
    launch: rpcModeLauncher({
      command: resolveBundledPiCommand(),
      agentDir: resolve(repoRoot, config.pi.agentDir),
      extensionPaths: [resolvePiSubagentsPackageRoot()],
      // Pi inherits more than env vars (e.g. gh auth files). The kernel also
      // checks known Feeds for unsolicited PRs after the worker exits.
      env: {
        GH_TOKEN: "",
        GITHUB_TOKEN: "",
        GH_ENTERPRISE_TOKEN: "",
        FORGEJO_TOKEN: "",
        GITEA_TOKEN: "",
      },
    }),
  };
}
function repositoryFor(spec: FeedConfig): string | undefined {
  return "options" in spec
    ? (spec.options?.headRepository ?? spec.options?.repository)
    : undefined;
}
export async function feedProposalRoute(
  runtime: FeedRuntime,
  item: FeedItem,
  choice: { proposalFeed?: string; publish?: "hold" | "auto" },
): Promise<ProposalRoute> {
  const name = choice.proposalFeed ?? runtime.work.routes.proposal ?? "source";
  const feed =
    name === "source" ? runtime.feed : runtime.destinations.get(name);
  const spec =
    name === "source" ? runtime.work.intake : runtime.work.feeds[name];
  if (!feed || !spec)
    throw new Error(`Unknown Feed proposal destination: ${name}`);
  if (isBundleFeed(feed))
    throw new Error(
      "Proposal destination must be a concrete Feed, not a bundle",
    );
  if (!feed.describe().write.includes("proposal"))
    throw new Error(`Feed destination ${name} cannot create proposals`);
  const headRepository = repositoryFor(spec);
  if (!headRepository)
    throw new Error(
      `Feed destination ${name} requires options.repository or options.headRepository`,
    );
  const baseBranch =
    runtime.config.git.baseBranch ?? (await runtime.git.remoteDefaultBranch());
  if (!baseBranch) throw new Error("Feed proposal requires a Git base branch");
  return {
    destination: feed.source,
    headRepository,
    baseBranch,
    title: item.kind === "comment" ? `Review ${item.ref.id}` : item.title,
    hold: (choice.publish ?? runtime.work.publish.proposal) === "hold",
  };
}

export type FeedCliOptions = {
  item?: FeedRef;
  act?: boolean;
  proposalFeed?: string;
  publish?: "hold" | "auto";
  interactive?: boolean;
  planOnly?: boolean;
  dryRun?: boolean;
  issue?: number;
};

export async function runFeedOnce(
  config: PatchmillConfig,
  repoRoot: string,
  runner: CommandRunner,
  output: CliOutput,
  options: FeedCliOptions,
  signal: AbortSignal,
  hooks: {
    createRuntime: typeof createFeedRuntime;
    run: typeof runOneFeedItem;
  },
): Promise<number> {
  if (options.issue !== undefined || options.planOnly || options.interactive)
    throw new Error(
      "Feed mode supports --item, --dry-run and proposal routing; --issue, --plan-only and --interactive are Host-only.",
    );
  if (options.act && !options.item)
    throw new Error("--act requires an explicit --item Feed key.");
  const runtime = await hooks.createRuntime(config, repoRoot, runner);
  let ref = options.item;
  if (!ref) {
    const items = await feedItems(runtime.feed);
    if (!options.dryRun) await runtime.queue.ingest(items);
    const pending = options.dryRun
      ? items.find(
          (item) =>
            item.kind === "request" &&
            item.state === "open" &&
            item.status === "ready",
        )
      : await runtime.queue.next();
    ref = pending?.ref;
  }
  if (!ref) {
    output.stdout("No eligible Feed item.");
    return 0;
  }
  const item = await runtime.feed.get(ref);
  const route = await feedProposalRoute(runtime, item, options);
  const deps = options.act
    ? { ...runtime, decide: async () => "act" as const }
    : runtime;
  const outcome = await hooks.run(ref, deps, {
    ...(options.dryRun ? { dryRun: true } : {}),
    route,
    signal,
  });
  output.stdout(`${outcome.status}: ${feedKey(ref)}`);
  return outcome.status === "stopped" ? 1 : 0;
}
