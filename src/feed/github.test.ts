import assert from "node:assert/strict";
import { test } from "node:test";
import { DEFAULT_CONFIG } from "../config/config.ts";
import type { Host, Issue, PullRequest } from "../host/types.ts";
import { createGitHubFeed } from "./github.ts";

const issue: Issue = {
  number: 7,
  title: "Ticket",
  body: "text",
  labels: [],
  state: "open",
  url: "https://github.com/o/issues/issues/7",
  author: "sam",
  createdAt: "2026-01-01",
  comments: [],
};
const proposal: PullRequest = {
  number: 9,
  url: "https://github.com/o/issues/pull/9",
  state: "merged",
  draft: false,
  body: "old",
  headRepository: "o/code",
  headBranch: "agent/issue-7-old-slug",
  baseBranch: "main",
};
function fixture() {
  const events: string[] = [];
  let questionsFail = false;
  let labelFail = false;
  let pr: PullRequest = proposal;
  const host = {
    repository: async () => ({
      owner: "o",
      repo: "issues",
      defaultBranch: "main",
    }),
    pushRepository: async () => "o/code",
    listOpenIssues: async () => [issue],
    listOpenPullRequests: async () => [],
    listIssuesSince: async () => [issue],
    listCommentsSince: async () => [],
    viewIssue: async (n: number) => {
      if (n !== 7) throw Error("missing issue");
      return issue;
    },
    feedIssue: async (n: number) => {
      if (n !== 7) throw Error("missing issue");
      return {
        ...issue,
        comments: [
          {
            id: "c1",
            author: "sam",
            body: "reply",
            createdAt: "2026-01-02",
            url: "https://github.com/c1",
          },
        ],
      };
    },
    feedPulls: async () => [
      pr,
      { ...proposal, number: 10, headRepository: "other/code" },
      { ...proposal, number: 11, headRepository: null },
    ],
    feedPull: async (n: number) => {
      if (n === 9) return pr;
      if (n === 10) return { ...pr, number: 10, headRepository: "other/code" };
      if (n === 11) return { ...pr, number: 11, headRepository: null };
      throw Error("not a PR");
    },
    listLabels: async () => Object.values(DEFAULT_CONFIG.labels),
    createLabel: async () => {},
    setLabels: async () => {
      events.push("status");
      if (labelFail) throw Error("label failed");
    },
    commentIssue: async (_: number, body: string) => {
      events.push(body);
      if (questionsFail) throw Error("post failed");
      return "https://github.com/question";
    },
    updatePullRequestBody: async (_: number, body: string) => {
      events.push(`update:${body}`);
    },
  } as unknown as Host;
  const feed = createGitHubFeed({
    repoRoot: ".",
    repository: "o/issues",
    config: DEFAULT_CONFIG,
    host,
  });
  return {
    feed,
    events,
    failQuestion: () => {
      questionsFail = true;
    },
    failLabels: () => {
      labelFail = true;
    },
    changePull: (value: PullRequest) => {
      pr = value;
    },
  };
}

test("GitHub feed lists tickets and details with associated owned proposals", async () => {
  const { feed } = fixture();
  assert.equal(feed.source, "github:o/issues");
  assert.equal((await feed.listWorkItems())[0]?.id, "7");
  const item = await feed.getWorkItem("7");
  assert.equal(item.replies[0]?.id, "c1");
  assert.deepEqual(
    item.proposals.map((p) => p.id),
    ["9"],
  );
  assert.equal((await feed.getProposal("9")).state, "merged");
  await assert.rejects(feed.getProposal("10"), /not owned/);
  await assert.rejects(feed.getProposal("11"), /not owned/);
  await assert.rejects(feed.getWorkItem("task-uuid"), /numeric/);
});

test("question text precedes label status and a failed required post leaves status unchanged", async () => {
  const { feed, events, failQuestion } = fixture();
  await assert.rejects(
    feed.setStatus("7", { status: "needsInfo", question: "Actual question?" }),
    /summary/,
  );
  assert.deepEqual(events, []);
  failQuestion();
  await assert.rejects(
    feed.setStatus("7", {
      status: "needsInfo",
      summary: "summary",
      question: "Actual question?",
    }),
    /post failed/,
  );
  assert.deepEqual(events, ["Actual question?"]);
  const other = fixture();
  other.failLabels();
  await assert.rejects(
    other.feed.setStatus("7", {
      status: "needsInfo",
      summary: "summary",
      question: "Actual question?",
    }),
    /https:\/\/github.com\/question/,
  );
  assert.deepEqual(other.events.slice(0, 2), ["Actual question?", "status"]);
});

test("writes validate issues and recheck proposal ownership", async () => {
  const { feed, events, changePull } = fixture();
  await assert.rejects(feed.addReply("8", "hello"), /missing issue/);
  assert.deepEqual(events, []);
  assert.equal(
    await feed.addReply("7", "hello"),
    "https://github.com/question",
  );
  changePull({ ...proposal, headRepository: null });
  await assert.rejects(feed.updateProposalBody("9", "new"), /not owned/);
  assert.ok(!events.includes("update:new"));
});
