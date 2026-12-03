import assert from "node:assert/strict";
import { test } from "node:test";
import {
  mkdtemp,
  rm,
  writeFile,
  mkdir,
  readdir,
  symlink,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { spawnSync } from "node:child_process";

const project = resolve(import.meta.dirname, "../..");
function run(cwd: string, command: string, args: string[]) {
  const result = spawnSync(command, args, {
    cwd,
    encoding: "utf8",
    timeout: 180_000,
  });
  assert.equal(
    result.status,
    0,
    `${command} ${args.join(" ")}: ${result.stderr}\n${result.stdout}`,
  );
  return result.stdout.trim();
}
test(
  "normal npm pack exports installed Feed runtime and declarations",
  { timeout: 240_000 },
  async () => {
    const root = await mkdtemp(join(tmpdir(), "feed-pack-"));
    try {
      const output = run(project, "npm", [
        "pack",
        "--pack-destination",
        root,
        "--silent",
      ]);
      const tarball = output.match(/patchmill-[\d.]+\.tgz\b/g)?.at(-1);
      assert.ok(tarball, `npm pack did not report a tarball: ${output}`);
      await writeFile(
        join(root, "package.json"),
        JSON.stringify({ type: "module" }),
      );
      const modules = join(root, "node_modules");
      await mkdir(join(modules, "patchmill"), { recursive: true });
      run(root, "tar", [
        "-xzf",
        tarball,
        "-C",
        join(modules, "patchmill"),
        "--strip-components=1",
      ]);
      // Link already-installed dependencies; the subject remains the packed tarball.
      for (const entry of await readdir(join(project, "node_modules"))) {
        if (entry.startsWith(".")) continue;
        await symlink(
          join(project, "node_modules", entry),
          join(modules, entry),
        );
      }
      await mkdir(join(root, "external-feed"));
      await writeFile(
        join(root, "external-feed", "index.cjs"),
        `module.exports = ({options}) => ({source: options.source, describe: () => ({read: ['request'], write: []}), list: async () => ({items: []}), get: async ref => ({ref}), create: async () => {throw Error('read-only')}, update: async () => {throw Error('read-only')}})`,
      );
      await writeFile(
        join(root, "read.mjs"),
        `import { loadFeed, feedKey, createGitHubFeed, createForgejoFeed } from 'patchmill/feed'; const f = loadFeed({repoRoot: process.cwd(), plugin: './external-feed/index.cjs', options: {source: 'outside'}}); if ((await f.get({source: 'outside', kind: 'request', id: 'task-uuid'})).ref.id !== 'task-uuid' || !feedKey({source: 'outside', kind: 'request', id: 'task-uuid'}) || !createGitHubFeed || !createForgejoFeed) throw Error('bad export');`,
      );
      run(root, "node", ["read.mjs"]);
      await writeFile(
        join(root, "read.ts"),
        `import type { Feed, FeedItem, FeedRef, Proposal } from 'patchmill/feed'; import { feedKey, parseFeedKey } from 'patchmill/feed'; declare const feed: Feed; declare const item: FeedItem; declare const ref: FeedRef; declare const pr: Proposal; feed.get(ref); feed.create({kind: 'comment', parent: ref, body: 'hi'}); if (item.kind === 'comment') item.parent; pr.headBranch; parseFeedKey(feedKey(ref));`,
      );
      run(root, join(project, "node_modules", ".bin", "tsc"), [
        "--noEmit",
        "--module",
        "NodeNext",
        "--moduleResolution",
        "NodeNext",
        "--target",
        "ES2024",
        "--skipLibCheck",
        "read.ts",
      ]);
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  },
);
