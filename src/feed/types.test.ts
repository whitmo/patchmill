import assert from "node:assert/strict";
import { test } from "node:test";
import { feedKey, parseFeedKey } from "./types.ts";

test("source, canonical kind and opaque ID identify a FeedItem", () => {
  const ref = {
    source: "github/o/repo",
    kind: "request" as const,
    id: 'path/../"日本語',
  };
  assert.deepEqual(parseFeedKey(feedKey(ref)), ref);
  assert.notEqual(feedKey(ref), feedKey({ ...ref, kind: "proposal" }));
  assert.notEqual(
    feedKey(ref),
    feedKey({ ...ref, source: "github/other/repo" }),
  );
  assert.throws(() => feedKey({ ...ref, source: " " }), /source/);
  assert.throws(() => feedKey({ ...ref, id: "" }), /id/);
  assert.throws(() => parseFeedKey('["x","reply","1"]'), /kind/);
  assert.throws(() => parseFeedKey('["x","request"]'), /reference/);
});
