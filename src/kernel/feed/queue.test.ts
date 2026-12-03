import assert from "node:assert/strict";
import { mkdtemp, readdir, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { FeedQueue } from "./queue.ts";
import { Provenance } from "./provenance.ts";
import type {
  Request,
  Proposal,
  Comment,
  FeedCreate,
} from "../../feed/types.ts";

const origin: Request = {
  kind: "request",
  ref: { source: "github:o/repo", kind: "request", id: "7" },
  title: "Task",
  body: "work",
  author: "human",
  createdAt: "2026-01-01",
  revision: "one",
  state: "open",
  status: "ready",
};
const proposal: Proposal = {
  kind: "proposal",
  ref: { source: origin.ref.source, kind: "proposal", id: "9" },
  request: origin.ref,
  title: "Code",
  body: "changes",
  author: "agent",
  createdAt: "2026-01-03",
  revision: "first",
  state: "open",
  draft: true,
  headRepository: "o/repo",
  headBranch: "agent/issue-7-work",
  baseBranch: "main",
};
const review: Comment = {
  kind: "comment",
  ref: { source: origin.ref.source, kind: "comment", id: "review:9:8" },
  parent: proposal.ref,
  author: "reviewer",
  body: "fix this",
  createdAt: "2026-01-04",
  revision: "first",
};
const write: FeedCreate = {
  kind: "proposal",
  request: origin.ref,
  title: proposal.title,
  body: proposal.body,
  headRepository: proposal.headRepository,
  headBranch: proposal.headBranch,
  baseBranch: proposal.baseBranch,
  draft: true,
};

test("queue persists decisions and reconsiders a changed revision after restart", async () => {
  const root = await mkdtemp(join(tmpdir(), "feed-queue-"));
  try {
    const queue = new FeedQueue(root);
    await queue.ingest([origin]);
    assert.deepEqual((await new FeedQueue(root).next())?.ref, origin.ref);
    await queue.decide(origin.ref, "one", "defer");
    assert.equal(await new FeedQueue(root).next(), null);
    await queue.ingest([{ ...origin, revision: "two", body: "changed" }]);
    assert.equal((await new FeedQueue(root).next())?.revision, "two");
    await assert.rejects(queue.decide(origin.ref, "one", "act"), /revision/i);
    await queue.decide(origin.ref, "two", "act");
    assert.equal(await queue.next(), null);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test("self-created proposals defer while external review comments remain queued", async () => {
  const root = await mkdtemp(join(tmpdir(), "feed-queue-"));
  try {
    const provenance = new Provenance(root);
    const intent = await provenance.begin(origin.ref, write);
    await provenance.complete(intent, proposal);
    const queue = new FeedQueue(root, provenance);
    await queue.ingest([proposal, review]);
    assert.deepEqual((await queue.next())?.ref, review.ref);
    await queue.decide(review.ref, review.revision, "act");
    assert.equal(await new FeedQueue(root, new Provenance(root)).next(), null);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test("safe filenames distinguish equal IDs across origins without traversing paths", async () => {
  const root = await mkdtemp(join(tmpdir(), "feed-queue-"));
  try {
    const queue = new FeedQueue(root);
    await queue.ingest([
      { ...origin, ref: { ...origin.ref, source: "one", id: "../shared" } },
      { ...origin, ref: { ...origin.ref, source: "two", id: "../shared" } },
    ]);
    const names = await readdir(join(root, ".patchmill/state/feed/queue"));
    assert.equal(names.length, 2);
    assert.ok(
      names.every((name) => !name.includes("..") && !name.includes("/")),
    );
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test("late provenance completion suppresses a proposal already waiting in intake", async () => {
  const root = await mkdtemp(join(tmpdir(), "feed-queue-"));
  try {
    const provenance = new Provenance(root);
    const queue = new FeedQueue(root, provenance);
    await queue.ingest([proposal, review]);
    const intent = await provenance.begin(origin.ref, write);
    await provenance.complete(intent, proposal);
    assert.deepEqual((await queue.next())?.ref, review.ref);
    await queue.decide(review.ref, review.revision, "act");
    assert.equal(await queue.next(), null);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test("damaged intake records fail visibly rather than silently dropping work", async () => {
  const root = await mkdtemp(join(tmpdir(), "feed-queue-"));
  try {
    const queue = new FeedQueue(root);
    await queue.ingest([origin]);
    const dir = join(root, ".patchmill/state/feed/queue");
    const name = (await readdir(dir))[0]!;
    await writeFile(join(dir, name), "{}");
    await assert.rejects(queue.next(), /invalid.*queue/i);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});
