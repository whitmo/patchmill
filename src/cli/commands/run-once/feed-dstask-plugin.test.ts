import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import { createRequire } from "node:module";
import { mkdtemp, mkdir, rm, stat, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { test } from "node:test";
import { CONFIG_FILE } from "../../../config/config.ts";
import type { Feed } from "../../../feed/types.ts";
import { main } from "./main.ts";

const available =
  spawnSync("dstask", ["help"], { stdio: "ignore" }).status === 0;
const plugin = resolve(
  import.meta.dirname,
  "../../../../extensions/dstask-feed/plugin.cjs",
);

test(
  "installed-style dstask plugin can supply a ready UUID to Feed CLI dry-run",
  { skip: !available },
  async () => {
    const root = await mkdtemp(join(tmpdir(), "patchmill-dstask-cli-"));
    try {
      const store = join(root, "dstask-store");
      await mkdir(store);
      const env = {
        ...process.env,
        DSTASK_GIT_REPO: store,
        DSTASK_CONTEXT: "+pm-test",
        GIT_CONFIG_GLOBAL: "/dev/null",
        GIT_CONFIG_NOSYSTEM: "1",
      };
      const git = (...args: string[]) =>
        execFileSync("git", ["-C", store, ...args], { env });
      git("init", "-q", "-b", "task-branch");
      git("config", "user.name", "Test");
      git("config", "user.email", "example@example.invalid");
      execFileSync("dstask", ["add", "Native ticket", "+pm-test"], {
        env,
        stdio: "ignore",
      });
      const options = {
        repo: store,
        branch: "task-branch",
        context: "pm-test",
        source: "dstask:cli-test",
      };
      const require = createRequire(import.meta.url);
      const factory = require(plugin) as (input: {
        repoRoot: string;
        options: typeof options;
      }) => Feed;
      const feed = factory({ repoRoot: root, options });
      const request = (await feed.list()).items[0]!;
      await feed.update(request.ref, {
        expectedRevision: request.revision,
        status: "ready",
      });
      await writeFile(
        join(root, CONFIG_FILE),
        JSON.stringify({
          work: {
            mode: "feed",
            intake: { plugin, options },
            feeds: {
              proposals: {
                plugin,
                options: { ...options, headRepository: "owner/code" },
              },
            },
            routes: { proposal: "proposals" },
          },
          git: { baseBranch: "main" },
        }),
      );
      const output: string[] = [];
      const code = await main(["--dry-run"], {
        repoRoot: root,
        runner: async () => {
          throw Error("Unexpected Host or code Git call");
        },
        output: {
          stdout: (line) => output.push(line),
          stderr: (line) => output.push(line),
        },
      });
      assert.equal(code, 0, output.join("\n"));
      assert.match(output.join("\n"), new RegExp(`dry-run.*${request.ref.id}`));
      assert.equal(
        await stat(join(root, ".patchmill", "state", "feed")).then(
          () => true,
          () => false,
        ),
        false,
      );
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  },
);
