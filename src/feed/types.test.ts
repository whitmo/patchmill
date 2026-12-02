import assert from "node:assert/strict";
import { test } from "node:test";
import { feedKey } from "./types.ts";

test("source, kind, and native ID make a collision-free identity", () => {
  const key = feedKey("a", "workItem", "task-uuid");
  assert.notEqual(key, feedKey("b", "workItem", "task-uuid"));
  assert.notEqual(key, feedKey("a", "proposal", "task-uuid"));
  assert.notEqual(
    feedKey("a:b", "workItem", "7"),
    feedKey("a", "workItem", "b:7"),
  );
  assert.throws(() => feedKey(" ", "workItem", "7"), /source/);
  assert.throws(() => feedKey("a", "workItem", ""), /id/);
});
