import { createHash } from "node:crypto";
import { join } from "node:path";
import type { PatchmillConfig } from "../config/config.ts";
import type { Host, Issue, PullRequest } from "../host/types.ts";
import {
  branchIssue,
  hostedRequest,
  hostedComment,
  hostedProposal,
  hostedPullComments,
} from "./hosted-items.ts";
import { createWorkflowState } from "../kernel/workflow-factory.ts";
import { LocalWorkflowState } from "../kernel/local-workflow.ts";
import { feedKey } from "./types.ts";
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
  Comment,
  Proposal,
  FeedCreate,
  FeedUpdate,
} from "./types.ts";

export type FeedIssue = Omit<Issue, "comments"> & {
  comments: (Issue["comments"][number] & { id: string })[];
};
/** Provider-private transport. The legacy Host contract is unchanged. */
export type FeedPull = PullRequest & {
  title?: string;
  author?: string;
  createdAt?: string;
};
export type FeedHost = Host & {
  feedRepositoryUrl(): Promise<string>;
  feedIssue(n: number): Promise<FeedIssue>;
  feedPulls(): Promise<FeedPull[]>;
  feedPull(n: number): Promise<FeedPull>;
  feedCreateIssue?(title: string, body: string): Promise<Issue>;
  feedCreateComment?(n: number, body: string): Promise<LegacyReply>;
  feedCreatePull?(
    input: Extract<FeedCreate, { kind: "proposal" }>,
  ): Promise<FeedPull>;
  feedUpdateComment?(id: string, body: string): Promise<LegacyReply>;
  feedUpdateIssue?(n: number, change: FeedUpdate): Promise<Issue>;
  feedUpdatePull?(n: number, change: FeedUpdate): Promise<FeedPull>;
  feedPullComments?(n: number): Promise<
    {
      id: string;
      category: "discussion" | "review" | "inline";
      author: string;
      body: string;
      createdAt: string;
      url?: string;
    }[]
  >;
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
  const mapRequest = (old: LegacyWorkItem) => hostedRequest(source, old);
  const mapComment = (reply: LegacyReply, parent: FeedRef) =>
    hostedComment(source, reply, parent);
  const mapHostedProposal = (pr: FeedPull, request?: FeedRef) =>
    hostedProposal(source, pr, request);
  const pullComments = (pr: PullRequest) =>
    hostedPullComments(source, provider, host, pr);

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
    describe: () => ({
      read: ["request", "comment", "proposal"],
      write:
        provider === "github"
          ? [
              ...(host.feedCreateIssue ? ["request" as const] : []),
              ...(host.feedCreateComment ? ["comment" as const] : []),
              ...(host.feedCreatePull ? ["proposal" as const] : []),
            ]
          : [],
    }),
    async list() {
      await checkRepository();
      await workflow.sync();
      const issues = await host.listIssuesSince();
      const known = new Set(issues.map((issue) => issue.number));
      const items: (Request | Comment | Proposal)[] = [];
      for (const issue of issues) {
        const detail = await item(issue.number);
        const request = mapRequest({
          ...detail,
          id: String(detail.number),
          source,
          status: (await workflow.issue(detail.number)).status,
          replies: [],
          proposals: [],
        });
        items.push(request);
        items.push(
          ...detail.comments.map((reply) => mapComment(reply, request.ref)),
        );
      }
      const push = await host.pushRepository();
      for (const pr of await host.feedPulls()) {
        const n = associatedIssue(pr, push);
        const request: FeedRef | undefined =
          n !== undefined && known.has(n)
            ? { source, kind: "request", id: String(n) }
            : undefined;
        items.push(mapHostedProposal(pr, request));
        items.push(...(await pullComments(pr)));
      }
      return { items };
    },
    async get(ref: FeedRef) {
      if (ref.source !== source) throw new Error("Unsupported Feed source");
      if (ref.kind === "request")
        return mapRequest(await legacy.getWorkItem(ref.id));
      if (ref.kind === "proposal") {
        await checkRepository();
        const pr = await host.feedPull(number(ref.id));
        const n = associatedIssue(pr, await host.pushRepository());
        const known =
          n !== undefined &&
          (await host.listIssuesSince()).some((issue) => issue.number === n);
        return mapHostedProposal(
          pr,
          known ? { source, kind: "request", id: String(n) } : undefined,
        );
      }
      const found = (await this.list()).items.find(
        (item) => feedKey(item.ref) === feedKey(ref),
      );
      if (!found) throw new Error(`Unknown Feed comment: ${ref.id}`);
      return found;
    },
    async create(input: FeedCreate) {
      await checkRepository();
      if (input.kind === "request") {
        if (!host.feedCreateIssue)
          throw new Error("Unsupported Feed request creation");
        const issue = await host.feedCreateIssue(input.title, input.body);
        return mapRequest({
          ...issue,
          id: String(issue.number),
          source,
          status: "untriaged",
          replies: [],
          proposals: [],
        });
      }
      if (input.kind === "comment") {
        if (input.parent.source !== source)
          throw new Error("Foreign Feed source for comment");
        if (!host.feedCreateComment)
          throw new Error("Unsupported Feed comment creation");
        if (input.parent.kind === "request")
          await item(number(input.parent.id));
        else if (input.parent.kind === "proposal")
          await host.feedPull(number(input.parent.id));
        else throw new Error("Unsupported Feed comment parent");
        return mapComment(
          await host.feedCreateComment(number(input.parent.id), input.body),
          input.parent,
        );
      }
      if (!host.feedCreatePull)
        throw new Error("Unsupported Feed proposal creation");
      const created = await host.feedCreatePull(input);
      if (!Number.isSafeInteger(created.number) || created.number <= 0)
        throw new Error("Feed proposal creation returned no stable ID");
      return { ...mapHostedProposal(created), request: input.request };
    },
    async update(ref: FeedRef, change: FeedUpdate) {
      if (ref.source !== source)
        throw new Error("Foreign Feed source for update");
      const current = await this.get(ref);
      if (
        change.expectedRevision !== undefined &&
        change.expectedRevision !== current.revision
      )
        throw new Error(`Feed revision conflict for ${feedKey(ref)}`);
      if (ref.kind === "request") {
        if (change.draft !== undefined || change.state === "merged")
          throw new Error("Unsupported Feed request update");
        let issue: Issue | undefined;
        if (change.body !== undefined || change.state !== undefined) {
          if (!host.feedUpdateIssue)
            throw new Error("Unsupported Feed issue update");
          issue = await host.feedUpdateIssue(number(ref.id), change);
        }
        if (change.status !== undefined)
          await legacy.setStatus(ref.id, { status: change.status });
        if (!issue && change.status === undefined)
          throw new Error("Unsupported empty Feed update");
        return {
          ...mapRequest({
            ...(issue ?? (await item(number(ref.id)))),
            id: ref.id,
            source,
            status:
              change.status ??
              (current.kind === "request" ? current.status : "untriaged"),
            replies: [],
            proposals: [],
          }),
          ...(change.status ? { status: change.status } : {}),
        };
      }
      if (ref.kind === "proposal") {
        if (change.status !== undefined)
          throw new Error("Unsupported Feed proposal status");
        if (!host.feedUpdatePull)
          throw new Error("Unsupported Feed proposal update");
        return mapHostedProposal(
          await host.feedUpdatePull(number(ref.id), change),
          current.kind === "proposal" ? current.request : undefined,
        );
      }
      if (
        change.body === undefined ||
        change.status !== undefined ||
        change.state !== undefined ||
        change.draft !== undefined ||
        !host.feedUpdateComment ||
        ref.id.startsWith("review:")
      )
        throw new Error("Unsupported Feed comment update");
      const reply = await host.feedUpdateComment(ref.id, change.body);
      if (current.kind !== "comment")
        throw new Error("Feed comment identity mismatch");
      return { ...mapComment(reply, current.parent), ref };
    },
  };
}
