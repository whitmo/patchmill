import { bundleFeed } from "../../feed/bundle.ts";
import assert from "node:assert/strict";
import { mkdtemp, readdir, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, relative } from "node:path";
import { test } from "node:test";
import { DEFAULT_CONFIG } from "../../config/config.ts";
import type {
  Feed,
  FeedItem,
  Request,
  Comment,
  Proposal,
} from "../../feed/types.ts";
import type { WorktreeInput } from "../git.ts";
import type { PhaseLaunch, PhaseRun } from "../launch.ts";
import { FeedQueue } from "./queue.ts";
import { FeedPublication, type ProposalRoute } from "./publication.ts";
import { runOneFeedItem } from "./run.ts";

const request: Request = {
  kind: "request",
  ref: { source: "github:o/repo", kind: "request", id: "../../outside?" },
  title: "Task",
  body: "work",
  author: "human",
  createdAt: "2026-01-01",
  revision: "one",
  state: "open",
  status: "ready",
};
const comment: Comment = {
  kind: "comment",
  ref: { source: request.ref.source, kind: "comment", id: "r1" },
  parent: request.ref,
  author: "reviewer",
  body: "related context",
  createdAt: "2026-01-02",
  revision: "one",
};
const done: PhaseRun = {
  result: { ok: true, result: { status: "done", summary: "code ready" } },
  session: { exitCode: 0, timedOut: false, aborted: false },
};
async function setup() {
  const root = await mkdtemp(join(tmpdir(), "feed-run-"));
  const calls: string[] = [];
  const worktrees: WorktreeInput[] = [];
  const launches: PhaseLaunch[] = [];
  let failStatus = false;
  let interrupt = false;
  const feed: Feed = {
    source: request.ref.source,
    describe: () => ({ read: ["request", "comment"], write: ["request"] }),
    list: async () => ({ items: [request, comment] }),
    get: async () => request,
    create: async () => {
      throw Error("unused");
    },
    update: async (_ref, change) => {
      calls.push(`status:${change.status}`);
      if (failStatus) throw Error("status unavailable");
      return request;
    },
  };
  const git = {
    fetch: async () => {
      calls.push("fetch");
    },
    remoteDefaultBranch: async () => "main",
    ensureWorktree: async (input: WorktreeInput) => {
      worktrees.push(input);
      return "created" as const;
    },
  };
  const launch = async (input: PhaseLaunch): Promise<PhaseRun> => {
    launches.push(input);
    if (interrupt) throw Error("interrupted");
    return done;
  };
  const deps = {
    feed,
    git,
    launch,
    queue: new FeedQueue(root),
    repoRoot: root,
    config: {
      ...DEFAULT_CONFIG,
      paths: { ...DEFAULT_CONFIG.paths, worktreeDir: ".agents/worktrees" },
    },
  };
  return {
    root,
    calls,
    worktrees,
    launches,
    deps,
    failStatus: () => {
      failStatus = true;
    },
    interrupt: (value: boolean) => {
      interrupt = value;
    },
  };
}

test("ready request runs in a safe worktree with Feed context and no numeric issue", async () => {
  const f = await setup();
  try {
    const outcome = await runOneFeedItem(request.ref, f.deps, {});
    assert.equal(outcome.status, "ready-to-publish");
    assert.equal(f.worktrees.length, 1);
    const input = f.worktrees[0]!;
    assert.ok(relative(f.root, input.path).startsWith(".agents/worktrees/"));
    assert.ok(!input.path.includes(".."));
    assert.match(input.branch, /^agent\/feed-request-/);
    assert.match(f.launches[0]!.envelope, /related context/);
    assert.match(f.launches[0]!.envelope, /github:o\/repo/);
    assert.deepEqual(f.calls, ["status:inProgress", "fetch"]);
    assert.equal(await f.deps.queue.next(), null);
  } finally {
    await rm(f.root, { recursive: true, force: true });
  }
});

test("interruption keeps pending intake and resumes existing worktree without duplicate status write", async () => {
  const f = await setup();
  try {
    f.interrupt(true);
    await assert.rejects(
      runOneFeedItem(request.ref, f.deps, {}),
      /interrupted/,
    );
    assert.deepEqual((await f.deps.queue.next())?.ref, request.ref);
    f.interrupt(false);
    const outcome = await runOneFeedItem(
      request.ref,
      { ...f.deps, queue: new FeedQueue(f.root) },
      {},
    );
    assert.equal(outcome.status, "ready-to-publish");
    assert.equal(
      f.calls.filter((call) => call === "status:inProgress").length,
      1,
    );
    assert.deepEqual(f.worktrees[0], f.worktrees[1]);
    assert.match(f.launches[1]!.envelope, /Resume/i);
  } finally {
    await rm(f.root, { recursive: true, force: true });
  }
});

