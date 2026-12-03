import assert from "node:assert/strict";
import { test } from "node:test";
import { triageFeedItem } from "./triage.ts";
import type { Request, Comment, Proposal } from "../../feed/types.ts";

const request: Request = {
  kind: "request",
  ref: { source: "source", kind: "request", id: "7" },
  title: "Task",
  body: "work",
  author: "human",
  createdAt: "2026-01-01",
  revision: "one",
  state: "open",
  status: "ready",
};
const comment: Comment = {
  kind: "comment",
  ref: { source: "source", kind: "comment", id: "8" },
  parent: request.ref,
  author: "human",
  body: "please consider",
  createdAt: "2026-01-02",
  revision: "one",
};
const proposal: Proposal = {
  kind: "proposal",
  ref: { source: "source", kind: "proposal", id: "9" },
  title: "PR",
  body: "code",
  author: "agent",
  createdAt: "2026-01-02",
  revision: "one",
  state: "open",
  draft: true,
  headRepository: "a/repo",
  headBranch: "branch",
  baseBranch: "main",
};

test("only open ready requests automatically become work; comments and proposals wait", async () => {
  assert.equal(await triageFeedItem(request, [], {}), "act");
  assert.equal(
    await triageFeedItem({ ...request, status: "needsInfo" }, [], {}),
    "defer",
  );
  assert.equal(
    await triageFeedItem({ ...request, state: "closed" }, [], {}),
    "defer",
  );
  assert.equal(await triageFeedItem(comment, [request], {}), "defer");
  assert.equal(await triageFeedItem(proposal, [], {}), "defer");
});

test("an explicit triage decision can promote a comment with its context", async () => {
  assert.equal(
    await triageFeedItem(comment, [request], {
      decide: async (item, context) => {
        assert.deepEqual(item.ref, comment.ref);
        assert.deepEqual(context[0]?.ref, request.ref);
        return "act";
      },
    }),
    "act",
  );
});
