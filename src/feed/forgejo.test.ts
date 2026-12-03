import assert from "node:assert/strict";
import { test } from "node:test";
import { DEFAULT_CONFIG } from "../config/config.ts";
import type { PullRequest } from "../host/types.ts";
import type { FeedHost } from "./provider.ts";
import { createForgejoFeedWithHost } from "./forgejo.ts";
import { ForgejoHost } from "../host/forgejo-tea.ts";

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
  url: "https://forge.test/git/o/issues/pulls/9",
  state: "closed",
  draft: false,
  body: "old",
  headRepository: "o/code",
  headBranch: "agent/issue-7-old",
  baseBranch: "main",
};
test("Forgejo Feed transport follows short pages when server caps results below requested limit", async () => {
  const seen: string[] = [];
  const host = new ForgejoHost({
    repoRoot: ".",
    login: "",
    instance: "https://forge.test/git",
    runner: async (command, args) => {
      if (command === "git")
        return {
          code: 0,
          stdout: "https://forge.test/git/o/issues.git\n",
          stderr: "",
        };
      const endpoint = args[1] ?? "";
      seen.push(endpoint);
      const page = Number(endpoint.match(/page=(\d+)/)?.[1] ?? 1);
      const raw = endpoint.includes("/comments")
        ? page === 1
          ? [
              {
                id: 1,
                html_url: "https://forge.test/c/1",
                issue_url: issue.url,
                user: { login: "sam" },
                body: "first",
                created_at: "2026-01-01",
              },
            ]
          : page === 2
            ? [
                {
                  id: 2,
                  html_url: "https://forge.test/c/2",
                  issue_url: issue.url,
                  user: { login: "sam" },
                  body: "later",
                  created_at: "2026-01-02",
                },
              ]
            : []
        : endpoint.includes("/pulls")
          ? []
          : {
              ...issue,
              html_url: issue.url,
              user: { login: "sam" },
              created_at: issue.createdAt,
              pull_request: undefined,
            };
      return { code: 0, stdout: JSON.stringify(raw), stderr: "" };
    },
  });
  assert.equal(await host.pushRepository(), "o/issues");
  const detail = await host.feedIssue(7);
  assert.deepEqual(
    detail.comments.map((x) => x.id),
    ["1", "2"],
  );
  assert.ok(seen.some((endpoint) => endpoint.includes("page=3")));
});

test("Forgejo Feed matches the GitHub contract and rejects foreign heads and unknown items", async () => {
  const changes: string[] = [];
  const host = {
    repository: async () => ({
      owner: "o",
      repo: "issues",
      defaultBranch: "main",
    }),
    feedRepositoryUrl: async () => "https://forge.test/git/o/issues",
    pushRepository: async () => "o/code",
    listOpenIssues: async () => [issue],
    listIssuesSince: async () => [issue],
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
    feedPullComments: async (n: number) =>
      n === 9
        ? [
            {
              id: "75",
              category: "review",
              author: "reviewer",
              body: "feedback",
              createdAt: "2026-01-04",
            },
          ]
        : [],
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
  } as unknown as FeedHost;
  const feed = createForgejoFeedWithHost({
    config: DEFAULT_CONFIG,
    repoRoot: ".",
    repository: "o/issues",
    instance: "https://forge.test/git",
    host,
  });
  assert.equal(feed.source, "forgejo:https://forge.test/git/o/issues");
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
  const { items } = await feed.list();
  assert.equal(items.filter((entry) => entry.kind === "proposal").length, 3);
  assert.ok(
    items.some(
      (entry) => entry.kind === "comment" && entry.ref.id === "review:9:75",
    ),
  );
  assert.deepEqual(feed.describe().write, []);
  await assert.rejects(
    feed.create({
      kind: "comment",
      parent: { source: feed.source, kind: "request", id: "7" },
      body: "no",
    }),
    /unsupported/i,
  );
});
