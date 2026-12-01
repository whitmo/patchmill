const assert = require("node:assert/strict");
const { execFileSync, spawnSync } = require("node:child_process");
const { mkdtempSync } = require("node:fs");
const { tmpdir } = require("node:os");
const { join } = require("node:path");
const { test } = require("node:test");
const createHost = require("./plugin.cjs");

const context = "pm-truth-migration";
function command(cmd, args, options = {}) {
  const result = spawnSync(cmd, args, { encoding: "utf8", ...options });
  return {
    code: result.status ?? -1,
    stdout: result.stdout || "",
    stderr: result.stderr || String(result.error || ""),
  };
}
function fixture() {
  const store = mkdtempSync(join(tmpdir(), "pm-dstask-"));
  execFileSync("git", ["-C", store, "init", "-q"]);
  execFileSync("git", ["-C", store, "config", "user.name", "Fixture"]);
  execFileSync("git", [
    "-C",
    store,
    "config",
    "user.email",
    "fixture@example.test",
  ]);
  execFileSync("git", ["-C", store, "checkout", "-q", "-b", "whitmo/pm-task"]);
  const env = {
    ...process.env,
    DSTASK_GIT_REPO: store,
    DSTASK_CONTEXT: "+not-our-context",
  };
  function task(...args) {
    const r = command("dstask", args, { env });
    assert.equal(r.code, 0, r.stderr);
    return r.stdout;
  }
  const prResult = [{ number: 99 }];
  const host = createHost({
    host: { listOpenPullRequests: async () => prResult },
    runner: async (...args) => command(args[0], args[1], args[2]),
    repoRoot: store,
    options: { repo: store, branch: "whitmo/pm-task", context },
  });
  return { store, task, host, prResult };
}

test("one context maps to stable ticket ID while PR calls remain hosted", async () => {
  const f = fixture();
  f.task("add", "Own", "+" + context);
  f.task("add", "Foreign", "+different-context");
  const [ticket] = await f.host.listOpenIssues();
  assert.match(ticket.title, new RegExp("^" + context + "-[0-9]+: Own$"));
  assert.equal(ticket.number, Number(ticket.title.match(/[0-9]+/)[0]));
  assert.equal((await f.host.viewIssue(ticket.number)).number, ticket.number);
  assert.deepEqual(await f.host.listIssueDependencies(ticket.number), []);
  assert.deepEqual(await f.host.listOpenPullRequests(), f.prResult);
  assert.equal((await f.host.listIssuesSince()).length, 1);
  assert.equal((await f.host.listCommentsSince()).length, 0);
  await assert.rejects(() => f.host.viewIssue(10), /Unknown dstask ticket/);
});

test("resolution and numeric ID reuse do not reassign a ticket", async () => {
  const f = fixture();
  f.task("add", "First", "+" + context);
  const [first] = await f.host.listOpenIssues();
  const [before] = JSON.parse(f.task("show-open"));
  f.task(String(before.id), "done");
  f.task("add", "Second", "+" + context);
  const [second] = await f.host.listOpenIssues();
  const [after] = JSON.parse(f.task("show-open"));
  assert.equal(after.id, before.id);
  assert.notEqual(first.number, second.number);
  assert.equal((await f.host.viewIssue(first.number)).state, "closed");
  assert.deepEqual(
    (await f.host.listIssuesSince()).map((issue) => issue.number).sort(),
    [first.number, second.number].sort(),
  );
});

test("branch mismatch and unsafe ticket mutations fail closed", async () => {
  const f = fixture();
  f.task("add", "Task", "+" + context);
  execFileSync("git", ["-C", f.store, "checkout", "-q", "-b", "unrelated"]);
  await assert.rejects(
    () => f.host.listOpenIssues(),
    /Expected dstask branch whitmo\/pm-task/,
  );
  execFileSync("git", ["-C", f.store, "checkout", "-q", "whitmo/pm-task"]);
  await assert.rejects(
    () => f.host.setLabels(1, ["ready"], []),
    /not supported/,
  );
  await assert.rejects(
    () => f.host.commentIssue(1, "question"),
    /not supported/,
  );
});

test("duplicate task UUIDs fail closed rather than overwrite another ticket", async () => {
  const task = {
    uuid: "225aade3-07ac-48ee-9142-834582d15244",
    tags: [context],
    status: "pending",
    summary: "One",
    notes: "",
    created: "2026-11-25T00:00:00Z",
    dependencies: [],
  };
  const host = createHost({
    host: {},
    runner: async (cmd, args) => ({
      code: 0,
      stderr: "",
      stdout: cmd === "git" ? "whitmo/pm-task" : JSON.stringify([task]),
    }),
    repoRoot: "/tmp",
    options: { repo: "/tmp/fake-dstask", branch: "whitmo/pm-task", context },
  });
  await assert.rejects(
    () => host.listOpenIssues(),
    /Duplicate dstask ticket ID/,
  );
});
