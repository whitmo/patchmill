export { feedKey } from "./types.ts";
export type {
  Feed,
  WorkItem,
  Proposal,
  Reply,
  StatusUpdate,
  WorkflowStatus,
} from "./types.ts";
export { loadFeed } from "./factory.ts";
export { createGitHubFeed } from "./github.ts";
export { createForgejoFeed } from "./forgejo.ts";
