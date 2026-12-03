import type { StatusUpdate, WorkflowStatus } from "../kernel/workflow-state.ts";

export type FeedKind = "request" | "comment" | "proposal";
export type FeedRef = { source: string; kind: FeedKind; id: string };
const KINDS: readonly string[] = ["request", "comment", "proposal"];

export function feedKey(ref: FeedRef): string {
  if (!ref.source.trim()) throw new Error("Feed source must not be empty");
  if (!KINDS.includes(ref.kind)) throw new Error("Invalid Feed kind");
  if (!ref.id.trim()) throw new Error("Feed id must not be empty");
  return JSON.stringify([ref.source, ref.kind, ref.id]);
}

export function parseFeedKey(key: string): FeedRef {
  let parts: unknown;
  try {
    parts = JSON.parse(key);
  } catch {
    throw new Error("Invalid Feed reference");
  }
  if (
    !Array.isArray(parts) ||
    parts.length !== 3 ||
    parts.some((part) => typeof part !== "string")
  )
    throw new Error("Invalid Feed reference");
  const [source, kind, id] = parts as [string, string, string];
  if (!KINDS.includes(kind)) throw new Error("Invalid Feed kind");
  const ref = { source, kind: kind as FeedKind, id };
  feedKey(ref);
  return ref;
}

export type FeedItemBase = {
  ref: FeedRef;
  author: string;
  body: string;
  createdAt: string;
  url?: string;
  revision: string;
};
export type Request = FeedItemBase & {
  kind: "request";
  title: string;
  state: "open" | "closed";
  status: WorkflowStatus | "untriaged";
};
export type Comment = FeedItemBase & {
  kind: "comment";
  parent: FeedRef;
};
export type Proposal = FeedItemBase & {
  kind: "proposal";
  request?: FeedRef;
  title: string;
  state: "open" | "merged" | "closed";
  draft: boolean;
  headRepository: string;
  headBranch: string;
  baseBranch: string;
};
export type FeedItem = Request | Comment | Proposal;
export type FeedCreate =
  | { kind: "request"; title: string; body: string }
  | { kind: "comment"; parent: FeedRef; body: string }
  | {
      kind: "proposal";
      request: FeedRef;
      title: string;
      body: string;
      headRepository: string;
      headBranch: string;
      baseBranch: string;
      draft: boolean;
    };
export type FeedUpdate = {
  expectedRevision?: string;
  body?: string;
  status?: WorkflowStatus;
  state?: "open" | "merged" | "closed";
  draft?: boolean;
};
export type FeedDescription = {
  read: readonly FeedKind[];
  write: readonly FeedKind[];
  guidance?: string;
};
export interface Feed {
  readonly source: string;
  describe(): FeedDescription;
  list(cursor?: string): Promise<{ items: FeedItem[]; cursor?: string }>;
  get(ref: FeedRef): Promise<FeedItem>;
  create(input: FeedCreate): Promise<FeedItem>;
  update(ref: FeedRef, change: FeedUpdate): Promise<FeedItem>;
}

// Transitional ticket-only contract. The hosted adapters keep their old
// programmatic callers working until hosted Feed parity is implemented.
export type { StatusUpdate, WorkflowStatus };
export interface LegacyReply {
  id: string;
  author: string;
  body: string;
  createdAt: string;
  url?: string;
}
export interface LegacyProposal {
  id: string;
  source: string;
  workItemId: string;
  url: string;
  state: "open" | "merged" | "closed";
  draft: boolean;
  body: string;
  headRepository: string;
  headBranch: string;
  baseBranch: string;
}
export interface LegacyWorkItem {
  id: string;
  source: string;
  title: string;
  body: string;
  url: string;
  author: string;
  createdAt: string;
  state: "open" | "closed";
  status: WorkflowStatus | "untriaged";
  replies: LegacyReply[];
  proposals: LegacyProposal[];
}
export interface LegacyFeed {
  readonly source: string;
  listWorkItems(): Promise<LegacyWorkItem[]>;
  getWorkItem(id: string): Promise<LegacyWorkItem>;
  getProposal(id: string): Promise<LegacyProposal>;
  addReply(workItemId: string, body: string): Promise<string>;
  setStatus(workItemId: string, update: StatusUpdate): Promise<string[]>;
  updateProposalBody(id: string, body: string): Promise<void>;
}
