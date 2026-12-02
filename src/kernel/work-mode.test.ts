import assert from "node:assert/strict";
import { test } from "node:test";
import { parseConfig } from "../config/config.ts";
import {
  workMode,
  proposalPolicy,
  selectFeedDestination,
  validateFeedRoutes,
} from "./work-mode.ts";
import type { Feed, FeedKind } from "../feed/types.ts";

function writable(source: string, write: readonly FeedKind[]): Feed {
  return {
    source,
    describe: () => ({ read: [], write }),
    list: async () => ({ items: [] }),
    get: async () => {
      throw Error("unused");
    },
    create: async () => {
      throw Error("unused");
    },
    update: async () => {
      throw Error("unused");
    },
  };
}
function config(routes: Record<string, string> = {}) {
  return parseConfig({
    work: {
      mode: "feed",
      feeds: { a: { plugin: "a" }, b: { plugin: "b" } },
      intake: { plugin: "bundle", members: ["a", "b"] },
      routes,
    },
  });
}

test("omitted work and explicit Host mode retain Host selection", () => {
  assert.equal(workMode(parseConfig({})), "host");
  assert.equal(workMode(parseConfig({ work: { mode: "host" } })), "host");
  assert.equal(workMode(config()), "feed");
});

test("publication requires a unique capable destination before execution", () => {
  const a = writable("a", ["proposal"]);
  const b = writable("b", ["proposal"]);
  const feeds = {
    intake: a,
    destinations: new Map([
      ["a", a],
      ["b", b],
    ]),
  };
  assert.throws(() => validateFeedRoutes(config(), feeds), /ambiguous/i);
  assert.throws(
    () => validateFeedRoutes(config({ proposal: "missing" }), feeds),
    /destination/i,
  );
  assert.throws(
    () => validateFeedRoutes(config({ proposal: "b", comment: "b" }), feeds),
    /comment/i,
  );
  const routed = config({ proposal: "b" });
  validateFeedRoutes(routed, feeds);
  assert.equal(selectFeedDestination(routed, feeds, "proposal").source, "b");
  assert.equal(
    selectFeedDestination(routed, feeds, "proposal", { destination: "a" })
      .source,
    "a",
  );
});

test("duplicate origin identities are rejected and publish policy can be overridden per run", () => {
  const a = writable("same", ["proposal"]);
  const feeds = {
    intake: a,
    destinations: new Map([
      ["a", a],
      ["b", a],
    ]),
  };
  assert.throws(
    () => validateFeedRoutes(config({ proposal: "a" }), feeds),
    /duplicate.*source/i,
  );
  assert.equal(proposalPolicy(config({ proposal: "a" })), "hold");
  assert.equal(proposalPolicy(config({ proposal: "a" }), "auto"), "auto");
});
