import assert from "node:assert/strict";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { CONFIG_FILE } from "../../../config/config.ts";
import type { Feed, Request } from "../../../feed/types.ts";
import type { FeedRuntime } from "../run-once/feed.ts";
import { main } from "./main.ts";

const request: Request = {
  kind: "request",
  ref: { source: "local:specs", kind: "request", id: "ticket-x:7" },
  title: "Feature",
  body: "Implement",
  author: "human",
  createdAt: "2026-01-01",
  revision: "one",
  state: "open",
  status: "ready",
};

test("continuous Feed mode reads its queue and never constructs a Host", async () => {
  const root = await mkdtemp(join(tmpdir(), "pm-feed-run-"));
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
          routes: { proposal: "code" },
        },
      }),
    );
    const feed: Feed = {
      source: request.ref.source,
      describe: () => ({ read: ["request"], write: ["proposal"] }),
      list: async () => ({ items: [request] }),
      get: async () => request,
      create: async () => {
        throw Error("no write");
      },
      update: async () => {
        throw Error("no write");
      },
    };
    const events: string[] = [];
    const code = await main(
      ["--proposal-feed", "code", "--publish-proposal", "hold"],
      {
        repoRoot: root,
        runner: async () => {
          throw Error("Host CLI was called");
        },
        output: {
          stdout: (line) => events.push(line),
          stderr: (line) => events.push(line),
        },
        createFeedRuntime: async (config) =>
          ({
            config,
            repoRoot: root,
            work: config.work,
            feed,
            intake: feed,
            destinations: new Map([["code", feed]]),
            queue: {
              ingest: async () => {
                events.push("ingest");
              },
              next: async () => request,
            },
            git: { remoteDefaultBranch: async () => "main" },
          }) as unknown as FeedRuntime,
        runOneFeedItem: async (ref, _deps, opts) => {
          assert.deepEqual(ref, request.ref);
          assert.equal(opts.route?.hold, true);
          events.push("run");
          return {
            status: "ready-to-publish",
            ref,
            branch: "agent/feed-x",
            worktree: root,
            baseBranch: "main",
            item: { origin: ref, context: [] },
          };
        },
        acquireLifetimeLock: async () => ({
          path: join(root, "lock"),
          record: {
            instanceId: "1",
            pid: 1,
            processStart: null,
            host: "h",
            repository: root,
            startedAt: "now",
          },
          release: async () => {
            events.push("unlock");
          },
        }),
        runRunnerShell: async (input) => {
          assert.equal(await input.triageGate.tryGrant(), undefined);
          assert.deepEqual(
            await input.workSource.pass(new AbortController().signal),
            { kind: "worked" },
          );
          return { kind: "stopped" };
        },
      },
    );
    assert.equal(code, 0, events.join("\n"));
    assert.deepEqual(
      events.filter((line) => ["ingest", "run", "unlock"].includes(line)),
      ["ingest", "run", "unlock"],
    );
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});
