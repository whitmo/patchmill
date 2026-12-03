const assert = require("node:assert/strict");
const { test } = require("node:test");
const { append, entries } = require("./notes.cjs");

test("versioned Feed notes preserve human Markdown and round-trip structured entries", () => {
  const original = "Human note\n\nKeep this line.\n";
  const first = append(original, { kind: "status", value: "ready" });
  const second = append(first, {
    kind: "comment",
    id: "reply-1",
    body: "line 1\nline 2 <!-- text -->",
    author: "operator",
    createdAt: "2026-01-01T00:00:00Z",
  });
  assert.ok(second.startsWith(original));
  assert.deepEqual(entries(second), [
    { kind: "status", value: "ready" },
    {
      kind: "comment",
      id: "reply-1",
      body: "line 1\nline 2 <!-- text -->",
      author: "operator",
      createdAt: "2026-01-01T00:00:00Z",
    },
  ]);
});

test("malformed or forged note markers reject rather than silently misclassify", () => {
  assert.throws(
    () =>
      entries("<!-- patchmill:feed:v1 -->\n{bad}\n<!-- /patchmill:feed:v1 -->"),
    /malformed/i,
  );
  assert.throws(
    () =>
      entries('<!-- patchmill:feed:v1 -->\n{"kind":"status","value":"ready"}'),
    /malformed/i,
  );
  assert.throws(
    () => entries(append("", { kind: "bogus" })),
    /invalid|malformed/i,
  );
});
