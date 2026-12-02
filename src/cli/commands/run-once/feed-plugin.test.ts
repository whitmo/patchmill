import assert from "node:assert/strict";
import { mkdtemp, rm, writeFile, stat } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { CONFIG_FILE } from "../../../config/config.ts";
import { main } from "./main.ts";

test("real configured file plugin runs Feed dry-run without Host CLI or local claims", async () => {
  const root = await mkdtemp(join(tmpdir(), "pm-feed-plugin-"));
  try {
    const item = {
      kind: "request",
      ref: { source: "file:specs", kind: "request", id: "uuid:7/a" },
      title: "Example",
      body: "Implement",
      author: "human",
      createdAt: "2026-01-01",
      revision: "one",
      state: "open",
      status: "ready",
    };
    await writeFile(
      join(root, "feed.cjs"),
      `module.exports = () => ({
      source: 'file:specs', describe: () => ({ read: ['request'], write: ['proposal'] }),
      list: async () => ({ items: [${JSON.stringify(item)}] }),
      get: async () => (${JSON.stringify(item)}),
      create: async () => { throw Error('not used'); },
      update: async () => { throw Error('not used'); },
    });`,
    );
    await writeFile(
      join(root, CONFIG_FILE),
      JSON.stringify({
        work: {
          mode: "feed",
          intake: { plugin: "./feed.cjs" },
          feeds: {
            code: {
              plugin: "./feed.cjs",
              options: { repository: "owner/code" },
            },
          },
          routes: { proposal: "code" },
        },
        git: { baseBranch: "main" },
      }),
    );
    const output: string[] = [];
    const code = await main(["--dry-run"], {
      repoRoot: root,
      runner: async () => {
        throw Error("Host or Git CLI called");
      },
      output: {
        stdout: (line) => output.push(line),
        stderr: (line) => output.push(line),
      },
    });
    assert.equal(code, 0, output.join("\n"));
    assert.match(output.join("\n"), /dry-run.*uuid:7\/a/);
    assert.equal(
      await stat(join(root, ".patchmill")).then(
        () => true,
        () => false,
      ),
      false,
    );
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});
