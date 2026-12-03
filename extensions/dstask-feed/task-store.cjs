const { execFile } = require("node:child_process");
const { createHash, randomUUID } = require("node:crypto");
const { constants, realpathSync } = require("node:fs");
const fs = require("node:fs/promises");
const { join, relative } = require("node:path");
const { promisify } = require("node:util");
const YAML = require("yaml");

const execute = promisify(execFile);
const UUID = /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i;
const directories = ["pending", "active", "resolved"];
const digest = (raw) => createHash("sha256").update(raw).digest("hex");

class TaskStore {
  constructor(repo, branch, context) {
    if (!branch || !context)
      throw new Error("Dstask Feed requires branch and context");
    this.repo = realpathSync(repo);
    this.branch = branch;
    this.context = context;
  }
  async git(args) {
    const { stdout } = await execute("git", ["-C", this.repo, ...args], {
      maxBuffer: 8 * 1024 * 1024,
    });
    return stdout.trim();
  }
  async check() {
    const actual = await this.git(["branch", "--show-current"]);
    if (actual !== this.branch)
      throw new Error(
        `Expected dstask branch ${this.branch}, found ${actual || "(detached)"}`,
      );
  }
  async read(uuid) {
    await this.check();
    if (!UUID.test(uuid)) throw new Error("Invalid dstask UUID");
    for (const state of directories) {
      const file = join(this.repo, state, `${uuid}.yml`);
      let handle;
      try {
        handle = await fs.open(file, constants.O_RDONLY | constants.O_NOFOLLOW);
        const stat = await handle.stat();
        if (!stat.isFile())
          throw new Error("Dstask task must be a regular file");
        const raw = await handle.readFile("utf8");
        const task = YAML.parse(raw);
        if (
          !task ||
          typeof task !== "object" ||
          typeof task.summary !== "string" ||
          typeof task.notes !== "string" ||
          !Array.isArray(task.tags) ||
          typeof task.created !== "string"
        )
          throw new Error(`Invalid dstask task ${uuid}`);
        return { uuid, task, state, revision: digest(raw), raw, file };
      } catch (error) {
        if (error.code !== "ENOENT") throw error;
      } finally {
        await handle?.close();
      }
    }
    throw new Error(`Unknown dstask task ${uuid}`);
  }
  async list() {
    await this.check();
    const result = [];
    for (const directory of directories) {
      let names;
      try {
        names = await fs.readdir(join(this.repo, directory));
      } catch (error) {
        if (error.code !== "ENOENT") throw error;
        continue;
      }
      for (const name of names.sort()) {
        if (!name.endsWith(".yml") || !UUID.test(name.slice(0, -4))) continue;
        const row = await this.read(name.slice(0, -4));
        if (row.state !== directory)
          throw new Error(`Duplicate dstask UUID: ${row.uuid}`);
        if (row.task.tags.includes(this.context)) result.push(row);
      }
    }
    return result;
  }
  async locked(fn) {
    await this.check();
    const lockPath = join(this.repo, ".git", "patchmill-feed.lock");
    let lock;
    try {
      lock = await fs.open(lockPath, "wx");
    } catch (error) {
      if (error.code === "EEXIST")
        throw new Error(
          "Dstask Feed write lock held; inspect stale lock before retrying",
        );
      throw error;
    }
    try {
      await this.check();
      return await fn();
    } finally {
      await lock.close();
      await fs.unlink(lockPath);
    }
  }
  async commit(changes, message) {
    const paths = changes.map((file) => relative(this.repo, file));
    if (paths.some((path) => path.startsWith("..")))
      throw new Error("Foreign dstask task path");
    if (await this.git(["status", "--porcelain", "--", ...paths]))
      throw new Error("Dstask task has uncommitted changes");
    // Call only after the preflight, while the extension-local lock is held.
    return async () => {
      await this.git(["add", "-A", "--", ...paths]);
      await this.git([
        "commit",
        "--only",
        "-m",
        `Patchmill Feed: ${message}`,
        "--",
        ...paths,
      ]);
    };
  }
  async writeCommit({ file, target, raw, task, commit }) {
    const paths = [file, ...(target === file ? [] : [target])].map((name) =>
      relative(this.repo, name),
    );
    const tmp = `${target}.${randomUUID()}.tmp`;
    try {
      await fs.writeFile(tmp, YAML.stringify(task));
      await fs.rename(tmp, target);
      if (file !== target && raw !== undefined) await fs.unlink(file);
      await commit();
    } catch (error) {
      try {
        await fs.rm(tmp, { force: true });
        if (raw === undefined) await fs.rm(target, { force: true });
        else {
          await fs.writeFile(file, raw);
          if (file !== target) await fs.rm(target, { force: true });
        }
        try {
          await this.git(["reset", "-q", "--", ...paths]);
        } catch {
          await this.git([
            "rm",
            "-q",
            "--cached",
            "--ignore-unmatch",
            "--",
            ...paths,
          ]);
        }
      } catch (rollbackError) {
        throw new AggregateError(
          [error, rollbackError],
          "Dstask write failed and needs manual repair",
        );
      }
      throw error;
    }
  }
  async update(uuid, expectedRevision, mutate) {
    return this.locked(async () => {
      const row = await this.read(uuid);
      if (expectedRevision && row.revision !== expectedRevision)
        throw new Error(`Stale dstask Feed revision for ${uuid}`);
      const task = structuredClone(row.task);
      const nextState = mutate(task, row.state) ?? row.state;
      if (!directories.includes(nextState))
        throw new Error("Invalid dstask task state");
      if (!task.tags.includes(this.context))
        throw new Error("Dstask task lost configured context");
      const target = join(this.repo, nextState, `${uuid}.yml`);
      await fs.mkdir(join(this.repo, nextState), { recursive: true });
      if (
        target !== row.file &&
        (await fs.stat(target).then(
          () => true,
          (error) => {
            if (error.code === "ENOENT") return false;
            throw error;
          },
        ))
      )
        throw new Error(`Duplicate dstask task ${uuid} in ${nextState}`);
      const commit = await this.commit(
        [row.file, ...(target === row.file ? [] : [target])],
        `update ${uuid}`,
      );
      await this.writeCommit({
        file: row.file,
        target,
        raw: row.raw,
        task,
        commit,
      });
      return this.read(uuid);
    });
  }
  async create(task) {
    return this.locked(async () => {
      const uuid = randomUUID();
      const dir = join(this.repo, "pending");
      const file = join(dir, `${uuid}.yml`);
      await fs.mkdir(dir, { recursive: true });
      const commit = await this.commit([file], `create ${uuid}`);
      await this.writeCommit({ file, target: file, task, commit });
      return this.read(uuid);
    });
  }
}
module.exports = { TaskStore };
