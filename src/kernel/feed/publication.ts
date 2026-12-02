import { isAbsolute, relative, resolve, sep } from "node:path";
import type { Feed, FeedCreate, FeedItem, FeedRef } from "../../feed/types.ts";
import { feedKey } from "../../feed/types.ts";
import { feedItems } from "../../feed/paging.ts";
import { isBundleFeed } from "../../feed/bundle.ts";
import type { KernelGit } from "../git.ts";
import { acquireLock } from "../lock.ts";
import { intentIdFor, markerForIntent, Provenance } from "./provenance.ts";
import { FeedStore } from "./storage.ts";
import { feedRunBranch } from "./identity.ts";

export type ProposalRoute = {
  destination: string;
  headRepository: string;
  baseBranch: string;
  title: string;
  /** Held by default; only an explicit operator choice may disable it. */
  hold?: boolean;
  draft?: boolean;
  worktree?: string;
};
type Candidate = {
  origin: FeedRef;
  route: ProposalRoute;
  state: "selected" | "held" | "published";
  branch?: string;
  body?: string;
  created?: FeedItem;
};

/** The only Feed-mode route that publishes a proposal. */
export class FeedPublication {
  private readonly store: FeedStore;
  private readonly provenance: Provenance;
  private readonly feeds: Map<string, Feed>;
  private readonly repoRoot: string;
  private readonly git: Pick<
    KernelGit,
    "hasUncommittedChanges" | "pushPlanningHead"
  >;
  constructor(
    repoRoot: string,
    feeds: Feed[],
    git: Pick<KernelGit, "hasUncommittedChanges" | "pushPlanningHead">,
  ) {
    this.repoRoot = repoRoot;
    this.git = git;
    this.store = new FeedStore(repoRoot);
    this.provenance = new Provenance(repoRoot);
    this.feeds = new Map(feeds.map((feed) => [feed.source, feed]));
    if (this.feeds.size !== feeds.length)
      throw new Error("Duplicate Feed publication destinations");
  }
  private target(route: ProposalRoute): Feed {
    const feed = this.feeds.get(route.destination);
    if (!feed || !feed.describe().write.includes("proposal"))
      throw new Error(
        `Unsupported Feed publication destination: ${route.destination}`,
      );
    if (isBundleFeed(feed))
      throw new Error(
        "Proposal destination must be a concrete Feed, not a bundle",
      );
    if (route.worktree) {
      const path = relative(
        this.repoRoot,
        resolve(this.repoRoot, route.worktree),
      );
      if (
        !path ||
        path === ".." ||
        path.startsWith(`..${sep}`) ||
        isAbsolute(path)
      )
        throw new Error(
          "Feed publication worktree must be within the repository",
        );
    }
    if (
      !/^[^/\s]+\/[^/\s]+$/.test(route.headRepository) ||
      !/^[a-zA-Z0-9._/-]+$/.test(route.baseBranch) ||
      !route.title.trim()
    )
      throw new Error("Invalid Feed proposal route");
    return feed;
  }
  private path(ref: FeedRef): string {
    return this.store.path("publications", ref);
  }
  private async candidate(ref: FeedRef): Promise<Candidate | undefined> {
    const row = await this.store.withLock(() =>
      this.store.read<Candidate>(this.path(ref)),
    );
    if (
      row &&
      (!row.origin ||
        feedKey(row.origin) !== feedKey(ref) ||
        !["selected", "held", "published"].includes(row.state))
    )
      throw new Error("Invalid Feed publication record");
    return row;
  }
  async selectRoute(ref: FeedRef, route: ProposalRoute): Promise<void> {
    this.target(route);
    await this.store.withLock(async () => {
      const path = this.path(ref);
      const existing = await this.store.read<Candidate>(path);
      if (existing) {
        if (
          feedKey(existing.origin) !== feedKey(ref) ||
          JSON.stringify(existing.route) !== JSON.stringify(route)
        )
          throw new Error(
            "Feed publication route already selected; override at release",
          );
        return;
      }
      await this.store.write(path, {
        origin: ref,
        route,
        state: "selected",
      } satisfies Candidate);
    });
  }
  async route(ref: FeedRef): Promise<ProposalRoute | undefined> {
    return (await this.candidate(ref))?.route;
  }
  async recordProposal(
    ref: FeedRef,
    branch: string,
    body: string,
    route: ProposalRoute,
  ): Promise<void> {
    this.target(route);
    if (branch !== feedRunBranch(ref))
      throw new Error("Invalid Feed proposal branch for this run");
    await this.selectRoute(ref, route);
    await this.store.withLock(async () => {
      const path = this.path(ref);
      const row = (await this.store.read<Candidate>(path))!;
      if (row.state === "published")
        throw new Error("Feed proposal is already published");
      if (row.state === "held" && (row.branch !== branch || row.body !== body))
        throw new Error(
          "Feed proposal candidate changed; release or resolve existing hold",
        );
      await this.store.write(path, {
        ...row,
        state: "held",
        branch,
        body,
      } satisfies Candidate);
    });
  }
  async releaseProposal(
    ref: FeedRef,
    override?: Partial<ProposalRoute>,
  ): Promise<FeedItem> {
    const lock = await acquireLock(`${this.path(ref)}.release.lock`);
    try {
      let row = await this.candidate(ref);
      if (
        !row ||
        row.state === "selected" ||
        !row.branch ||
        row.body === undefined
      )
        throw new Error("No held Feed proposal for this item");
      if (row.state === "published") return row.created!;
      const branch = row.branch;
      const body = row.body;
      if (override) {
        if ("worktree" in override && override.worktree !== row.route.worktree)
          throw new Error("Feed publication worktree cannot change at release");
        row = { ...row, route: { ...row.route, ...override } };
        this.target(row.route);
        await this.store.withLock(() => this.store.write(this.path(ref), row));
      }
      const target = this.target(row.route);
      const worktree =
        row.route.worktree ??
        resolve(this.repoRoot, ".worktrees", branch.replace("/", "-"));
      if (await this.git.hasUncommittedChanges(worktree))
        throw new Error("Uncommitted Feed work cannot be published");
      await this.git.pushPlanningHead(worktree, branch);
      const write: FeedCreate = {
        kind: "proposal",
        request: ref,
        title: row.route.title,
        body: body,
        headRepository: row.route.headRepository,
        headBranch: branch,
        baseBranch: row.route.baseBranch,
        draft: row.route.draft ?? true,
      };
      const id = intentIdFor(ref, write);
      try {
        await this.provenance.begin(ref, write);
      } catch (error) {
        if (
          !(error instanceof Error) ||
          !error.message.includes(`Feed intent ${id}`)
        )
          throw error;
        const found = await this.provenance.reconcile(id, async (marker) =>
          (await feedItems(target)).find(
            (entry) => entry.kind === "proposal" && entry.body.includes(marker),
          ),
        );
        if (!found)
          throw new Error(
            `Feed intent ${id} unresolved; do not repost without checking the source`,
            { cause: error },
          );
        if (found.ref.source !== target.source)
          throw new Error("Feed reconciliation returned another destination", {
            cause: error,
          });
        await this.store.withLock(() =>
          this.store.write(this.path(ref), {
            ...row,
            state: "published",
            created: found,
          } satisfies Candidate),
        );
        return found;
      }
      const created = await target.create({
        ...write,
        body: `${write.body}\n\n${markerForIntent(id)}`,
      });
      if (created.kind !== "proposal" || created.ref.source !== target.source)
        throw new Error("Feed proposal creation returned wrong identity");
      await this.provenance.complete(id, created);
      await this.store.withLock(() =>
        this.store.write(this.path(ref), {
          ...row,
          state: "published",
          created,
        } satisfies Candidate),
      );
      return created;
    } finally {
      await lock.release();
    }
  }
  async snapshot(branch: string): Promise<Set<string>> {
    const seen = new Set<string>();
    for (const feed of this.feeds.values()) {
      for (const entry of await feedItems(feed)) {
        if (entry.kind === "proposal" && entry.headBranch === branch)
          seen.add(feedKey(entry.ref));
      }
    }
    return seen;
  }
  async assertNoUnsolicited(
    branch: string,
    before: Set<string>,
  ): Promise<void> {
    const after = await this.snapshot(branch);
    const added = [...after].filter((key) => !before.has(key));
    if (added.length)
      throw new Error(
        `Unsolicited agent PR on held branch ${branch}: ${added.join(", ")}`,
      );
  }
}
