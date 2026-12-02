import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { test } from "node:test";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { StateStore, stateDir } from "../state/store.ts";
import { DEFAULT_CONFIG } from "../config/config.ts";
import type { Issue, PullRequest } from "../host/types.ts";
import type { FeedHost } from "./provider.ts";
import { createGitHubFeedWithHost } from "./github.ts";
import { GitHubHost } from "../host/github-gh.ts";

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
function fixture(
  instance = "https://github.com",
  config = DEFAULT_CONFIG,
  repoRoot = ".",
) {
  const events: string[] = [];
  let questionsFail = false;
  let labelFail = false;
  let extra = false;
  let pr: PullRequest = proposal;
  const host = {
    repository: async () => ({
      owner: "o",
      repo: "issues",
      defaultBranch: "main",
    }),
    feedRepositoryUrl: async () => `${instance}/o/issues`,
    pushRepository: async () => "o/code",
    listOpenIssues: async () =>
      extra ? [issue, { ...issue, number: 8 }] : [issue],
    listOpenPullRequests: async () => [],
    listIssuesSince: async () => [issue],
    listCommentsSince: async () => [],
    viewIssue: async (n: number) => {
      if (n !== 7 && !(n === 8 && extra)) throw Error("missing issue");
      return { ...issue, number: n };
    },
    feedIssue: async (n: number) => {
      if (n !== 7 && !(n === 8 && extra)) throw Error("missing issue");
      return {
        ...issue,
        number: n,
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
    feedPulls: async () => {
      events.push("fetch-pulls");
      return [
        pr,
        { ...proposal, number: 10, headRepository: "other/code" },
        { ...proposal, number: 11, headRepository: null },
      ];
    },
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
  } as unknown as FeedHost;
  const feed = createGitHubFeedWithHost({
    repoRoot,
    repository: "o/issues",
    instance,
    config,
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
    addIssue: () => {
      extra = true;
    },
    changePull: (value: PullRequest) => {
      pr = value;
    },
  };
}

test("GitHub Feed transport pages replies, rejects issue-as-PR and maps all PR states", async () => {
  const seen: string[] = [];
  const rawIssue = {
    ...issue,
    user: { login: "sam" },
    html_url: issue.url,
    created_at: issue.createdAt,
  };
  const rawPr = {
    number: 9,
    html_url: proposal.url,
    state: "closed",
    merged_at: "2026-02-01",
    draft: false,
    body: "body",
    head: { ref: proposal.headBranch, repo: { full_name: "o/code" } },
    base: { ref: "main" },
  };
  const host = new GitHubHost({
    repoRoot: ".",
    runner: async (_cmd, args) => {
      const endpoint = args.at(-1)!;
      seen.push(endpoint);
      const payload = endpoint.includes("/issues/7/comments")
        ? [
            [
              {
                id: 1,
                html_url: "https://github.com/c/1",
                user: { login: "sam" },
                body: "first",
                created_at: "t1",
              },
            ],
            [
              {
                id: 2,
                html_url: "https://github.com/c/2",
                user: { login: "sam" },
                body: "later",
                created_at: "t2",
              },
            ],
          ]
        : endpoint.endsWith("/issues/7")
          ? rawIssue
          : endpoint.endsWith("/issues/8")
            ? { ...rawIssue, pull_request: {} }
            : endpoint.includes("pulls?state=all")
              ? [[rawPr]]
              : endpoint.endsWith("/pulls/9")
                ? rawPr
                : {};
      return { code: 0, stdout: JSON.stringify(payload), stderr: "" };
    },
  });
  assert.deepEqual(
    (await host.feedIssue(7)).comments.map((c) => c.id),
    ["1", "2"],
  );
  await assert.rejects(host.feedIssue(8), /pull request/);
  assert.equal((await host.feedPulls())[0]?.state, "merged");
  assert.equal((await host.feedPull(9)).state, "merged");
  assert.ok(seen.includes("repos/{owner}/{repo}/pulls?state=all&per_page=100"));
});

test("GitHub feed lists tickets and details with associated owned proposals", async () => {
  const { feed } = fixture();
  assert.equal(feed.source, "github:https://github.com/o/issues");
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

test("an unrelated orphan PR cannot break another ticket detail", async () => {
  const { feed, changePull } = fixture();
  changePull({ ...proposal, headBranch: "agent/issue-999-old" });
  assert.deepEqual((await feed.getWorkItem("7")).proposals, []);
});

test("listing pages proposals only once for multiple issues", async () => {
  const { feed, events, addIssue } = fixture();
  addIssue();
  assert.deepEqual(
    (await feed.listWorkItems()).map((item) => item.id),
    ["7", "8"],
  );
  assert.deepEqual(events, ["fetch-pulls"]);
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
    /Status update failed after question https:\/\/github.com\/question.*label failed/,
  );
  assert.deepEqual(other.events.slice(0, 2), ["Actual question?", "status"]);
});

test("same native issue on different provider instances has distinct identity", () => {
  const first = fixture().feed;
  const second = fixture("https://other.example").feed;
  assert.notEqual(first.source, second.source);
});

test("local Feed posts the exact question before storing its URL; failures leave status unchanged", async () => {
  const root = await mkdtemp(join(tmpdir(), "feed-local-"));
  try {
    const config = {
      ...DEFAULT_CONFIG,
      workflow: { ...DEFAULT_CONFIG.workflow, stateTracking: "local" as const },
    };
    const { feed, events, failQuestion } = fixture(
      "https://github.com",
      config,
      root,
    );
    const store = new StateStore(
      join(
        stateDir(root),
        "feeds",
        createHash("sha256").update(feed.source).digest("hex"),
      ),
    );
    failQuestion();
    await assert.rejects(
      feed.setStatus("7", {
        status: "needsInfo",
        question: "actual?",
        summary: "brief",
      }),
      /post failed/,
    );
    assert.deepEqual(await store.readStatus(7), []);
    const other = fixture("https://github.com", config, root);
    await other.feed.setStatus("7", {
      status: "needsInfo",
      question: "actual?",
      summary: "brief",
    });
    assert.deepEqual(other.events, ["actual?"]);
    assert.equal(
      (await store.readStatus(7))[0]?.questionUrl,
      "https://github.com/question",
    );
    assert.deepEqual(await new StateStore(stateDir(root)).readStatus(7), []);
    assert.deepEqual(events, ["actual?"]);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test("local Feed status does not cross provider instances with the same repository name", async () => {
  const root = await mkdtemp(join(tmpdir(), "feed-local-sources-"));
  try {
    const config = {
      ...DEFAULT_CONFIG,
      workflow: { ...DEFAULT_CONFIG.workflow, stateTracking: "local" as const },
    };
    const first = fixture("https://github.com", config, root).feed;
    const second = fixture("https://other.example", config, root).feed;
    await first.setStatus("7", { status: "needsInfo", summary: "one" });
    assert.equal((await second.getWorkItem("7")).status, "untriaged");
    await second.setStatus("7", { status: "done", summary: "two" });
    assert.equal((await first.getWorkItem("7")).status, "needsInfo");
    assert.deepEqual(await new StateStore(stateDir(root)).readStatus(7), []);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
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

test("provider rejects unsupported canonical writes without making a Host call", async () => {
  const { feed, events } = fixture();
  await assert.rejects(
    feed.create({
      kind: "comment",
      parent: { source: feed.source, kind: "request", id: "7" },
      body: "reply",
    }),
    /unsupported/i,
  );
  await assert.rejects(
    feed.update(
      { source: feed.source, kind: "request", id: "7" },
      { status: "ready" },
    ),
    /unsupported/i,
  );
  assert.deepEqual(events, []);
});