test("status write failure stops before Git/Pi and leaves work queued", async () => {
  const f = await setup();
  try {
    f.failStatus();
    await assert.rejects(
      runOneFeedItem(request.ref, f.deps, {}),
      /status unavailable/,
    );
    assert.deepEqual(f.calls, ["status:inProgress"]);
    assert.equal(f.launches.length, 0);
    assert.deepEqual((await f.deps.queue.next())?.ref, request.ref);
  } finally {
    await rm(f.root, { recursive: true, force: true });
  }
});

test("empty intake returns no-work without touching the Feed", async () => {
  const f = await setup();
  try {
    assert.deepEqual(await runOneFeedItem(null, f.deps, {}), {
      status: "no-work",
    });
    assert.deepEqual(f.calls, []);
  } finally {
    await rm(f.root, { recursive: true, force: true });
  }
});

test("a source status revision change does not strand an interrupted work attempt", async () => {
  const f = await setup();
  try {
    let changed = false;
    const updated: Request = {
      ...request,
      status: "inProgress",
      revision: "two",
    };
    f.deps.feed.get = async () => (changed ? updated : request);
    f.deps.feed.update = async () => {
      changed = true;
      return updated;
    };
    f.interrupt(true);
    await assert.rejects(
      runOneFeedItem(request.ref, f.deps, {}),
      /interrupted/,
    );
    f.interrupt(false);
    assert.equal(
      (
        await runOneFeedItem(
          request.ref,
          { ...f.deps, queue: new FeedQueue(f.root) },
          {},
        )
      ).status,
      "ready-to-publish",
    );
    assert.equal(await f.deps.queue.next(), null);
  } finally {
    await rm(f.root, { recursive: true, force: true });
  }
});

test("a corrupted run record cannot redirect Git to another worktree", async () => {
  const f = await setup();
  try {
    f.interrupt(true);
    await assert.rejects(
      runOneFeedItem(request.ref, f.deps, {}),
      /interrupted/,
    );
    const dir = join(f.root, ".patchmill/state/feed/runs");
    const path = join(dir, (await readdir(dir))[0]!);
    const row = JSON.parse(await readFile(path, "utf8"));
    await writeFile(
      path,
      JSON.stringify({ ...row, worktree: "/tmp/another-worktree" }),
    );
    f.interrupt(false);
    await assert.rejects(
      runOneFeedItem(request.ref, f.deps, {}),
      /invalid.*run|worktree/i,
    );
    assert.equal(f.worktrees.length, 1);
  } finally {
    await rm(f.root, { recursive: true, force: true });
  }
});

function publicationFor(f: Awaited<ReturnType<typeof setup>>) {
  const published: FeedItem[] = [];
  const target: Feed = {
    source: "github:o/code",
    describe: () => ({ read: ["proposal"], write: ["proposal"] }),
    list: async () => ({ items: published }),
    get: async () => {
      throw Error("unused");
    },
    update: async () => {
      throw Error("unused");
    },
    create: async (input) => {
      if (input.kind !== "proposal") throw Error("unexpected write");
      const created: Proposal = {
        kind: "proposal",
        ref: { source: "github:o/code", kind: "proposal", id: "41" },
        request: input.request,
        title: input.title,
        body: input.body,
        author: "bot",
        createdAt: "2026-01-03",
        revision: "one",
        state: "open",
        draft: true,
        headRepository: input.headRepository,
        headBranch: input.headBranch,
        baseBranch: input.baseBranch,
      };
      published.push(created);
      return created;
    },
  };
  const publication = new FeedPublication(f.root, [target], {
    hasUncommittedChanges: async () => false,
    pushPlanningHead: async () => {},
  });
  const route: ProposalRoute = {
    destination: target.source,
    headRepository: "o/code",
    baseBranch: "main",
    title: "Task",
    hold: true,
  };
  return { publication, route, published };
}

test("held route is selected before the worker runs and remains held after restart", async () => {
  const f = await setup();
  try {
    const pub = publicationFor(f);
    f.deps.publication = pub.publication;
    f.interrupt(true);
    await assert.rejects(
      runOneFeedItem(request.ref, f.deps, { route: pub.route }),
      /interrupted/,
    );
    assert.equal(
      (await pub.publication.route(request.ref))?.destination,
      pub.route.destination,
    );
    f.interrupt(false);
    const result = await runOneFeedItem(
      request.ref,
      { ...f.deps, queue: new FeedQueue(f.root) },
      {},
    );
    assert.equal(result.status, "ready-to-publish");
    assert.equal(pub.published.length, 0);
    assert.equal(
      (await pub.publication.releaseProposal(request.ref)).kind,
      "proposal",
    );
    assert.equal(pub.published.length, 1);
  } finally {
    await rm(f.root, { recursive: true, force: true });
  }
});

