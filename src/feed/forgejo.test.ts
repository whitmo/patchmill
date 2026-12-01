import assert from "node:assert/strict";
import { test } from "node:test";
import { DEFAULT_CONFIG } from "../config/config.ts";
import type { Host, PullRequest } from "../host/types.ts";
import { createForgejoFeed } from "./forgejo.ts";

const issue = {
  number: 7,
  title: "Ticket",
  body: "text",
  labels: [],
  state: "open" as const,
  url: "https://forge.test/o/issues/issues/7",
  author: "sam",
  createdAt: "2026-01-01",
  comments: [],
};
const pr: PullRequest = {
  number: 9,
  url: "https://forge.test/o/issues/pulls/9",
  state: "closed",
  draft: false,
  body: "old",
  headRepository: "o/code",
  headBranch: "agent/issue-7-old",
  baseBranch: "main",
};
test("Forgejo Feed matches the GitHub contract and rejects foreign heads and unknown items", async () => {
  const changes: string[] = [];
  const host = {
    repository: async () => ({
      owner: "o",
      repo: "issues",
      defaultBranch: "main",
    }),
    pushRepository: async () => "o/code",
    listOpenIssues: async () => [issue],
    feedIssue: async (n: number) => {
      if (n !== 7) throw Error("missing");
      return {
        ...issue,
        comments: [
          {
            id: "51",
            body: "late reply",
            author: "sam",
            createdAt: "2026-02-01",
            url: "https://forge.test/c/51",
          },
        ],
      };
    },
    viewIssue: async () => issue,
    feedPulls: async () => [
      pr,
      { ...pr, number: 10, headRepository: "foreign/code" },
      { ...pr, number: 11, headRepository: null },
    ],
    feedPull: async (n: number) => {
      if (n !== 9) throw Error("missing PR");
      return pr;
    },
    listLabels: async () => Object.values(DEFAULT_CONFIG.labels),
    createLabel: async () => {},
    setLabels: async () => {
      changes.push("status");
    },
    commentIssue: async (_: number, body: string) => {
      changes.push(body);
      return "https://forge.test/c/52";
    },
    updatePullRequestBody: async (_: number, body: string) => {
      changes.push(`body:${body}`);
    },
  } as unknown as Host;
  const feed = createForgejoFeed({
    config: DEFAULT_CONFIG,
    repoRoot: ".",
    repository: "o/issues",
    host,
  });
  assert.equal(feed.source, "forgejo:o/issues");
  assert.deepEqual(
    (await feed.listWorkItems()).map((x) => x.id),
    ["7"],
  );
  assert.equal((await feed.getWorkItem("7")).replies[0]?.id, "51");
  assert.deepEqual(
    (await feed.getWorkItem("7")).proposals.map((p) => p.id),
    ["9"],
  );
  assert.equal((await feed.getProposal("9")).state, "closed");
  await assert.rejects(feed.getProposal("10"));
  await assert.rejects(feed.addReply("8", "bad"), /missing/);
  assert.equal(await feed.addReply("7", "hello"), "https://forge.test/c/52");
  await feed.setStatus("7", {
    status: "needsInfo",
    summary: "why",
    question: "Actual question?",
  });
  assert.deepEqual(changes.slice(0, 3), [
    "hello",
    "Actual question?",
    "status",
  ]);
  await feed.updateProposalBody("9", "new");
  assert.ok(changes.includes("body:new"));
});
