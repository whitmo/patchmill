const assert = require("node:assert/strict");
const {
  mkdtemp,
  mkdir,
  readFile,
  rm,
  symlink,
  writeFile,
} = require("node:fs/promises");
const { tmpdir } = require("node:os");
const { join } = require("node:path");
const { test } = require("node:test");
const plugin = require("./plugin.cjs");

test("file Feed maps markdown specs to stable opaque Requests and re-reads revisions", async (t) => {
  const root = await mkdtemp(join(tmpdir(), "patchmill-file-feed-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  await mkdir(join(root, "specs"));
  await writeFile(
    join(root, "specs", "TICKET-7.md"),
    "# Implement feature\n\nDetails\n",
  );
  const feed = plugin({
    repoRoot: root,
    options: { directory: "specs", source: "file:work/specs" },
  });
  assert.deepEqual(feed.describe(), { read: ["request"], write: [] });
  const listed = await feed.list();
  assert.equal(listed.items.length, 1);
  const first = listed.items[0];
  assert.deepEqual(first.ref, {
    source: "file:work/specs",
    kind: "request",
    id: "TICKET-7",
  });
  assert.equal(first.title, "Implement feature");
  assert.equal(first.status, "ready");
  assert.equal(first.body, "# Implement feature\n\nDetails\n");
  assert.deepEqual(await feed.get(first.ref), first);
  await writeFile(
    join(root, "specs", "TICKET-7.md"),
    "# Implement feature\n\nNew details\n",
  );
  assert.notEqual((await feed.get(first.ref)).revision, first.revision);
  await assert.rejects(
    feed.update(first.ref, { status: "inProgress" }),
    /read-only/i,
  );
  await assert.rejects(
    feed.create({ kind: "request", title: "a", body: "b" }),
    /read-only/i,
  );
});

test("file Feed rejects traversal, cross-source IDs, and symlinked specs", async (t) => {
  const root = await mkdtemp(join(tmpdir(), "patchmill-file-feed-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  await mkdir(join(root, "specs"));
  const feed = plugin({
    repoRoot: root,
    options: { directory: "specs", source: "file:specs" },
  });
  await assert.rejects(
    feed.get({ source: feed.source, kind: "request", id: "../secret" }),
    /invalid|unknown/i,
  );
  await assert.rejects(
    feed.get({ source: "file:another", kind: "request", id: "task" }),
    /source/i,
  );
  assert.throws(
    () =>
      plugin({
        repoRoot: root,
        options: { directory: "../outside", source: "file:specs" },
      }),
    /inside repository/i,
  );
  await writeFile(join(root, "secret"), "hidden");
  await symlink(join(root, "secret"), join(root, "specs", "secret.md"));
  await assert.rejects(feed.list(), /symlink/i);
});
