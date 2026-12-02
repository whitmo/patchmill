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
  ref: { source: "local:specs", kind: "request", id: "non-numeric/7" },
  title: "Feature",
  body: "Code",
  author: "human",
  createdAt: "2026-01-01",
  revision: "one",
  state: "open",
  status: "ready",
};

test("Feed triage reads opaque item and queues it without creating a Host", async () => {
  const root = await mkdtemp(join(tmpdir(), "pm-feed-triage-"));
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
    const seen: string[] = [];
    const code = await main(["--item", feedKey(item.ref)], {
      repoRoot: root,
      runner: async () => {
        throw Error("Host CLI invoked");
      },
      output: {
        stdout: (line) => seen.push(line),
        stderr: (line) => seen.push(line),
      },
      createFeedRuntime: async (config) =>
        ({
          config,
          repoRoot: root,
          work: config.work,
          feed,
          queue: {
            ingest: async (items: unknown[]) => {
              seen.push(`ingested:${items.length}`);
            },
          },
        }) as unknown as FeedRuntime,
    });
    assert.equal(code, 0, seen.join("\n"));
    assert.ok(seen.includes("ingested:1"));
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});
