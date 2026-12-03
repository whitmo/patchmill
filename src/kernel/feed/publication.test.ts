import { execFileSync } from "node:child_process";
import { loadFeed } from "../../feed/factory.ts";
import { bundleFeed } from "../../feed/bundle.ts";
import assert from "node:assert/strict";
import { mkdir, mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { test } from "node:test";
import type {
  Feed,
  FeedItem,
  FeedCreate,
  Request,
  Proposal,
  Comment,
} from "../../feed/types.ts";
import { FeedQueue } from "./queue.ts";
import { feedRunBranch } from "./identity.ts";
import { Provenance } from "./provenance.ts";
import { FeedPublication, type ProposalRoute } from "./publication.ts";

const origin: Request = {
  kind: "request",
  ref: { source: "local:specs", kind: "request", id: "story-7" },
  title: "Feature",
  body: "needs work",
  author: "human",
  createdAt: "2026-01-01",
  revision: "one",
  state: "open",
  status: "ready",
};
const destination = "github:https://github.com/o/code";
const branch = feedRunBranch(origin.ref);
const route: ProposalRoute = {
  destination,
  headRepository: "o/code",
  baseBranch: "main",
  title: "Feature",
  hold: true,
};

async function setup() {
  const root = await mkdtemp(join(tmpdir(), "feed-publish-"));
  const calls: string[] = [];
  const proposals: FeedItem[] = [];
  const target: Feed = {
    source: destination,
    describe: () => ({ read: ["proposal", "comment"], write: ["proposal"] }),
    list: async () => ({ items: proposals }),
    get: async () => {
      throw Error("unused");
    },
    update: async () => {
      throw Error("unused");
    },
    create: async (input: FeedCreate) => {
      if (input.kind !== "proposal") throw Error("only proposals");
      calls.push(`create:${input.headBranch}`);
      const created: Proposal = {
        kind: "proposal",
        ref: { source: destination, kind: "proposal", id: "41" },
        request: input.request,
        title: input.title,
        body: input.body,
        author: "bot",
        createdAt: "2026-01-02",
        revision: "one",
        state: "open",
        draft: input.draft,
        headRepository: input.headRepository,
        headBranch: input.headBranch,
        baseBranch: input.baseBranch,
      };
      proposals.push(created);
      return created;
    },
  };
  const git = {
    hasUncommittedChanges: async () => false,
    pushPlanningHead: async (_worktree: string, head: string) => {
      calls.push(`push:${head}`);
    },
  };
  const publication = new FeedPublication(root, [target], git);
  return { root, calls, target, proposals, publication };
}

test("holding a candidate creates no PR; explicit release posts once to the chosen Feed", async () => {
  const f = await setup();
  try {
    await f.publication.selectRoute(origin.ref, route);
    await f.publication.recordProposal(
      origin.ref,
      branch,
      "implementation summary",
      route,
    );
    assert.deepEqual(f.calls, []);
    const released = await f.publication.releaseProposal(origin.ref);
    assert.deepEqual(released.ref, {
      source: destination,
      kind: "proposal",
      id: "41",
    });
    assert.deepEqual(f.calls, [`push:${branch}`, `create:${branch}`]);
    assert.ok(released.body.includes("<!-- patchmill-feed:"));
    assert.deepEqual(
      (await f.publication.releaseProposal(origin.ref)).ref,
      released.ref,
    );
    assert.deepEqual(f.calls, [`push:${branch}`, `create:${branch}`]);
  } finally {
    await rm(f.root, { recursive: true, force: true });
  }
});

test("an invalid destination stops before either a push or Feed write", async () => {
  const f = await setup();
  try {
    await assert.rejects(
      f.publication.selectRoute(origin.ref, {
        ...route,
        destination: "unknown",
      }),
      /destination/i,
    );
    await assert.rejects(
      f.publication.recordProposal(origin.ref, branch, "code", {
        ...route,
        destination: "unknown",
      }),
      /destination/i,
    );
    await assert.rejects(
      f.publication.selectRoute(origin.ref, {
        ...route,
        worktree: "/tmp/unrelated",
      }),
      /worktree/i,
    );
    assert.deepEqual(f.calls, []);
  } finally {
    await rm(f.root, { recursive: true, force: true });
  }
});

test("restart retains destination and hold choice; later changes require explicit release override", async () => {
  const f = await setup();
  try {
    await f.publication.selectRoute(origin.ref, route);
    const resumed = new FeedPublication(f.root, [f.target], {
      hasUncommittedChanges: async () => false,
      pushPlanningHead: async (_worktree, head) => {
        f.calls.push(`push:${head}`);
      },
    });
    assert.deepEqual(await resumed.route(origin.ref), route);
    await assert.rejects(
      resumed.selectRoute(origin.ref, { ...route, hold: false }),
      /route.*selected/i,
    );
    await resumed.recordProposal(origin.ref, branch, "code", route);
    assert.deepEqual(f.calls, []);
  } finally {
    await rm(f.root, { recursive: true, force: true });
  }
});

test("crash after source write reconciles marker and defers own PR, not external feedback", async () => {
  const f = await setup();
  try {
    await f.publication.recordProposal(origin.ref, branch, "code", route);
    f.proposals.push({
      kind: "comment",
      ref: { source: destination, kind: "comment", id: "review:41:2" },
      parent: { source: destination, kind: "proposal", id: "41" },
      author: "reviewer",
      body: "please fix",
      createdAt: "2026-01-03",
      revision: "one",
    } satisfies Comment);
    const released = await f.publication.releaseProposal(origin.ref);
    const queue = new FeedQueue(f.root, new Provenance(f.root));
    await queue.ingest(f.proposals);
    assert.equal((await queue.next())?.kind, "comment");
    await queue.decide(
      f.proposals.find((entry) => entry.kind === "comment")!.ref,
      "one",
      "act",
    );
    assert.equal(await queue.next(), null);
    assert.equal(await new Provenance(f.root).isOwn(released.ref), true);
  } finally {
    await rm(f.root, { recursive: true, force: true });
  }
});

test("unsolicited agent PR on the selected branch is detected before claiming a held run", async () => {
  const f = await setup();
  try {
    await f.publication.selectRoute(origin.ref, route);
    const snapshot = await f.publication.snapshot(branch);
    f.proposals.push({
      kind: "proposal",
      ref: { source: destination, kind: "proposal", id: "99" },
      title: "Oops",
      body: "agent wrote directly",
      author: "bot",
      createdAt: "2026-01-03",
      revision: "one",
      state: "open",
      draft: true,
      headRepository: "o/code",
      headBranch: branch,
      baseBranch: "main",
    } satisfies Proposal);
    await assert.rejects(
      f.publication.assertNoUnsolicited(branch, snapshot),
      /unsolicited.*PR/i,
    );
  } finally {
    await rm(f.root, { recursive: true, force: true });
  }
});

test("lost source response is recovered by origin marker without another PR create", async () => {
  const f = await setup();
  try {
    await f.publication.recordProposal(origin.ref, branch, "code", route);
    const create = f.target.create.bind(f.target);
    f.target.create = async (input) => {
      const result = await create(input);
      throw Error(`response lost after posting ${result.ref.id}`);
    };
    await assert.rejects(
      f.publication.releaseProposal(origin.ref),
      /response lost/,
    );
    const resumed = new FeedPublication(f.root, [f.target], {
      hasUncommittedChanges: async () => false,
      pushPlanningHead: async (_worktree, head) => {
        f.calls.push(`push:${head}`);
      },
    });
    const found = await resumed.releaseProposal(origin.ref);
    assert.equal(found.ref.id, "41");
    assert.equal(
      f.calls.filter((call) => call.startsWith("create:")).length,
      1,
    );
    assert.equal(await new Provenance(f.root).isOwn(found.ref), true);
  } finally {
    await rm(f.root, { recursive: true, force: true });
  }
});

test("release cannot redirect a held branch to an external worktree", async () => {
  const f = await setup();
  try {
    await f.publication.recordProposal(origin.ref, branch, "code", route);
    await assert.rejects(
      f.publication.releaseProposal(origin.ref, { worktree: "/tmp/unrelated" }),
      /worktree/i,
    );
    assert.deepEqual(f.calls, []);
  } finally {
    await rm(f.root, { recursive: true, force: true });
  }
});

test("unsolicited PR detection searches all Feed pages", async () => {
  const f = await setup();
  try {
    await f.publication.selectRoute(origin.ref, route);
    const before = await f.publication.snapshot(branch);
    const original = f.target.list.bind(f.target);
    f.target.list = async (cursor) =>
      cursor === "more" ? original() : { items: [], cursor: "more" };
    f.proposals.push({
      kind: "proposal",
      ref: { source: destination, kind: "proposal", id: "88" },
      title: "Direct",
      body: "unauthorized",
      author: "agent",
      createdAt: "2026-01-02",
      revision: "one",
      state: "open",
      draft: true,
      headRepository: "o/code",
      headBranch: branch,
      baseBranch: "main",
    });
    await assert.rejects(
      f.publication.assertNoUnsolicited(branch, before),
      /unsolicited.*PR/i,
    );
  } finally {
    await rm(f.root, { recursive: true, force: true });
  }
});

test("kernel rejects a proposal branch that is not owned by the Feed run", async () => {
  const f = await setup();
  try {
    await assert.rejects(
      f.publication.recordProposal(
        origin.ref,
        "agent/feed-request-other-abcd",
        "code",
        route,
      ),
      /branch/i,
    );
    assert.deepEqual(f.calls, []);
  } finally {
    await rm(f.root, { recursive: true, force: true });
  }
});

test("a proposal cannot target a bundle whose created item belongs to a member source", async () => {
  const f = await setup();
  try {
    const bundle = bundleFeed([f.target]);
    const pub = new FeedPublication(
      f.root,
      [bundle],
      {} as ConstructorParameters<typeof FeedPublication>[2],
    );
    await assert.rejects(
      pub.selectRoute(origin.ref, { ...route, destination: bundle.source }),
      /bundle|concrete Feed/i,
    );
  } finally {
    await rm(f.root, { recursive: true, force: true });
  }
});

test("held publication releases to a dstask proposal task without a hosted PR", async () => {
  const root = await mkdtemp(join(tmpdir(), "feed-dstask-release-"));
  try {
    const checkout = join(root, "task-store");
    await mkdir(checkout);
    const git = (...args: string[]) =>
      execFileSync("git", ["-C", checkout, ...args]);
    git("init", "-q", "-b", "pm-review");
    git("config", "user.name", "Test");
    git("config", "user.email", "example@example.invalid");
    const feed = loadFeed({
      repoRoot: root,
      plugin: resolve(
        import.meta.dirname,
        "../../../extensions/dstask-feed/plugin.cjs",
      ),
      options: {
        repo: checkout,
        branch: "pm-review",
        context: "pm-test",
        source: "dstask:review",
      },
    });
    const calls: string[] = [];
    const publication = new FeedPublication(root, [feed], {
      hasUncommittedChanges: async () => false,
      pushPlanningHead: async (_worktree: string, value: string) => {
        calls.push(value);
      },
    } as ConstructorParameters<typeof FeedPublication>[2]);
    await publication.recordProposal(origin.ref, branch, "Review this branch", {
      ...route,
      destination: feed.source,
    });
    const created = await publication.releaseProposal(origin.ref);
    assert.equal(created.kind, "proposal");
    assert.equal(created.ref.source, feed.source);
    assert.deepEqual(calls, [branch]);
    assert.equal((await feed.get(created.ref)).body, created.body);
    assert.equal(
      (await publication.releaseProposal(origin.ref)).ref.id,
      created.ref.id,
    );
    assert.equal(
      (await feed.list()).items.filter((item) => item.kind === "proposal")
        .length,
      1,
    );
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});
