import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { Provenance, markerForIntent } from "./provenance.ts";
import type { FeedCreate, Proposal } from "../../feed/types.ts";

const ref = { source: "github:o/issues", kind: "request" as const, id: "7" };
const write: FeedCreate = {
  kind: "proposal",
  request: ref,
  title: "Change",
  body: "code",
  headRepository: "o/fork",
  headBranch: "agent/issue-7-work",
  baseBranch: "main",
  draft: true,
};
const created: Proposal = {
  kind: "proposal",
  ref: { source: "github:o/code", kind: "proposal", id: "9" },
  request: ref,
  title: "Change",
  body: "code",
  author: "bot",
  createdAt: "2026-01-01",
  revision: "one",
  state: "open",
  draft: true,
  headRepository: "o/fork",
  headBranch: "agent/issue-7-work",
  baseBranch: "main",
};

test("pending source write reconciles by marker after restart, never reposts", async () => {
  const root = await mkdtemp(join(tmpdir(), "feed-origin-"));
  try {
    const first = new Provenance(root);
    const id = await first.begin(ref, write);
    const marker = markerForIntent(id);
    const restarted = new Provenance(root);
    await assert.rejects(restarted.begin(ref, write), /pending|intent/i);
    let lookups = 0;
    const found = await restarted.reconcile(id, async (query) => {
      lookups++;
      assert.equal(query, marker);
      return { ...created, body: `code\n${marker}` };
    });
    assert.deepEqual(found?.ref, created.ref);
    assert.equal(lookups, 1);
    assert.equal(await new Provenance(root).isOwn(created.ref), true);
    assert.equal(await restarted.isOwn(ref), false);
    await assert.rejects(restarted.begin(ref, write), /complete|intent/i);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test("unknown marker remains pending for triage instead of allowing blind repost", async () => {
  const root = await mkdtemp(join(tmpdir(), "feed-origin-"));
  try {
    const provenance = new Provenance(root);
    const id = await provenance.begin(ref, write);
    assert.equal(await provenance.reconcile(id, async () => undefined), null);
    assert.equal(await provenance.isOwn(created.ref), false);
    await assert.rejects(
      new Provenance(root).begin(ref, write),
      /pending|intent/i,
    );
    await assert.rejects(
      provenance.complete(id, { ...created, ref }),
      /kind|identity/i,
    );
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test("changing a proposal body cannot bypass an unresolved publication intent", async () => {
  const root = await mkdtemp(join(tmpdir(), "feed-origin-"));
  try {
    const provenance = new Provenance(root);
    await provenance.begin(ref, write);
    await assert.rejects(
      new Provenance(root).begin(ref, { ...write, body: "edited after crash" }),
      /pending|intent/i,
    );
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});
