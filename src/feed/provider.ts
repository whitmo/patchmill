import { createHash } from "node:crypto";
import { join } from "node:path";
import type { PatchmillConfig } from "../config/config.ts";
import type { Host, Issue, PullRequest } from "../host/types.ts";
import { isIssueBranch } from "../kernel/names.ts";
import { createWorkflowState } from "../kernel/workflow-factory.ts";
import { LocalWorkflowState } from "../kernel/local-workflow.ts";
import { StateStore, stateDir } from "../state/store.ts";
import type { StatusUpdate } from "../kernel/workflow-state.ts";
import type {
  Feed,
  LegacyFeed,
  LegacyProposal,
  LegacyReply,
  LegacyWorkItem,
  Request,
  FeedRef,
} from "./types.ts";

export type FeedIssue = Omit<Issue, "comments"> & {
  comments: (Issue["comments"][number] & { id: string })[];
};
/** Provider-private transport. The legacy Host contract is unchanged. */
export type FeedHost = Host & {
  feedRepositoryUrl(): Promise<string>;
  feedIssue(n: number): Promise<FeedIssue>;
  feedPulls(): Promise<PullRequest[]>;
  feedPull(n: number): Promise<PullRequest>;
};
export type ProviderInput = {
  repoRoot: string;
  /** Issue repository, in owner/name form. */
  repository: string;
  /** Provider origin and optional mount path, e.g. https://forge.test/git. */
  instance: string;
  config: PatchmillConfig;
  /** Internal test transport; never part of the external plugin contract. */
  host?: FeedHost;
};

function number(id: string): number {
  if (!/^[1-9]\d*$/.test(id) || !Number.isSafeInteger(Number(id)))
    throw new Error(`Invalid numeric provider id: ${id}`);
  return Number(id);
}
function branchIssue(branch: string): number | undefined {
  const match = /^agent\/issue-([1-9]\d*)(?:-|$)/.exec(branch);
  const n = match ? Number(match[1]) : NaN;
  return Number.isSafeInteger(n) && isIssueBranch(n, branch) ? n : undefined;
}

