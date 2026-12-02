const assert = require("node:assert/strict");
const { execFileSync } = require("node:child_process");
const { mkdtemp, rm, writeFile } = require("node:fs/promises");
const { tmpdir } = require("node:os");
const { basename, join } = require("node:path");
const { test } = require("node:test");
const { TaskStore } = require("./task-store.cjs");
const { append } = require("./notes.cjs");

const hasDstask = (() => {
  try {
    execFileSync("dstask", ["help"], { stdio: "ignore" });
    return true;
  } catch {
    return false;
  }
})();
test(
  "UUID-targeted task writes are committed, CAS-checked, and visible to dstask CLI",
  { skip: !hasDstask },
  async (t) => {
    const repo = await mkdtemp(join(tmpdir(), "patchmill-dstask-feed-"));
    t.after(() => rm(repo, { recursive: true, force: true }));
    const env = {
      ...process.env,
      DSTASK_GIT_REPO: repo,
      DSTASK_CONTEXT: "+pm-test",
      GIT_CONFIG_GLOBAL: "/dev/null",
      GIT_CONFIG_NOSYSTEM: "1",
    };
    execFileSync("git", ["-C", repo, "init", "-q", "-b", "pm-test"], { env });
    execFileSync(
      "git",
      ["-C", repo, "config", "user.email", "example@example.invalid"],
      { env },
    );
    execFileSync("git", ["-C", repo, "config", "user.name", "Test"], { env });
    execFileSync("dstask", ["add", "Task", "+pm-test"], {
      env,
      stdio: "ignore",
    });
    const native = JSON.parse(
      execFileSync("dstask", ["show-open"], { env, encoding: "utf8" }),
    )[0];
    const store = new TaskStore(repo, "pm-test", "pm-test");
    const first = await store.read(native.uuid);
    assert.equal(first.task.summary, "Task");
    assert.equal((await store.list()).length, 1);
    const changed = await store.update(native.uuid, first.revision, (task) => {
      task.notes = append(task.notes, { kind: "status", value: "ready" });
    });
    assert.notEqual(changed.revision, first.revision);
    await assert.rejects(
      store.update(native.uuid, first.revision, () => {}),
      /stale/i,
    );
    const after = JSON.parse(
      execFileSync("dstask", ["show-open"], { env, encoding: "utf8" }),
    )[0];
    assert.match(after.notes, /patchmill:feed:v1/);
    assert.equal(after.uuid, native.uuid);
    const head = execFileSync("git", ["-C", repo, "log", "-1", "--format=%s"], {
      env,
      encoding: "utf8",
    });
    assert.match(head, /Patchmill Feed/);
    await writeFile(
      join(repo, ".git", "hooks", "pre-commit"),
      "#!/bin/sh\nexit 1\n",
      { mode: 0o755 },
    );
    await assert.rejects(
      store.update(native.uuid, changed.revision, (task) => {
        task.notes = append(task.notes, {
          kind: "status",
          value: "inProgress",
        });
      }),
      /failed|identity|email|exit/i,
    );
    assert.equal((await store.read(native.uuid)).revision, changed.revision);
    await assert.rejects(
      store.create({ ...first.task, summary: "New proposal" }),
      /failed|exit/i,
    );
    assert.equal((await store.list()).length, 1);
    assert.equal(
      execFileSync("git", ["-C", repo, "status", "--porcelain"], {
        env,
        encoding: "utf8",
      }).trim(),
      "",
    );
    execFileSync("git", ["-C", repo, "checkout", "-q", "-b", "wrong-branch"], {
      env,
    });
    await assert.rejects(store.read(native.uuid), /expected dstask branch/i);
  },
);
