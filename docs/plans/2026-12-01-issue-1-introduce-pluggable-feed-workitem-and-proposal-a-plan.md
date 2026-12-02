# Issue #1: Pluggable Feed Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:executing-plans
> to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for
> tracking.

**Goal:** Deliver a standalone Feed plugin contract with equivalent GitHub and
Forgejo adapters, while preserving the numeric Host execution path.

**Architecture:** The Feed seam lives in `src/feed/`; plugins return it directly
without a Host. Built-in adapters translate existing provider transport into
normalized WorkItems and Proposals. The existing kernel, state store, and dstask
Host plugin remain unchanged.

**Tech Stack:** TypeScript, Node test runner, CommonJS plugin fixtures, existing
`gh` and `tea` command transports.

**Spec:**
[Issue #1 design](../specs/2026-12-01-issue-1-introduce-pluggable-feed-workitem-and-proposal-a-design.md).

**Inputs:** [Glossary](../../GLOSSARY.md);
[spec visual](../specs/2026-12-01-issue-1-introduce-pluggable-feed-workitem-and-proposal-a-design.md#visual-explanation).
There is no UI mockup or HTML companion.

## Global constraints

- Keep `src/host/types.ts`, `src/host/factory.ts`, `src/kernel/run-once.ts`,
  numeric local state, and dstask behavior compatible.
- Do not add dstask writes or its Git proposal convention. No upstream PR.
- Source-scoped native IDs remain opaque strings. A configured external plugin
  must load without provider selection.
- Use only operator configuration for module paths. Fail closed on malformed
  modules.

## Review focus

- Identical native IDs in separate sources do not collide: test source and kind
  identity in Task 1.
- A required question that fails to post does not record status: test in Task 2.
- A PR from another issue or repository does not attach to this WorkItem: test
  in Task 3.
- An invalid external module cannot silently select GitHub: test in Task 4.
- Deleted PR heads are not attached or returned from direct lookup; merged and
  closed owned PRs remain discoverable: test in Task 3.

## File map

- `src/feed/types.ts`: public Feed, WorkItem, Proposal, reply, status and ID
  interface.
- `src/feed/github.ts`, `src/feed/forgejo.ts`: provider mapping and
  provider-specific proposal association.
- `src/feed/factory.ts`: external factory loading, independent of Host plugin
  configuration.
- `package.json`, `tsconfig.build.json`, `tsconfig.feed-types.json`: installed
  `patchmill/feed` runtime and declarations.
- `src/feed/*.test.ts`: behavior checks through the Feed interface, with fake
  transports and an outside-package fixture.
- `docs/devops/feed-adapters.md`: operator and third-party adapter contract,
  capabilities, configuration, and migration boundary.

## Visual explanation

Task order keeps the new seam separate from legacy execution:

```text
1. Define Feed and source identity
   ├── 2. GitHub adapter
   └── 3. Forgejo adapter
   4. External plugin loading and guide (depends on 1, not 3)
          5. Legacy regression and integration verification
```

## Task 1: Define the Feed interface

**Files:** Create `src/feed/types.ts`, `src/feed/types.test.ts`.

**Interfaces:** Produce `Feed` with `source: string`,
`listWorkItems(): Promise<WorkItem[]>`,
`getWorkItem(id: string): Promise<WorkItem>`,
`getProposal(id: string): Promise<Proposal>`,
`addReply(workItemId: string, body: string): Promise<string>`,
`setStatus(workItemId: string, update: StatusUpdate): Promise<string[]>`, and
`updateProposalBody(id: string, body: string): Promise<void>`. `WorkItem`
includes `id`, `source`, `title`, `body`, `url`, `author`, `createdAt`, `state`,
`status`, `replies`, and `proposals`. `Proposal` includes `id`, `source`,
`workItemId`, `url`, `state`, `draft`, `body`, `headRepository`, `headBranch`,
`baseBranch`. `Reply` includes stable `id`, `author`, `body`, `createdAt`,
`url?`. `addReply` returns the URL string, not a synthesized Reply. Reuse
`StatusUpdate` and `WorkflowStatus` from `src/kernel/workflow-state.ts` as types
only. Export
`feedKey(source: string, kind: "workItem" | "proposal", id: string): string`
with collision-safe encoding.

- [ ] Write behavior tests for `feedKey`: different sources or kinds differ,
      embedded separators do not collide, and `task-uuid` is accepted.
- [ ] Run `node --test src/feed/types.test.ts`; expect RED (missing module).
- [ ] Implement types and `feedKey` with validated nonempty strings and
      unambiguous serialization (for example
      `JSON.stringify([source, kind, id])`).
- [ ] Run `node --test src/feed/types.test.ts && npm run check:types`; expect
      PASS.
- [ ] Commit `feat(feed): define source-scoped work contract`.

## Task 2: GitHub Feed adapter

**Files:** Create `src/feed/github.ts`, `src/feed/github.test.ts`.

**Interfaces:** Consume Task 1. Produce a built-in `createGitHubFeed` that
constructs `GitHubHost` and `WorkflowState` from one provider configuration and
derives `source` from the provider and issue repository. Permit a test-only
provider transport underneath this pair; do not accept an independently supplied
workflow. Keep the injected Host internal to the built-in adapter. A detail read
populates replies; a list can omit them. Normalize the provider number with
`String(number)`, never expose `number` to Feed callers. Construct the workflow
from the same Host. For local mode, pass the verbatim question to
`workflow.setStatus` so it posts the text and records `questionUrl`. For label
mode, post the verbatim question via that Host before `workflow.setStatus` with
`question` omitted; the workflow may then post an optional summary. On question
failure do not write status; on label failure report the already-posted question
URL. Keep this Feed-only behavior separate from legacy kernel writes.

- [ ] Write a fake-transport behavior test for fresh listing, complete paged
      detail replies, status precedence, question-without-summary validation,
      required-question failure with the verbatim question posted before status
      in both local and label modes, local `questionUrl` attribution, label-mode
      question-before-status with no duplicate or summary-only required
      question, a posted-question URL in the error when a later label write
      fails without recording status, optional-reply warning, unknown-or-PR-kind
      item rejection before any reply or status mutation, created reply URL, and
      body update. Exercise `getProposal` and missing ID; reject direct lookup
      or body update of a wrong-kind, wrong-repository, unrelated, or
      deleted-head PR before writing.
- [ ] Run `node --test src/feed/github.test.ts`; expect RED.
- [ ] Implement mapping with a Host and workflow constructed together from one
      provider configuration; derive source from the issue repository.
      Synchronize local state before listing; validate item kind and source
      before status or reply writes. Add private pagination for GitHub detail
      replies and all-state PR queries; do not rely on `gh issue view` comment
      completeness. Do not change existing Host methods. Report write failures
      explicitly.
- [ ] Run
      `node --test src/feed/github.test.ts src/host/github-gh.test.ts src/kernel/label-workflow.test.ts src/kernel/local-workflow.test.ts`;
      expect PASS.
- [ ] Commit `feat(feed): adapt GitHub tickets and proposals`.

## Task 3: Forgejo Feed adapter and provider parity

**Files:** Create `src/feed/forgejo.ts`, `src/feed/forgejo.test.ts`; modify
shared Feed mapping only if Task 2 duplicates behavior.

**Interfaces:** Consume Task 1 and Task 2's normalized behavior. Produce a
built-in `createForgejoFeed` with the same source-bound Host and WorkflowState
construction as GitHub; do not accept an independently supplied workflow.
Associate proposals using existing `isIssueBranch` conventions, native issue
number, and `pushRepository` ownership, not a body substring or current title
slug. Query all PR states and pages with provider-private methods, including a
direct lookup by native PR number; reject deleted heads without ownership proof.
The provider number conversion stays inside the adapter.

- [ ] Write a parameterized observable contract test against both adapters:
      ticket list/detail, replies, status, post, proposal lookup/update with
      immediate ownership recheck before mutation, unrelated or wrong-repository
      PR exclusion, deleted head, issue-as-PR rejection, and missing item.
      Include closed/merged PR cases, an old slug, a foreign same-named head, a
      later reply page, a created reply URL followed by a detail read, and a
      deleted head excluded from attachment and lookup.
- [ ] Run `node --test src/feed/github.test.ts src/feed/forgejo.test.ts`; expect
      RED for Forgejo.
- [ ] Implement Forgejo mapping and any justified shared private mapping. Keep
      status semantics identical.
- [ ] Run
      `node --test src/feed/github.test.ts src/feed/forgejo.test.ts src/host/forgejo-tea.test.ts`;
      expect PASS.
- [ ] Commit `feat(feed): adapt Forgejo with provider parity`.

## Task 4: Load an independent external Feed

**Files:** Create `src/feed/factory.ts`, `src/feed/factory.test.ts`,
`docs/devops/feed-adapters.md`, `tsconfig.feed-types.json`; modify
`package.json`, `tsconfig.build.json` as needed for a package export and
declaration generation. No new run config is introduced: loading is programmatic
in this slice.

**Interfaces:** Produce
`loadFeed(input: { repoRoot: string; plugin: string; options: Record<string,string>; load?: (path: string) => unknown }): Feed`;
factory receives `{ repoRoot, options }`. Export `patchmill/feed` with compiled
ESM runtime (`dist/src/feed/index.js`) and declaration
(`dist/src/feed/index.d.ts`). Create `src/feed/index.ts` re-exporting types,
`loadFeed`, and built-in GitHub and Forgejo constructors for programmatic
consumers; make normal `npm run build` emit runtime and declarations using
`tsconfig.feed-types.json` with `noCheck: false` and NodeNext settings, or a
focused declaration build that type-checks. Add `package.json` export `./feed`
with `types` and `import` entries for the included artifacts; existing `prepack`
invokes this complete build. Keep `createHost` and `host.plugin` unchanged. npm
metadata edits require a Nix build.

- [ ] Create an outside-package fixture under a temporary directory from
      `npm pack` with its normal prepack build (no `--ignore-scripts` or manual
      declaration step); install the tarball locally without network. Import
      `patchmill/feed` runtime and compile a TypeScript fixture against its
      declarations. Load a relative plugin path and a package specifier from the
      external fixture root; return a nonnumeric WorkItem and Proposal, then
      read them. Never call built-in provider selection. Test missing factory,
      bad result, and missing module.
- [ ] Run `node --test src/feed/factory.test.ts`; expect RED.
- [ ] Implement loader with repository-relative resolution and Node package
      resolution rooted at `repoRoot`. Document Node format, config, source
      identity, capabilities, ordering, pagination, errors, old-run migration
      limits, and the read-only dstask exception.
- [ ] Run
      `node --test src/feed/factory.test.ts src/host/factory.test.ts && npm run build && npx tsc -p tsconfig.feed-types.json && npm run check:types`;
      expect PASS. Use existing locally installed TypeScript, without network.
- [ ] Commit `feat(feed): load external adapters independently`.

## Task 5: Integration and compatibility

**Files:** Modify only files required by observed failures; keep the numeric
legacy state format unchanged.

- [ ] Run focused
      `node --test extensions/dstask/plugin.test.cjs src/kernel/run-once.test.ts src/kernel/pull-request.test.ts src/kernel/local-workflow.test.ts src/kernel/review-wait.test.ts`.
      Expect PASS; inspect any failure before changing contracts.
- [ ] Run `npm test` in a clean worktree at integration. Expect PASS. Because
      `package.json` changes, run the Nix build as required by `AGENTS.md`
      (`nix build .#default` or the repository's documented build target);
      record any unavailable Nix tooling as a verification limit.
- [ ] Inspect `git diff --check`, guide links, package export resolution from
      the external fixture, and git status. Do not add tests for static
      documentation.
- [ ] Commit any integration fixes. Keep the implementation pull request
      targeted at `feature/dstask-host-plugin` on `whitmo/patchmill`.

## Execution

Use `executing-plans` inline on the provided issue branch, task by task. No
per-task subagent review is authorized by this plan. Review the combined
implementation at the end.

## Companion artifacts

- `GLOSSARY.md`: [domain terms](../../GLOSSARY.md).

## Planning review

- Scope: plan and
  `docs/specs/2026-12-01-issue-1-introduce-pluggable-feed-workitem-and-proposal-a-design.md`.
- Reviewer: canonical `reviewer`, `openai-codex/gpt-6.2-sol`, high thinking;
  base `fd356c3834d0c2cc34b2407d103934970ef47233`.
- Initial pass: independent source survey identified five blockers. Initial body
  hashes were not captured before edits; this is not a ready receipt.
- B1 accepted: package export and outside-package fixture. B2 accepted:
  all-state PR discovery and explicit ownership. B3 accepted: complete reply
  paging and posted URL. B4 accepted: reject incomplete question updates. B5
  accepted: synchronize local listing and pre-read missing items.
- Scoped confirmation: B3 resolved; B1, B2, B4, and B5 remain blockers as
  recorded in the specification review. Outcome **blocked**. No further revision
  or review is authorized in this bounded pass.
- Inspection limits: no normal packed-artifact verification, live provider
  calls, or full suite. Final reviewed plan body SHA-256:
  `d9eaed5b5b28d4be59a9c48b799819a75babac993f7e5933746ef5e8dc21f3ee`; compared
  spec body SHA-256:
  `96528e2c588670908a5d9646642d33d3c94922743a99b008d550d6d467ac324f`.
- Follow-up review (2026-12-01): after the operator authorized revision on issue
  #1, an independent read-only general-purpose reviewer checked
  provider/workflow code and both revised documents. B1, B2, and B5 are ready;
  B4 now preserves the question in both tracking modes, and the package exports
  its built-in adapters. Scoped confirmation found the label-write failure URL
  assertion; after adding it, outcome **ready**. This reviews the plan, not
  working adapters or live providers. Reviewed spec body SHA-256:
  `4bc9ef48f0519cfaf0bf4af890a05f84bc003c83e5d2782c720c09aa3594d37e`; plan body
  SHA-256: `380b488eebf333930e22e714365675db4f19c4cabf12c670bd7db0ac18fc31f0`.
