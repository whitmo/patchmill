const { createHash } = require("node:crypto");
const { constants, realpathSync } = require("node:fs");
const fs = require("node:fs/promises");
const { join, relative, resolve, sep } = require("node:path");

/** A read-only Feed of Markdown specs. Proposals route to another named Feed. */
module.exports = ({ repoRoot, options }) => {
  if (!options || !options.source?.trim() || !options.directory?.trim())
    throw new Error("File Feed requires source and directory");
  const root = realpathSync(repoRoot);
  const directory = resolve(root, options.directory);
  const location = relative(root, directory);
  if (!location || location === ".." || location.startsWith(`..${sep}`))
    throw new Error("File Feed directory must be inside repository");
  if (realpathSync(directory) !== directory)
    throw new Error("File Feed directory must not be a symlink");
  const source = options.source;
  const idPattern = /^[a-zA-Z0-9][a-zA-Z0-9._-]*$/;
  async function read(id) {
    if (!idPattern.test(id) || id === "..")
      throw new Error("Invalid File Feed ID");
    const path = join(directory, `${id}.md`);
    let handle;
    try {
      handle = await fs.open(path, constants.O_RDONLY | constants.O_NOFOLLOW);
      const stat = await handle.stat();
      if (!stat.isFile())
        throw new Error("File Feed spec must be a regular file");
      const body = await handle.readFile("utf8");
      const heading = /^#\s+(.+)$/m.exec(body);
      return {
        kind: "request",
        ref: { source, kind: "request", id },
        title: heading?.[1]?.trim() || id,
        body,
        author: "file",
        createdAt: stat.birthtime.toISOString(),
        revision: createHash("sha256").update(body).digest("hex"),
        state: "open",
        status: "ready",
      };
    } catch (error) {
      if (error?.code === "ELOOP")
        throw new Error("File Feed spec symlink is not allowed", {
          cause: error,
        });
      if (error?.code === "ENOENT")
        throw new Error(`Unknown File Feed spec: ${id}`, { cause: error });
      throw error;
    } finally {
      await handle?.close();
    }
  }
  return {
    source,
    describe: () => ({ read: ["request"], write: [] }),
    async list() {
      const entries = await fs.readdir(directory, { withFileTypes: true });
      const names = entries.filter((entry) => entry.name.endsWith(".md"));
      for (const entry of names)
        if (entry.isSymbolicLink())
          throw new Error("File Feed spec symlink is not allowed");
      const ids = names
        .filter((entry) => entry.isFile())
        .map((entry) => entry.name.slice(0, -3))
        .sort();
      return { items: await Promise.all(ids.map(read)) };
    },
    async get(ref) {
      if (ref?.source !== source) throw new Error("Foreign File Feed source");
      if (ref.kind !== "request") throw new Error("Unsupported File Feed kind");
      return read(ref.id);
    },
    async create() {
      throw new Error("File Feed is read-only");
    },
    async update() {
      throw new Error("File Feed is read-only");
    },
  };
};
