import assert from "node:assert/strict";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { CONFIG_FILE } from "../../../config/config.ts";
import { feedKey, type Feed, type Request } from "../../../feed/types.ts";
import type { FeedRuntime } from "./feed.ts";
import { main } from "./main.ts";
import { main as releaseMain } from "../release/main.ts";

const request: Request = {
  kind: "request",
  ref: {
    source: "github:https://github.com/o/code",
    kind: "request",
    id: "opaque:a/b-7",
  },
  title: "Feature",
  body: "Code it",
  author: "human",
  createdAt: "2026-01-01",
  revision: "one",
  state: "open",
  status: "ready",
};

test("Feed run-once accepts opaque keys and a named held destination without creating a Host", async () => {
  const root = await mkdtemp(join(tmpdir(), "pm-feed-cli-"));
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
          publish: { proposal: "hold" },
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
    const messages: string[] = [];
    let called = 0;
    const code = await main(
      [
        "--item",
        feedKey(request.ref),
        "--proposal-feed",
        "code",
        "--publish-proposal",
        "hold",
        "--dry-run",
      ],
      {
        repoRoot: root,
        runner: async () => {
          throw Error("Host factory was called");
        },
        output: {
          stdout: (line) => messages.push(line),
          stderr: (line) => messages.push(line),
        },
        createFeedRuntime: async (config) =>
          ({
            config,
            repoRoot: root,
            work: config.work,
            feed,
            intake: feed,
            destinations: new Map([["code", feed]]),
            queue: { ingest: async () => {}, next: async () => null },
            git: { remoteDefaultBranch: async () => "main" },
          }) as unknown as FeedRuntime,
        runOneFeedItem: async (ref, _deps, options) => {
          called++;
          assert.deepEqual(ref, request.ref);
          assert.equal(options.route?.destination, feed.source);
          assert.equal(options.route?.hold, true);
          assert.equal(options.dryRun, true);
          return { status: "dry-run", ref };
        },
      },
    );
    assert.equal(code, 0, messages.join("\n"));
    assert.equal(called, 1);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test("Feed-only switches are rejected clearly on a legacy Host config", async () => {
  const root = await mkdtemp(join(tmpdir(), "pm-host-cli-"));
  try {
    await writeFile(join(root, CONFIG_FILE), "{}");
    const messages: string[] = [];
    assert.equal(
      await main(["--item", feedKey(request.ref)], {
        repoRoot: root,
        output: {
          stdout: (line) => messages.push(line),
          stderr: (line) => messages.push(line),
        },
        runner: async () => {
          throw Error("Host factory should not run");
        },
      }),
      1,
    );
    assert.match(messages.join("\n"), /Feed mode|work.mode=feed/i);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test("release --item publishes a held Feed proposal without Host issue parsing", async () => {
  const root = await mkdtemp(join(tmpdir(), "pm-feed-release-"));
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
    const output: string[] = [];
    let released = 0;
    const code = await releaseMain(["--item", feedKey(request.ref)], {
      repoRoot: root,
      runner: async () => {
        throw Error("Host factory called");
      },
      output: {
        stdout: (line) => output.push(line),
        stderr: (line) => output.push(line),
      },
      createFeedRuntime: async () =>
        ({
          publication: {
            releaseProposal: async (ref: unknown) => {
              assert.deepEqual(ref, request.ref);
              released++;
              return {
                ...request,
                kind: "proposal",
                ref: { source: request.ref.source, kind: "proposal", id: "41" },
              };
            },
          },
        }) as unknown as FeedRuntime,
    });
    assert.equal(code, 0, output.join("\n"));
    assert.equal(released, 1);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test("an operator can explicitly promote a review Feed item to work", async () => {
  const root = await mkdtemp(join(tmpdir(), "pm-feed-act-"));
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
        throw Error("unused");
      },
      update: async () => {
        throw Error("unused");
      },
    };
    const output: string[] = [];
    const code = await main(["--item", feedKey(request.ref), "--act"], {
      repoRoot: root,
      runner: async () => {
        throw Error("Host CLI called");
      },
      output: {
        stdout: (line) => output.push(line),
        stderr: (line) => output.push(line),
      },
      createFeedRuntime: async (config) =>
        ({
          config,
          repoRoot: root,
          work: config.work,
          feed,
          intake: feed,
          destinations: new Map([["code", feed]]),
          git: { remoteDefaultBranch: async () => "main" },
        }) as unknown as FeedRuntime,
      runOneFeedItem: async (ref, deps) => {
        assert.equal(await deps.decide?.(request, []), "act");
        return { status: "deferred", ref };
      },
    });
    assert.equal(code, 0, output.join("\n"));
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});
