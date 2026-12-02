import type { StatusUpdate, WorkflowStatus } from "../kernel/workflow-state.ts";

/** A native ID is opaque outside its source and entity kind. */
export function feedKey(
  source: string,
  kind: "workItem" | "proposal",
  id: string,
): string {
  if (!source.trim()) throw new Error("Feed source must not be empty");
  if (!id.trim()) throw new Error("Feed id must not be empty");
  return JSON.stringify([source, kind, id]);
}

export type { StatusUpdate, WorkflowStatus };
export interface Reply {
  id: string;
  author: string;
  body: string;
  createdAt: string;
  url?: string;
}
export interface Proposal {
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
export interface WorkItem {
  id: string;
  source: string;
  title: string;
  body: string;
  url: string;
  author: string;
  createdAt: string;
  state: "open" | "closed";
  status: WorkflowStatus | "untriaged";
  replies: Reply[];
  proposals: Proposal[];
}
/** Detail reads return complete conversations and owned proposals; listings may omit replies. */
export interface Feed {
  readonly source: string;
  listWorkItems(): Promise<WorkItem[]>;
  getWorkItem(id: string): Promise<WorkItem>;
  getProposal(id: string): Promise<Proposal>;
  /** Returns the created reply URL. Unsupported writes reject. */
  addReply(workItemId: string, body: string): Promise<string>;
  /** Rejects when status was not recorded; optional reply failures return warnings. */
  setStatus(workItemId: string, update: StatusUpdate): Promise<string[]>;
  updateProposalBody(id: string, body: string): Promise<void>;
}
