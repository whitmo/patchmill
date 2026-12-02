import assert from "node:assert/strict";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { CONFIG_FILE } from "../../../config/config.ts";
import { feedKey, type Feed, type Request } from "../../../feed/types.ts";
import type { FeedRuntime } from "../run-once/feed.ts";
import { main } from "./main.ts";

const item: Request = {
  kind: "request",
  ref: { source: "local:specs", kind: "request", id: "id:a/b" },
  title: "Feature",
  body: "Code",
  author: "human",
  createdAt: "2026-01-01",
  revision: "one",
  state: "open",
  status: "ready",
};

test("Feed status displays opaque item state without requiring local Host workflow state", async () => {
  const root = await mkdtemp(join(tmpdir(), "pm-feed-status-"));
  try {
    await writeFile(
      join(root, CONFIG_FILE),
      JSON.stringify({
        work: {
          mode: "feed",
          intake: { plugin: "github", options: { repository: "o/code" } },
          feeds: {
            code: { plugin: "github", options: { repository: "o/code" } },
          },
        },
      }),
    );
    const lines: string[] = [];
    const feed: Feed = {
      source: item.ref.source,
      describe: () => ({ read: ["request"], write: [] }),
      list: async () => ({ items: [item] }),
      get: async () => item,
      create: async () => {
        throw Error("unused");
      },
      update: async () => {
        throw Error("unused");
      },
    };
    const code = await main(["--item", feedKey(item.ref)], {
      repoRoot: root,
      output: {
        stdout: (line) => lines.push(line),
        stderr: (line) => lines.push(line),
      },
      createFeedRuntime: async (config) =>
        ({
          config,
          repoRoot: root,
          work: config.work,
          feed,
          queue: { entries: async () => [{ item, decision: "defer" }] },
        }) as unknown as FeedRuntime,
    });
    assert.equal(code, 0, lines.join("\n"));
    assert.match(lines.join("\n"), /id:a\/b.*ready.*defer/);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});
