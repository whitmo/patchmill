import assert from "node:assert/strict";
import { test } from "node:test";
import { bundleFeed } from "./bundle.ts";
import type { Feed, FeedItem, FeedRef } from "./types.ts";

function member(
  source: string,
  writes: readonly ("request" | "comment" | "proposal")[] = [],
) {
  const item: FeedItem = {
    kind: "request",
    ref: { source, kind: "request", id: "shared" },
    author: "human",
    body: "spec",
    createdAt: "2026-01-01",
    revision: "1",
    title: "work",
    state: "open",
    status: "untriaged",
  };
  const calls: string[] = [];
  const feed: Feed = {
    source,
    describe: () => ({ read: ["request"], write: writes }),
    list: async () => ({ items: [item] }),
    get: async (ref: FeedRef) => {
      calls.push(`get:${ref.source}`);
      return item;
    },
    create: async (input) => {
      calls.push(`create:${input.kind}`);
      return item;
    },
    update: async (ref) => {
      calls.push(`update:${ref.source}`);
      return item;
    },
  };
  return { feed, item, calls };
}

test("nested Feed bundles retain member identities and delegate by source", async () => {
  const a = member("first");
  const b = member("second");
  const nested = bundleFeed([bundleFeed([a.feed]), b.feed]);
  assert.deepEqual(
    (await nested.list()).items.map((item) => item.ref),
    [a.item.ref, b.item.ref],
  );
  assert.deepEqual(await nested.get(b.item.ref), b.item);
  await nested.update(a.item.ref, { status: "ready" });
  assert.deepEqual(a.calls, ["update:first"]);
  assert.deepEqual(b.calls, ["get:second"]);
  await assert.rejects(
    nested.get({ ...a.item.ref, source: "missing" }),
    /source/,
  );
  assert.throws(() => bundleFeed([a.feed, a.feed]), /duplicate/i);
});

test("ambiguous writes never reach a member", async () => {
  const a = member("first", ["proposal"]);
  const b = member("second", ["proposal"]);
  const bundle = bundleFeed([a.feed, b.feed]);
  const proposal = {
    kind: "proposal" as const,
    request: a.item.ref,
    title: "PR",
    body: "changes",
    headRepository: "o/repo",
    headBranch: "work",
    baseBranch: "main",
    draft: true,
  };
  await assert.rejects(bundle.create(proposal), /ambiguous/i);
  assert.deepEqual(a.calls, []);
  assert.deepEqual(b.calls, []);
  await a.feed.create(proposal);
  assert.deepEqual(a.calls, ["create:proposal"]);
});

test("delegated read or update cannot silently change item identity", async () => {
  const { feed, item } = member("one");
  const bundle = bundleFeed([feed]);
  const wrong = { ...item.ref, id: "other" };
  await assert.rejects(bundle.get(wrong), /reference/i);
  await assert.rejects(bundle.update(wrong, { status: "ready" }), /reference/i);
});

test("bundle advertises writes only when a single member can accept them", () => {
  const bundle = bundleFeed([
    member("one", ["proposal"]).feed,
    member("two", ["proposal"]).feed,
  ]);
  assert.equal(bundle.describe().write.includes("proposal"), false);
});
