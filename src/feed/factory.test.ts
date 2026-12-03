import assert from "node:assert/strict";
import { test } from "node:test";
import { mkdtemp, mkdir, writeFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { loadFeed, loadConfiguredFeed } from "./factory.ts";
import { DEFAULT_CONFIG } from "../config/config.ts";
import type { CommandRunner } from "../process/command.ts";

const plugin = `module.exports = ({options}) => ({ source: options.source, describe: () => ({read: ['request'], write: []}), list: async () => ({items: []}), get: async ref => ({kind: ref.kind, ref, id: ref.id}), create: async () => {throw Error('read-only')}, update: async () => {throw Error('read-only')} })`;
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
      const ref = {
        source: "external",
        kind: "request" as const,
        id: "task-uuid",
      };
      assert.equal((await feed.get(ref)).ref.id, "task-uuid");
      assert.deepEqual((await feed.list()).items, []);
      await assert.rejects(
        feed.create({ kind: "comment", parent: ref, body: "hi" }),
        /read-only/,
      );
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

test("configured intake bundles named feeds and routes writes to a selected destination", async () => {
  const root = await mkdtemp(join(tmpdir(), "feed-config-"));
  try {
    await writeFile(join(root, "feed.cjs"), plugin);
    const config = {
      ...DEFAULT_CONFIG,
      work: {
        feeds: {
          a: { plugin: "./feed.cjs", options: { source: "a" } },
          b: { plugin: "./feed.cjs", options: { source: "b" } },
        },
        intake: { plugin: "bundle" as const, members: ["a", "b"] },
      },
    };
    const { intake, destinations } = await loadConfiguredFeed(
      config,
      {} as CommandRunner,
      root,
    );
    assert.equal(destinations.get("a")?.source, "a");
    assert.equal(destinations.get("b")?.source, "b");
    assert.deepEqual((await intake.list()).items, []);
    await assert.rejects(
      intake.get({ source: "missing", kind: "request", id: "1" }),
      /source/,
    );
    await assert.rejects(
      loadConfiguredFeed(
        {
          ...config,
          work: {
            ...config.work,
            intake: { plugin: "bundle", members: ["a", "unknown"] },
          },
        },
        {} as CommandRunner,
        root,
      ),
      /unknown/i,
    );
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});
