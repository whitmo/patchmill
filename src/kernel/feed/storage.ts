import { createHash, randomUUID } from "node:crypto";
import fs from "node:fs/promises";
import { constants } from "node:fs";
import { dirname, join } from "node:path";
import { feedKey, type FeedRef } from "../../feed/types.ts";
import { flock } from "../../process/flock.ts";
import { stateDir } from "../../state/store.ts";

const operations = new Map<string, Promise<void>>();

export class FeedStore {
  readonly root: string;
  constructor(repoRoot: string) {
    this.root = join(stateDir(repoRoot), "feed");
  }
  path(
    bucket: "queue" | "intents" | "runs" | "publications",
    ref: FeedRef,
  ): string {
    const slug = ref.id.replace(/[^a-zA-Z0-9_-]/g, "-").slice(0, 40) || "item";
    const hash = createHash("sha256")
      .update(feedKey(ref))
      .digest("hex")
      .slice(0, 24);
    return join(this.root, bucket, `${ref.kind}-${slug}-${hash}.json`);
  }
  intentPath(id: string): string {
    if (!/^[a-f0-9]{24}$/.test(id)) throw new Error("Invalid Feed intent ID");
    return join(this.root, "intents", `intent-${id}.json`);
  }
  async withLock<T>(fn: () => Promise<T>): Promise<T> {
    const path = join(this.root, ".lock");
    const previous = operations.get(path) ?? Promise.resolve();
    const result = previous.then(async () => {
      await fs.mkdir(this.root, { recursive: true });
      const handle = await fs.open(path, constants.O_CREAT | constants.O_RDWR);
      try {
        await flock(handle.fd, "ex");
        return await fn();
      } finally {
        try {
          await flock(handle.fd, "un");
        } finally {
          await handle.close();
        }
      }
    });
    const settled = result.then(
      () => {},
      () => {},
    );
    operations.set(path, settled);
    void settled.then(() => {
      if (operations.get(path) === settled) operations.delete(path);
    });
    return result;
  }
  async read<T>(path: string): Promise<T | undefined> {
    try {
      return JSON.parse(await fs.readFile(path, "utf8")) as T;
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === "ENOENT") return undefined;
      throw new Error(`Invalid Feed record: ${path}`, { cause: error });
    }
  }
  async list<T>(
    bucket: "queue" | "intents" | "runs" | "publications",
  ): Promise<T[]> {
    const directory = join(this.root, bucket);
    let names: string[];
    try {
      names = await fs.readdir(directory);
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === "ENOENT") return [];
      throw error;
    }
    const rows: T[] = [];
    for (const name of names.filter((item) => item.endsWith(".json")).sort()) {
      const row = await this.read<T>(join(directory, name));
      if (row === undefined) throw new Error(`Missing Feed record: ${name}`);
      rows.push(row);
    }
    return rows;
  }
  async write(path: string, value: unknown): Promise<void> {
    await fs.mkdir(dirname(path), { recursive: true });
    const temporary = `${path}.${process.pid}.${randomUUID()}.tmp`;
    try {
      await fs.writeFile(temporary, JSON.stringify(value));
      await fs.rename(temporary, path);
    } finally {
      await fs.rm(temporary, { force: true });
    }
  }
}
