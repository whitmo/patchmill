import { createHash } from "node:crypto";
import { isIssueBranch } from "../kernel/names.ts";
import type { PullRequest } from "../host/types.ts";
import type { FeedHost, FeedPull } from "./provider.ts";
import type {
  Comment,
  FeedRef,
  LegacyReply,
  LegacyWorkItem,
  Proposal,
  Request,
} from "./types.ts";

function revision(parts: unknown[]): string {
  return createHash("sha256").update(JSON.stringify(parts)).digest("hex");
}
export function branchIssue(branch: string): number | undefined {
  const match = /^agent\/issue-([1-9]\d*)(?:-|$)/.exec(branch);
  const n = match ? Number(match[1]) : NaN;
  return Number.isSafeInteger(n) && isIssueBranch(n, branch) ? n : undefined;
}
export function hostedRequest(source: string, old: LegacyWorkItem): Request {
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
    revision: revision([old.title, old.body, old.state, old.status]),
  };
}
export function hostedComment(
  source: string,
  reply: LegacyReply,
  parent: FeedRef,
): Comment {
  return {
    kind: "comment",
    ref: { source, kind: "comment", id: `issue:${reply.id}` },
    parent,
    author: reply.author,
    body: reply.body,
    createdAt: reply.createdAt,
    ...(reply.url ? { url: reply.url } : {}),
    revision: revision([reply.body, reply.author, reply.createdAt]),
  };
}
export function hostedProposal(
  source: string,
  pr: FeedPull,
  request?: FeedRef,
): Proposal {
  return {
    kind: "proposal",
    ref: { source, kind: "proposal", id: String(pr.number) },
    ...(request ? { request } : {}),
    author: pr.author ?? "",
    title: pr.title ?? `Pull request #${pr.number}`,
    body: pr.body,
    createdAt: pr.createdAt ?? "",
    url: pr.url,
    revision: revision([
      pr.body,
      pr.state,
      pr.draft,
      pr.headBranch,
      pr.baseBranch,
    ]),
    state: pr.state,
    draft: pr.draft,
    headRepository: pr.headRepository ?? "",
    headBranch: pr.headBranch,
    baseBranch: pr.baseBranch,
  };
}
export async function hostedPullComments(
  source: string,
  provider: string,
  host: FeedHost,
  pr: PullRequest,
): Promise<Comment[]> {
  if (!host.feedPullComments)
    throw new Error(`Unsupported ${provider} Feed pull comment listing`);
  const parent: FeedRef = { source, kind: "proposal", id: String(pr.number) };
  return (await host.feedPullComments(pr.number)).map((comment) => ({
    kind: "comment" as const,
    ref: {
      source,
      kind: "comment" as const,
      id:
        comment.category === "review"
          ? `review:${pr.number}:${comment.id}`
          : comment.category === "inline"
            ? `inline:${comment.id}`
            : `issue:${comment.id}`,
    },
    parent,
    author: comment.author,
    body: comment.body,
    createdAt: comment.createdAt,
    ...(comment.url ? { url: comment.url } : {}),
    revision: revision([comment.body, comment.author, comment.createdAt]),
  }));
}