test("an explicit no-hold route publishes only after successful work", async () => {
  const f = await setup();
  try {
    const pub = publicationFor(f);
    f.deps.publication = pub.publication;
    const result = await runOneFeedItem(request.ref, f.deps, {
      route: { ...pub.route, hold: false },
    });
    assert.equal(result.status, "published");
    assert.equal(pub.published.length, 1);
  } finally {
    await rm(f.root, { recursive: true, force: true });
  }
});

test("direct agent PR on a held route fails rather than claiming a held candidate", async () => {
  const f = await setup();
  try {
    const pub = publicationFor(f);
    f.deps.publication = pub.publication;
    f.deps.launch = async (input) => {
      pub.published.push({
        kind: "proposal",
        ref: { source: pub.route.destination, kind: "proposal", id: "99" },
        title: "Unauthorized",
        body: "agent posted",
        author: "bot",
        createdAt: "2026-01-03",
        revision: "one",
        state: "open",
        draft: true,
        headRepository: "o/code",
        headBranch: input.worktree.split("/").pop()!.replace(/^/, "agent/"),
        baseBranch: "main",
      });
      return done;
    };
    await assert.rejects(
      runOneFeedItem(request.ref, f.deps, { route: pub.route }),
      /unsolicited.*PR/i,
    );
    assert.deepEqual((await f.deps.queue.next())?.ref, request.ref);
  } finally {
    await rm(f.root, { recursive: true, force: true });
  }
});

test("a bundled intake can run an item from a member source", async () => {
  const f = await setup();
  try {
    f.deps.feed = bundleFeed([f.deps.feed]);
    assert.equal(
      (await runOneFeedItem(request.ref, f.deps, {})).status,
      "ready-to-publish",
    );
  } finally {
    await rm(f.root, { recursive: true, force: true });
  }
});

test("Feed dry-run leaves no publication route or work attempt behind", async () => {
  const f = await setup();
  try {
    const pub = publicationFor(f);
    f.deps.publication = pub.publication;
    assert.equal(
      (
        await runOneFeedItem(request.ref, f.deps, {
          route: pub.route,
          dryRun: true,
        })
      ).status,
      "dry-run",
    );
    assert.equal(await pub.publication.route(request.ref), undefined);
    assert.equal(f.worktrees.length, 0);
  } finally {
    await rm(f.root, { recursive: true, force: true });
  }
});

test("two supervised attempts cannot launch the same Feed item concurrently", async () => {
  const f = await setup();
  let unblock = () => {};
  try {
    let started = () => {};
    const entered = new Promise<void>((resolve) => {
      started = resolve;
    });
    const waiting = new Promise<void>((resolve) => {
      unblock = resolve;
    });
    f.deps.launch = async () => {
      started();
      await waiting;
      return done;
    };
    const first = runOneFeedItem(request.ref, f.deps, {});
    await entered;
    const second = assert.rejects(
      runOneFeedItem(request.ref, f.deps, {}),
      /lock held/i,
    );
    await new Promise((resolve) => setTimeout(resolve, 15));
    unblock();
    assert.equal((await first).status, "ready-to-publish");
    await second;
    assert.equal(f.worktrees.length, 1);
  } finally {
    unblock();
    await rm(f.root, { recursive: true, force: true });
  }
});

test("a read-only specification Feed can run using local state without writing source status", async () => {
  const f = await setup();
  try {
    const base = f.deps.feed;
    f.deps.feed = {
      ...base,
      describe: () => ({ read: ["request"], write: [] }),
      update: async () => {
        throw Error("read-only Feed update attempted");
      },
    };
    assert.equal(
      (await runOneFeedItem(request.ref, f.deps, {})).status,
      "ready-to-publish",
    );
    assert.equal(f.worktrees.length, 1);
  } finally {
    await rm(f.root, { recursive: true, force: true });
  }
});

test("bundle write capability does not override a read-only member's status policy", async () => {
  const f = await setup();
  try {
    const base = f.deps.feed;
    const readOnly: Feed = {
      ...base,
      describe: () => ({ read: ["request"], write: [] }),
      update: async () => {
        throw Error("read-only member status update attempted");
      },
    };
    const writable: Feed = {
      ...base,
      source: "local:other",
      describe: () => ({ read: ["request"], write: ["request"] }),
      list: async () => ({ items: [] }),
      get: async () => {
        throw Error("wrong source");
      },
    };
    f.deps.feed = bundleFeed([readOnly, writable]);
    assert.equal(
      (await runOneFeedItem(request.ref, f.deps, {})).status,
      "ready-to-publish",
    );
  } finally {
    await rm(f.root, { recursive: true, force: true });
  }
});
