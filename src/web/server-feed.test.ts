import assert from "node:assert/strict";
import { test } from "node:test";
import { startWebFixture } from "../../test-support/web-fixture.ts";
import { createSampleRunDataSource } from "./sample-data.ts";
import {
  feedKey,
  type FeedRef,
  type Request,
  type Proposal,
} from "../feed/types.ts";

const request: Request = {
  kind: "request",
  ref: { source: "dstask:branch/name", kind: "request", id: "id:some/path" },
  title: "A task",
  body: "Do it",
  author: "human",
  createdAt: "2026-01-01",
  revision: "one",
  state: "open",
  status: "ready",
};
const proposal: Proposal = {
  kind: "proposal",
  ref: { source: "github:work", kind: "proposal", id: "101" },
  title: "A task",
  body: "Do it",
  author: "agent",
  createdAt: "2026-01-02",
  revision: "two",
  state: "open",
  target: request.ref,
};

test("Feed web routes keep opaque refs, require authentication, and never treat them as issue numbers", async (t) => {
  const calls: string[] = [];
  const source = {
    ...createSampleRunDataSource(),
    feed: {
      list: async () => [request],
      get: async (ref: FeedRef) => {
        assert.deepEqual(ref, request.ref);
        calls.push("get");
        return request;
      },
      run: async (ref: FeedRef, options: unknown) => {
        assert.deepEqual(ref, request.ref);
        assert.deepEqual(options, { proposalFeed: "code", publish: "hold" });
        calls.push("run");
        return { status: "deferred" as const, ref };
      },
      release: async (ref: FeedRef) => {
        assert.deepEqual(ref, request.ref);
        calls.push("release");
        return proposal;
      },
    },
  };
  const f = await startWebFixture(t, { source });
  const key = encodeURIComponent(feedKey(request.ref));
  assert.match(key, /%2F/);
  assert.equal((await f.request(`/api/feed/items/${key}`)).status, 401);
  assert.equal(
    (await f.request("/api/feed/items", { cookie: f.cookie })).status,
    200,
  );
  const item = await f.request(`/api/feed/items/${key}`, { cookie: f.cookie });
  assert.equal(item.status, 200);
  assert.deepEqual(JSON.parse(item.body).ref, request.ref);
  assert.equal(
    (
      await f.request(
        `/api/feed/items/${key}/run?proposal-feed=code&publish=hold`,
        { method: "POST", cookie: f.cookie, headers: { Origin: f.origin } },
      )
    ).status,
    200,
  );
  assert.equal(
    (
      await f.request(`/api/feed/items/${key}/release`, {
        method: "POST",
        cookie: f.cookie,
        headers: { Origin: f.origin },
      })
    ).status,
    200,
  );
  assert.deepEqual(calls, ["get", "run", "release"]);
  assert.equal(
    (await f.request("/api/feed/items/%7Bbad", { cookie: f.cookie })).status,
    400,
  );
});
