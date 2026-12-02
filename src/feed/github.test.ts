import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { feedKey } from "./types.ts";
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
const proposal: PullRequest & {
  title: string;
  author: string;
  createdAt: string;
} = {
  title: "Implementation",
  author: "developer",
  createdAt: "2026-01-03",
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
  let closed = false;
  let pr: typeof proposal = proposal;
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
    listIssuesSince: async () =>
      closed
        ? [issue, { ...issue, number: 8, state: "closed" as const }]
        : [issue],
    listCommentsSince: async () => [],
    viewIssue: async (n: number) => {
      if (n !== 7 && !(n === 8 && (extra || closed)))
        throw Error("missing issue");
      return {
        ...issue,
        number: n,
        state: n === 8 && closed ? ("closed" as const) : issue.state,
      };
    },
    feedIssue: async (n: number) => {
      if (n !== 7 && !(n === 8 && (extra || closed)))
        throw Error("missing issue");
      return {
        ...issue,
        number: n,
        state: n === 8 && closed ? ("closed" as const) : issue.state,
        comments: [
          {
            id: n === 8 ? "c8" : "c1",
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
    feedPullComments: async (n: number) =>
      n === 9
        ? [
            {
              id: "c9",
              category: "discussion",
              author: "alice",
              body: "PR discussion",
              createdAt: "2026-01-03",
              url: "https://github.com/comment/9",
            },
            {
              id: "r9",
              category: "review",
              author: "bob",
              body: "Review feedback",
              createdAt: "2026-01-04",
              url: "https://github.com/review/9",
            },
          ]
        : [],
    feedPull: async (n: number) => {
      if (n === 9) return pr;
      if (n === 10) return { ...pr, number: 10, headRepository: "other/code" };
      if (n === 11) return { ...pr, number: 11, headRepository: null };
      throw Error("not a PR");
    },
    feedCreateIssue: async (title: string, body: string) => {
      events.push(`feed-create-request:${title}`);
      return { ...issue, number: 55, title, body };
    },
    feedCreateComment: async (n: number, body: string) => {
      events.push(`feed-create-comment:${n}`);
      return {
        id: "456",
        author: "developer",
        body,
        createdAt: "2026-01-05",
        url: "https://github.com/comment/456",
      };
    },
    feedCreatePull: async (input: {
      title: string;
      body: string;
      headBranch: string;
      baseBranch: string;
      draft: boolean;
    }) => {
      events.push(`feed-create-proposal:${input.title}`);
      return {
        ...proposal,
        number: 57,
        title: input.title,
        body: input.body,
        headBranch: input.headBranch,
        baseBranch: input.baseBranch,
        draft: input.draft,
      };
    },
    feedUpdateIssue: async (
      n: number,
      change: { body?: string; state?: "open" | "closed" | "merged" },
    ) => {
      events.push(`feed-update-request:${n}`);
      return {
        ...issue,
        body: change.body ?? issue.body,
        state:
          change.state === "closed" ? ("closed" as const) : ("open" as const),
      };
    },
    feedUpdateComment: async (_id: string, body: string) => {
      events.push(`feed-update-comment:${body}`);
      return {
        id: "c1",
        author: "sam",
        body,
        createdAt: "2026-01-01",
        url: "https://github.com/comment/1",
      };
    },
    feedUpdatePull: async (
      n: number,
      change: {
        body?: string;
        state?: "open" | "closed" | "merged";
        draft?: boolean;
      },
    ) => {
      events.push(`feed-update-proposal:${n}`);
      pr = {
        ...pr,
        body: change.body ?? pr.body,
        draft: change.draft ?? pr.draft,
        state: change.state === "closed" ? "closed" : pr.state,
      };
      return pr;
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
    addClosedIssue: () => {
      closed = true;
    },
    changePull: (value: typeof proposal) => {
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

test("provider rejects foreign Feed writes without making a Host call", async () => {
  const { feed, events } = fixture();
  await assert.rejects(
    feed.create({
      kind: "comment",
      parent: { source: "foreign", kind: "request", id: "7" },
      body: "reply",
    }),
    /source/i,
  );
  await assert.rejects(
    feed.update(
      { source: "foreign", kind: "request", id: "7" },
      { status: "ready" },
    ),
    /source/i,
  );
  assert.deepEqual(events, []);
});

test("canonical hosted list keeps requests, comments and proposals distinct", async () => {
  const { feed } = fixture();
  const { items } = await feed.list();
  assert.ok(
    items.some((entry) => entry.kind === "request" && entry.ref.id === "7"),
  );
  assert.ok(
    items.some(
      (entry) => entry.kind === "comment" && entry.ref.id === "issue:c1",
    ),
  );
  const pr = items.find(
    (entry) => entry.kind === "proposal" && entry.ref.id === "9",
  );
  assert.equal(pr?.kind === "proposal" && pr.title, "Implementation");
  assert.equal(pr?.author, "developer");
  assert.equal(pr?.createdAt, "2026-01-03");
  const foreign = items.find(
    (entry) => entry.kind === "proposal" && entry.ref.id === "10",
  );
  assert.equal(foreign?.kind === "proposal" && foreign.request, undefined);
  const discussion = items.find(
    (entry) => entry.kind === "comment" && entry.ref.id === "issue:c9",
  );
  const review = items.find(
    (entry) => entry.kind === "comment" && entry.ref.id === "review:9:r9",
  );
  assert.equal(
    discussion?.kind === "comment" && discussion.parent.kind,
    "proposal",
  );
  assert.equal(review?.kind === "comment" && review.parent.id, "9");
  assert.notEqual(
    feedKey({ source: feed.source, kind: "request", id: "9" }),
    feedKey({ source: feed.source, kind: "proposal", id: "9" }),
  );
  assert.equal(
    (await feed.get({ source: feed.source, kind: "comment", id: "issue:c1" }))
      .kind,
    "comment",
  );
});

test("GitHub canonical writes return created identities and preserve failure boundaries", async () => {
  const { feed, events } = fixture();
  const request = { source: feed.source, kind: "request" as const, id: "7" };
  const comment = await feed.create({
    kind: "comment",
    parent: request,
    body: "Need detail",
  });
  assert.equal(comment.ref.id, "issue:456");
  assert.equal(comment.kind === "comment" && comment.parent.id, "7");
  const proposal = await feed.create({
    kind: "proposal",
    request,
    title: "Change",
    body: "work",
    headRepository: "o/code",
    headBranch: "agent/issue-7-change",
    baseBranch: "main",
    draft: true,
  });
  assert.equal(proposal.kind, "proposal");
  assert.equal(proposal.ref.id, "57");
  assert.deepEqual(events, [
    "feed-create-comment:7",
    "feed-create-proposal:Change",
  ]);
  await assert.rejects(
    feed.update(request, { expectedRevision: "stale", body: "new" }),
    /revision/i,
  );
  assert.deepEqual(
    events.filter((event) => event.startsWith("feed-")),
    ["feed-create-comment:7", "feed-create-proposal:Change"],
  );
});

test("canonical hosted updates keep status and proposal lifecycle distinct", async () => {
  const { feed, events } = fixture();
  const request = { source: feed.source, kind: "request" as const, id: "7" };
  const updated = await feed.update(request, {
    body: "revised",
    status: "ready",
  });
  assert.equal(updated.kind === "request" && updated.body, "revised");
  assert.equal(updated.kind === "request" && updated.status, "ready");
  const proposal = await feed.update(
    { source: feed.source, kind: "proposal", id: "9" },
    { draft: false, body: "published" },
  );
  assert.equal(proposal.kind === "proposal" && proposal.draft, false);
  assert.equal(proposal.kind === "proposal" && proposal.body, "published");
  assert.ok(events.includes("feed-update-request:7"));
  assert.ok(events.includes("feed-update-proposal:9"));
});

test("GitHub edits issue discussions but rejects unsupported review writes", async () => {
  const { feed, events } = fixture();
  const changed = await feed.update(
    { source: feed.source, kind: "comment", id: "issue:c1" },
    { body: "clarified" },
  );
  assert.equal(changed.body, "clarified");
  assert.equal(changed.ref.id, "issue:c1");
  assert.ok(events.includes("feed-update-comment:clarified"));
  await assert.rejects(
    feed.update(
      { source: feed.source, kind: "comment", id: "review:9:r9" },
      { body: "no" },
    ),
    /unsupported/i,
  );
  assert.equal(
    events.filter((event) => event.startsWith("feed-update-comment")).length,
    1,
  );
});

test("canonical hosted Feed can list and revisit closed issue comments", async () => {
  const { feed, addClosedIssue } = fixture();
  addClosedIssue();
  const items = (await feed.list()).items;
  assert.ok(
    items.some(
      (entry) =>
        entry.kind === "request" &&
        entry.ref.id === "8" &&
        entry.state === "closed",
    ),
  );
  const ref = { source: feed.source, kind: "comment" as const, id: "issue:c8" };
  assert.equal((await feed.get(ref)).kind, "comment");
});

test("canonical listing fetches proposals once rather than per issue", async () => {
  const { feed, events, addIssue } = fixture();
  addIssue();
  await feed.list();
  assert.equal(events.filter((event) => event === "fetch-pulls").length, 1);
});