export function providerFeed(
  provider: "github" | "forgejo",
  input: ProviderInput,
  host: FeedHost,
): Feed & LegacyFeed {
  if (!/^[^/\s]+\/[^/\s]+$/.test(input.repository))
    throw new Error("Invalid issue repository");
  const base = new URL(input.instance);
  if (
    !/^https?:$/.test(base.protocol) ||
    base.search ||
    base.hash ||
    base.username ||
    base.password
  )
    throw new Error("Invalid provider instance URL");
  const instance = `${base.origin.toLowerCase()}${base.pathname.replace(/\/$/, "")}`;
  const repositoryUrl = `${instance}/${input.repository}`;
  const source = `${provider}:${repositoryUrl.toLowerCase()}`;
  const now = () => new Date();
  const warn = () => {};
  const workflow =
    input.config.workflow.stateTracking === "local"
      ? new LocalWorkflowState({
          host,
          store: new StateStore(
            join(
              stateDir(input.repoRoot),
              "feeds",
              createHash("sha256").update(source).digest("hex"),
            ),
            warn,
          ),
          now,
          warn,
        })
      : createWorkflowState({
          config: input.config,
          host,
          repoRoot: input.repoRoot,
          now,
          warn,
        });
  async function checkRepository(): Promise<void> {
    const repo = await host.repository();
    if (
      `${repo.owner}/${repo.repo}`.toLowerCase() !==
        input.repository.toLowerCase() ||
      (await host.feedRepositoryUrl()).toLowerCase().replace(/\/$/, "") !==
        repositoryUrl.toLowerCase()
    )
      throw new Error(
        `Feed ${source}: wrong issue repository or provider instance`,
      );
  }
  function associatedIssue(pr: PullRequest, push: string): number | undefined {
    const n = branchIssue(pr.headBranch);
    if (
      !n ||
      !pr.headRepository ||
      pr.headRepository.toLowerCase() !== push.toLowerCase()
    )
      return undefined;
    let path: string;
    try {
      const url = new URL(pr.url);
      if (url.origin.toLowerCase() !== base.origin.toLowerCase())
        return undefined;
      path = url.pathname;
    } catch {
      return undefined;
    }
    if (
      !["pull", "pulls"].some(
        (part) =>
          path.toLowerCase() ===
          `${new URL(repositoryUrl).pathname.toLowerCase()}/${part}/${pr.number}`,
      )
    )
      return undefined;
    return n;
  }
  async function owned(pr: PullRequest): Promise<number | undefined> {
    const n = associatedIssue(pr, await host.pushRepository());
    if (n !== undefined) await host.feedIssue(n);
    return n;
  }
  function mapProposal(pr: PullRequest, n: number): LegacyProposal {
    return {
      url: pr.url,
      state: pr.state,
      draft: pr.draft,
      body: pr.body,
      headBranch: pr.headBranch,
      baseBranch: pr.baseBranch,
      id: String(pr.number),
      source,
      workItemId: String(n),
      headRepository: pr.headRepository!,
    };
  }
  async function proposals(n: number): Promise<LegacyProposal[]> {
    const results: LegacyProposal[] = [];
    for (const pr of await host.feedPulls()) {
      if (branchIssue(pr.headBranch) !== n) continue;
      if ((await owned(pr)) === n) results.push(mapProposal(pr, n));
    }
    return results;
  }
  async function mapItem(
    issue: Issue,
    complete = false,
  ): Promise<LegacyWorkItem> {
    const comments = complete ? (issue as FeedIssue).comments : [];
    const tracked = await workflow.issue(issue.number);
    return {
      id: String(issue.number),
      source,
      title: issue.title,
      body: issue.body,
      url: issue.url,
      author: issue.author,
      createdAt: issue.createdAt,
      state: issue.state,
      status: tracked.status,
      replies: comments.map(
        (comment): LegacyReply => ({
          id: comment.id,
          author: comment.author,
          body: comment.body,
          createdAt: comment.createdAt,
          ...(comment.url ? { url: comment.url } : {}),
        }),
      ),
      proposals: await proposals(issue.number),
    };
  }
  async function item(n: number): Promise<FeedIssue> {
    await checkRepository();
    const issue = await host.feedIssue(n); // Provider method rejects PRs masquerading as issues.
    if (issue.number !== n) throw new Error(`Feed ${source}: wrong issue id`);
    return issue;
  }
  async function proposal(id: string): Promise<LegacyProposal> {
    await checkRepository();
    const pr = await host.feedPull(number(id)); // Provider method rejects issue-as-PR.
    if (pr.number !== number(id))
      throw new Error(`Proposal ${id} is not owned by this Feed`);
    const n = await owned(pr);
    if (n === undefined)
      throw new Error(`Proposal ${id} is not owned by this Feed`);
    return mapProposal(pr, n);
  }
  function mapRequest(old: LegacyWorkItem): Request {
    return {
      kind: "request",
      ref: { source, kind: "request", id: old.id },
      title: old.title,
      body: old.body,
      author: old.author,
      createdAt: old.createdAt,
      url: old.url,
      state: old.state,
      status: old.status,
      revision: createHash("sha256")
        .update(JSON.stringify([old.title, old.body, old.state, old.status]))
        .digest("hex"),
    };
  }
  const legacy: LegacyFeed = {
    source,
    async listWorkItems() {
      await checkRepository();
      await workflow.sync();
      const issues = await workflow.openIssues();
      const push = await host.pushRepository();
      const grouped = new Map<number, LegacyProposal[]>();
      for (const pr of await host.feedPulls()) {
        const n = associatedIssue(pr, push);
        if (n !== undefined && issues.some((issue) => issue.number === n))
          grouped.set(n, [...(grouped.get(n) ?? []), mapProposal(pr, n)]);
      }
      return issues.map(
        (issue): LegacyWorkItem => ({
          id: String(issue.number),
          source,
          title: issue.title,
          body: issue.body,
          url: issue.url,
          author: issue.author,
          createdAt: issue.createdAt,
          state: issue.state,
          status: issue.status,
          replies: [],
          proposals: grouped.get(issue.number) ?? [],
        }),
      );
    },
    async getWorkItem(id) {
      return mapItem(await item(number(id)), true);
    },
    getProposal: proposal,
    async addReply(id, body) {
      await item(number(id));
      return host.commentIssue(number(id), body);
    },
    async setStatus(id, update: StatusUpdate) {
      if (
        update.question !== undefined &&
        (!update.question.trim() || !update.summary?.trim())
      )
        throw new Error("A question needs nonempty text and summary");
      await item(number(id));
      if (
        input.config.workflow.stateTracking === "local" ||
        update.question === undefined
      )
        return workflow.setStatus(number(id), update);
      const url = await host.commentIssue(number(id), update.question);
      const { question: _question, ...withoutQuestion } = update;
      try {
        return await workflow.setStatus(number(id), withoutQuestion);
      } catch (error) {
        throw new Error(
          `Status update failed after question ${url}: ${String(error)}`,
          { cause: error },
        );
      }
    },
    async updateProposalBody(id, body) {
      await proposal(id); // Re-fetch and verify immediately before mutation.
      await host.updatePullRequestBody(number(id), body);
    },
  };
  return {
    ...legacy,
    source,
    describe: () => ({ read: ["request"], write: [] }),
    async list() {
      return { items: (await legacy.listWorkItems()).map(mapRequest) };
    },
    async get(ref: FeedRef) {
      if (ref.source !== source || ref.kind !== "request")
        throw new Error("Unsupported Feed reference");
      return mapRequest(await legacy.getWorkItem(ref.id));
    },
    async create() {
      throw new Error("Unsupported Feed create operation");
    },
    async update() {
      throw new Error("Unsupported Feed update operation");
    },
  };
}
