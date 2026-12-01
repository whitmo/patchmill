import assert from "node:assert/strict";
import { test } from "node:test";
import { mkdtemp, mkdir, writeFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { loadFeed } from "./factory.ts";

const plugin = `module.exports = ({options}) => ({ source: options.source, listWorkItems: async () => [], getWorkItem: async id => ({id, source: options.source, title: 'task', body: '', url: '', author: '', createdAt: '', state: 'open', status: 'untriaged', replies: [], proposals: []}), getProposal: async id => ({id, source: options.source, workItemId: 'task-uuid', url: '', state: 'open', draft: false, body: '', headRepository: '', headBranch: '', baseBranch: ''}), addReply: async () => {throw Error('read-only')}, setStatus: async () => {throw Error('read-only')}, updateProposalBody: async () => {throw Error('read-only')} });`;
test("an outside CommonJS Feed loads from relative path or package without a Host", async () => {
  const root = await mkdtemp(join(tmpdir(), "feed-plugin-"));
  try {
    await writeFile(join(root, "feed.cjs"), plugin);
    await mkdir(join(root, "node_modules", "external-feed"), {
      recursive: true,
    });
    await writeFile(
      join(root, "node_modules", "external-feed", "index.cjs"),
      plugin,
    );
    await writeFile(
      join(root, "node_modules", "external-feed", "package.json"),
      JSON.stringify({ main: "index.cjs" }),
    );
    for (const specifier of ["./feed.cjs", "external-feed"]) {
      const feed = loadFeed({
        repoRoot: root,
        plugin: specifier,
        options: { source: "external" },
      });
      assert.equal((await feed.getWorkItem("task-uuid")).id, "task-uuid");
      assert.equal(
        (await feed.getProposal("proposal-uuid")).workItemId,
        "task-uuid",
      );
      await assert.rejects(feed.addReply("task-uuid", "hi"), /read-only/);
    }
    assert.throws(
      () => loadFeed({ repoRoot: root, plugin: "./missing.cjs", options: {} }),
      /missing.cjs/,
    );
    assert.throws(
      () =>
        loadFeed({
          repoRoot: root,
          plugin: "./bad.cjs",
          options: {},
          load: () => ({}),
        }),
      /factory/,
    );
    assert.throws(
      () =>
        loadFeed({
          repoRoot: root,
          plugin: "./bad.cjs",
          options: {},
          load: () => () => ({ source: "a" }),
        }),
      /invalid Feed/,
    );
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});
