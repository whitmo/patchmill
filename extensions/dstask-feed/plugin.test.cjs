const assert = require("node:assert/strict");
const { execFileSync } = require("node:child_process");
const { mkdtemp, rm } = require("node:fs/promises");
const { tmpdir } = require("node:os");
const { join } = require("node:path");
const { test } = require("node:test");
const plugin = require("./plugin.cjs");
const available = (() => {
  try {
    execFileSync("dstask", ["help"], { stdio: "ignore" });
    return true;
  } catch {
    return false;
  }
})();

async function setup(t) {
  const repo = await mkdtemp(join(tmpdir(), "patchmill-dstask-feed-"));
  t.after(() => rm(repo, { recursive: true, force: true }));
  const env = {
    ...process.env,
    DSTASK_GIT_REPO: repo,
    DSTASK_CONTEXT: "+pm-example",
    GIT_CONFIG_GLOBAL: "/dev/null",
    GIT_CONFIG_NOSYSTEM: "1",
  };
  const git = (...args) =>
    execFileSync("git", ["-C", repo, ...args], { env, encoding: "utf8" });
  git("init", "-q", "-b", "task-branch");
  git("config", "user.email", "example@example.invalid");
  git("config", "user.name", "Test");
  execFileSync("dstask", ["add", "Human request", "+pm-example"], {
    env,
    stdio: "ignore",
  });
  const feed = plugin({
    repoRoot: repo,
    options: {
      repo,
      branch: "task-branch",
      context: "pm-example",
      source: "dstask:project/tasks",
    },
  });
  const native = () =>
    JSON.parse(
      execFileSync("dstask", ["show-open"], { env, encoding: "utf8" }),
    );
  return { feed, git, native, env, repo };
}

test(
  "dstask Feed maps UUID requests and commits structured statuses and replies",
  { skip: !available },
  async (t) => {
    const { feed, native, git } = await setup(t);
    let { items } = await feed.list();
    assert.equal(items.length, 1);
    let request = items[0];
    assert.match(request.ref.id, /^[a-f0-9-]{36}$/);
    assert.equal(request.status, "untriaged");
    assert.equal(request.title, "Human request");
    request = await feed.update(request.ref, {
      status: "ready",
      expectedRevision: request.revision,
    });
    assert.equal(request.status, "ready");
    assert.deepEqual(
      await feed.update(request.ref, { expectedRevision: request.revision }),
      request,
    );
    await assert.rejects(
      feed.update(request.ref, {
        state: "merged",
        expectedRevision: request.revision,
      }),
      /request.*state|merged/i,
    );
    await assert.rejects(
      feed.update(request.ref, {
        status: "inProgress",
        expectedRevision: items[0].revision,
      }),
      /stale/i,
    );
    const reply = await feed.create({
      kind: "comment",
      parent: request.ref,
      body: "Please check this.",
    });
    assert.deepEqual(reply.parent, request.ref);
    assert.equal((await feed.get(reply.ref)).body, "Please check this.");
    items = (await feed.list()).items;
    assert.equal(items.filter((item) => item.kind === "comment").length, 1);
    assert.equal(native().length, 1);
    assert.match(native()[0].notes, /patchmill:feed:v1/);
    git("checkout", "-q", "-b", "wrong-branch");
    await assert.rejects(feed.list(), /expected dstask branch/i);
  },
);

test(
  "dstask Proposal is a linked tagged native task with Git review metadata",
  { skip: !available },
  async (t) => {
    const { feed, native, env } = await setup(t);
    const request = (await feed.list()).items[0];
    const created = await feed.create({
      kind: "proposal",
      request: request.ref,
      title: "Implement",
      body: "Review this change",
      headRepository: "owner/code",
      headBranch: "patchmill/feed-test",
      baseBranch: "main",
      draft: true,
    });
    assert.equal(created.kind, "proposal");
    assert.deepEqual(created.request, request.ref);
    assert.equal(created.body, "Review this change");
    assert.equal(created.state, "open");
    const nativeProposal = native().find(
      (task) => task.uuid === created.ref.id,
    );
    assert.ok(nativeProposal.tags.includes("pm-proposal"));
    assert.ok(nativeProposal.tags.includes("pm-example"));
    assert.match(nativeProposal.notes, /patchmill\/feed-test/);
    const updated = await feed.update(created.ref, {
      expectedRevision: created.revision,
      draft: false,
      body: "Approved",
      state: "merged",
    });
    assert.equal(updated.state, "merged");
    assert.equal(updated.draft, false);
    assert.equal(updated.body, "Approved");
    assert.equal((await feed.get(created.ref)).state, "merged");
    const resolved = JSON.parse(
      execFileSync("dstask", ["show-resolved"], { env, encoding: "utf8" }),
    );
    assert.ok(resolved.some((task) => task.uuid === created.ref.id));
  },
);

test(
  "dstask Feed refuses a foreign context and does not modify its native task",
  { skip: !available },
  async (t) => {
    const { native, repo } = await setup(t);
    const task = native()[0];
    const foreign = plugin({
      repoRoot: repo,
      options: {
        repo,
        branch: "task-branch",
        context: "pm-foreign",
        source: "dstask:foreign",
      },
    });
    assert.deepEqual((await foreign.list()).items, []);
    await assert.rejects(
      foreign.get({ source: "dstask:foreign", kind: "request", id: task.uuid }),
      /context/i,
    );
    assert.equal(native()[0].notes, "");
  },
);
