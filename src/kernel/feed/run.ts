import fs from "node:fs/promises";
import { join, resolve } from "node:path";
import type { PatchmillConfig } from "../../config/config.ts";
import { feedItems } from "../../feed/paging.ts";
import { feedSource } from "../../feed/bundle.ts";
import {
  feedKey,
  type Feed,
  type FeedItem,
  type FeedRef,
} from "../../feed/types.ts";
import type { KernelGit } from "../git.ts";
import { launchPhase } from "../interactive-loop.ts";
import { acquireLock } from "../lock.ts";
import { renderFeedRunEnvelope } from "../envelope.ts";
import type { PhaseLauncher } from "../launch.ts";
import { resolvePhaseSkill } from "../phase-skill.ts";
import { FeedQueue } from "./queue.ts";
import { feedRunBranch, feedRunName } from "./identity.ts";
import type { FeedPublication, ProposalRoute } from "./publication.ts";
import { FeedStore } from "./storage.ts";
import { triageFeedItem, type FeedTriageDeps } from "./triage.ts";

export type WorkItem = { origin: FeedRef; context: FeedItem[] };
type RunRecord = {
  item: WorkItem;
  branch: string;
  worktree: string;
  state: "claimed" | "started" | "ready";
  statusWritten: boolean;
  revision: string;
};
export type FeedRunDeps = FeedTriageDeps & {
  feed: Feed;
  queue: FeedQueue;
  publication?: FeedPublication;
  git: Pick<KernelGit, "fetch" | "remoteDefaultBranch" | "ensureWorktree">;
  launch: PhaseLauncher;
  repoRoot: string;
  config: PatchmillConfig;
};
export type FeedRunOutcome =
  | { status: "no-work" }
  | { status: "published"; ref: FeedRef; proposal: FeedItem }
  | {
      status: "deferred" | "dry-run" | "stopped";
      ref: FeedRef;
      reason?: string;
    }
  | {
      status: "ready-to-publish";
      ref: FeedRef;
      branch: string;
      worktree: string;
      baseBranch: string;
      item: WorkItem;
    };

function related(item: FeedItem, entries: FeedItem[]): FeedItem[] {
  const key = feedKey(item.ref);
  return entries.filter(
    (entry) =>
      (entry.kind === "comment" && feedKey(entry.parent) === key) ||
      (entry.kind === "proposal" &&
        entry.request &&
        feedKey(entry.request) === key),
  );
}

/** A Feed-native work attempt. Host issue numbers and Host state are not consulted. */
export async function runOneFeedItem(
  ref: FeedRef | null,
  deps: FeedRunDeps,
  options: { dryRun?: boolean; signal?: AbortSignal; route?: ProposalRoute },
): Promise<FeedRunOutcome> {
  if (!ref) return { status: "no-work" };
  if (options.dryRun) return runLockedFeedItem(ref, deps, options);
  const path = new FeedStore(deps.repoRoot).path("runs", ref);
  const lock = await acquireLock(`${path}.run.lock`);
  try {
    return await runLockedFeedItem(ref, deps, options);
  } finally {
    await lock.release();
  }
}
async function runLockedFeedItem(
  ref: FeedRef,
  deps: FeedRunDeps,
  options: { dryRun?: boolean; signal?: AbortSignal; route?: ProposalRoute },
): Promise<FeedRunOutcome> {
  const originFeed = feedSource(deps.feed, ref.source);
  if (!originFeed)
    throw new Error("Feed run reference belongs to another source");
  let item = await deps.feed.get(ref);
  if (feedKey(item.ref) !== feedKey(ref))
    throw new Error("Feed run returned another item");
  const context = related(item, await feedItems(deps.feed));
  const store = new FeedStore(deps.repoRoot);
  const path = store.path("runs", ref);
  const name = feedRunName(ref);
  const branch = feedRunBranch(ref);
  const worktree = resolve(deps.repoRoot, deps.config.paths.worktreeDir, name);
  const runDir = resolve(deps.repoRoot, deps.config.paths.runsDir, name);
  if (options.route && !deps.publication)
    throw new Error("Feed publication route requires a publisher");
  if (options.route && deps.publication && !options.dryRun)
    await deps.publication.selectRoute(ref, { ...options.route, worktree });
  const publicationRoute = options.dryRun
    ? undefined
    : await deps.publication?.route(ref);
  let record = options.dryRun
    ? await store.read<RunRecord>(path)
    : await store.withLock(() => store.read<RunRecord>(path));
  if (
    record &&
    (!record.item?.origin ||
      feedKey(record.item.origin) !== feedKey(ref) ||
      !Array.isArray(record.item.context) ||
      record.branch !== branch ||
      record.worktree !== worktree ||
      !["claimed", "started", "ready"].includes(record.state) ||
      typeof record.statusWritten !== "boolean" ||
      typeof record.revision !== "string")
  )
    throw new Error("Invalid Feed run record or worktree identity");
  if (!options.dryRun) await deps.queue.ingest([item]);
  if (!record) {
    const decision = await triageFeedItem(item, context, deps);
    if (options.dryRun) return { status: "dry-run", ref, reason: decision };
    if (decision === "defer") {
      await deps.queue.decide(ref, item.revision, "defer");
      return { status: "deferred", ref };
    }
    record = {
      item: { origin: ref, context },
      branch,
      worktree,
      state: "claimed",
      statusWritten: item.kind !== "request",
      revision: item.revision,
    };
    await store.withLock(() => store.write(path, record));
  }
  if (options.dryRun) return { status: "dry-run", ref };
  if (options.signal?.aborted)
    return { status: "stopped", ref, reason: "aborted" };
  if (!record.statusWritten) {
    if (item.kind !== "request")
      throw new Error("Feed run status record does not match Request");
    if (
      item.status !== "inProgress" &&
      originFeed.describe().write.includes("request")
    ) {
      const updated = await deps.feed.update(ref, {
        expectedRevision: item.revision,
        status: "inProgress",
      });
      if (updated.kind !== "request" || feedKey(updated.ref) !== feedKey(ref))
        throw new Error("Feed run status update returned another item");
      item = updated;
      await deps.queue.ingest([item]);
    }
    record = { ...record, statusWritten: true, revision: item.revision };
    await store.withLock(() => store.write(path, record));
  }
  if (record.revision !== item.revision)
    return {
      status: "stopped",
      ref,
      reason: "Feed item changed during implementation",
    };
  await deps.git.fetch();
  const baseBranch =
    deps.config.git.baseBranch ?? (await deps.git.remoteDefaultBranch());
  if (!baseBranch) throw new Error("Feed run requires a Git base branch");
  if (record.state === "ready") {
    if (deps.publication && publicationRoute?.hold === false)
      return {
        status: "published",
        ref,
        proposal: await deps.publication.releaseProposal(ref),
      };
    return {
      status: "ready-to-publish",
      ref,
      branch: record.branch,
      worktree: record.worktree,
      baseBranch,
      item: record.item,
    };
  }
  await deps.git.ensureWorktree({
    path: record.worktree,
    branch: record.branch,
    base: `origin/${baseBranch}`,
    remoteExists: false,
  });
  const resuming = record.state === "started";
  record = { ...record, state: "started" };
  await store.withLock(() => store.write(path, record));
  await fs.mkdir(runDir, { recursive: true });
  const promptPath = join(runDir, "prompt.md");
  const envelope = renderFeedRunEnvelope({
    item,
    context: record.item.context,
    branch: record.branch,
    worktree: record.worktree,
    baseBranch,
    resuming,
  });
  await fs.writeFile(promptPath, envelope);
  const before =
    deps.publication && publicationRoute
      ? await deps.publication.snapshot(record.branch)
      : undefined;
  let run;
  try {
    run = await launchPhase(
      {
        phase: "implementation",
        envelope,
        promptPath,
        worktree: record.worktree,
        skillPath: resolvePhaseSkill(
          deps.config,
          deps.repoRoot,
          "implementation",
        ).path,
        sessionDir: join(runDir, "sessions"),
        logPath: join(runDir, "worker.log"),
        aggregateLogPath: join(runDir, "aggregate.log"),
        ...(options.signal ? { signal: options.signal } : {}),
        ...(deps.config.pi.timeoutMinutes !== null
          ? { timeoutMs: deps.config.pi.timeoutMinutes * 60_000 }
          : {}),
      },
      deps.launch,
    );
  } finally {
    if (before && deps.publication)
      await deps.publication.assertNoUnsolicited(record.branch, before);
  }
  if (
    run.session.aborted ||
    run.session.timedOut ||
    !run.result.ok ||
    run.result.result.status !== "done"
  )
    return {
      status: "stopped",
      ref,
      reason: run.result.ok ? run.result.result.summary : run.result.reason,
    };
  if (deps.publication && publicationRoute)
    await deps.publication.recordProposal(
      ref,
      record.branch,
      run.result.result.summary,
      publicationRoute,
    );
  await deps.queue.decide(ref, item.revision, "act");
  record = { ...record, state: "ready" };
  await store.withLock(() => store.write(path, record));
  if (deps.publication && publicationRoute?.hold === false)
    return {
      status: "published",
      ref,
      proposal: await deps.publication.releaseProposal(ref),
    };
  return {
    status: "ready-to-publish",
    ref,
    branch: record.branch,
    worktree: record.worktree,
    baseBranch,
    item: record.item,
  };
}
