# Issue #1: Pluggable Feed, WorkItem, and Proposal design

## Intent and scope

Patchmill needs a work source that does not assume GitHub issues or numeric IDs.
A Feed supplies WorkItems; a WorkItem owns replies, status, and Proposals. An
external package must supply this interface without constructing a GitHub or
Forgejo Host. This slice establishes and exercises that seam; the existing
numeric kernel remains the production execution path. A later scoped issue must
migrate kernel selection, run state, branch names, prompts, and web routes
before nonnumeric WorkItems can run end-to-end. Do not claim that a standalone
Feed is runnable by the old kernel.

GitHub and Forgejo Feed adapters provide the same observable operations.
Existing issue runs, local state, resume, PR review, and the read-only dstask
Host prototype retain their current paths and behavior. Dstask writes, a dstask
Git Proposal convention, communication-leakage policy, and an upstream PR are
excluded. No browser-visible change exists; frontend design does not apply.

## Approaches

- **Replace Host and the kernel together:** immediate end-to-end opaque IDs, but
  changes every persisted path and resume key in one release. Rejected as a
  big-bang migration.
- **Add a numeric wrapper over Host plugins:** fast but makes the numeric issue
  number and a built-in Host permanent requirements. Rejected.
- **Add a standalone Feed seam beside the old Host path:** independently
  testable adapters and external loading now; old runs continue unchanged.
  Chosen. The cost is that the new seam is not yet the kernel execution path.

## Contract and ownership

Create `src/feed/types.ts` as the public TypeScript interface and
`docs/devops/feed-adapters.md` as its consumer guide. Export the interface
through the package's existing public export pattern if the package has one;
otherwise document a stable package subpath. Define `Feed` as source identity
plus `listWorkItems`, `getWorkItem(id)`, and `getProposal(id)` or equivalent
operations that return source-owned objects. Define a WorkItem with `id`, title,
body, source URL, author, creation time, open/closed state, replies, workflow
status, and its associated Proposals. Provide explicit operations to add a reply
and update status. Define a Proposal with `id`, URL, open/merged/closed state,
draft flag, body, head repository and branch, base branch, and body update. The
interface may group operations under the objects rather than under Feed, but
must keep the same behavior for both adapters. An empty Proposal collection is
valid. A missing ID rejects explicitly; unsupported write capability rejects
explicitly, never reports success.

`Feed.source` is a stable, nonempty namespace supplied by the plugin. IDs are
nonempty native strings, unique only within that source and entity kind. No
numeric parsing, hashing, or global uniqueness is required. The tuple
`(source, kind, id)` identifies one object; a Proposal's `workItemId` explicitly
associates it with its WorkItem. A listing can omit expensive replies, but a
detail read returns the complete conversation and associated Proposals. Reply
authors, bodies, timestamps, and native stable reply IDs distinguish replies.
`addReply` returns the created reply URL; a later detail read resolves its
identity. Provider adapters must page complete conversations; GitHub's single
`gh issue view` comment list is not proof of completeness. Status updates
require a nonempty summary when a question exists; reject invalid updates before
writing. Pass the verbatim `StatusUpdate.question` to the required reply, not
the summary, and confirm that reply succeeds before recording status. In local
mode, pass the question through `LocalWorkflowState.setStatus`, which posts it
and records its URL. In label mode, the Feed adapter first posts the question
through its bound Host, then calls `LabelWorkflowState.setStatus` with the
question omitted, so the existing summary comment remains optional and no
duplicate or summary-only required question is posted. If the later label write
fails, report the posted question URL and do not claim status was recorded. This
Feed-only wrapper does not change legacy kernel status behavior. With a valid
question, a failed post leaves status unchanged. An optional summary reply
failure after status recording returns a warning. Forgejo can partially add a
label before removal fails; report the partial mutation as an error, never claim
an unchanged status. Built-in adapters construct their Host and WorkflowState
together from the same provider configuration; derive their Feed source from
that provider and issue repository rather than accepting an unrelated source or
independently supplied workflow. A test-only transport may be injected
underneath that pair. Synchronize local state before listing. Before any status
or reply write, verify the item exists in this source and is a real issue, not a
PR returned by an issues endpoint; `Host.viewIssue` alone does not prove its
kind. Document authentication, pagination, completeness, errors, and read-only
capabilities in the interface.

The Feed loader in `src/feed/factory.ts` accepts an injected module loader,
repository root, plugin path and string options; it does not construct a Host.
This slice exposes programmatic loading, not a new `patchmill run` config field.
Ship `patchmill/feed` in `package.json` exports with compiled ESM runtime and
TypeScript declarations included in the tarball. Export built-in GitHub and
Forgejo Feed constructors alongside types and `loadFeed` so package consumers
can instantiate them programmatically; do not add kernel selection in this
slice. The normal `npm run build` must emit both; existing `prepack` must invoke
that same complete build. The outside-package fixture runs normal `npm pack`
(including prepack), installs the tarball, and imports both runtime and types
without building from source. A plugin exports a factory returning a Feed. Load
failures and invalid exports fail closed with a useful path, without falling
back to a built-in provider. Resolve a configured local path relative to the
repository root; allow a package specifier through Node resolution from that
repository. Avoid executing arbitrary plugin paths from issue text; only
operator configuration chooses the plugin. The package import path and runtime
module format must be documented and exercised by an outside-package fixture.

`src/feed/github.ts` and `src/feed/forgejo.ts` are adapters, not changes to the
old Host interface. Proposal association uses the existing Issue branch naming
rule and the push-repository owner. Query all PR states and pages through
private provider transport, not only the open-PR Host method. A deleted head
repository cannot prove ownership and is excluded from associated proposals and
direct lookup; never infer ownership from its branch name alone. An old branch
slug still matches by issue number; a same-named head in another repository does
not. Direct lookup by Proposal ID queries the provider by native PR number after
strict numeric parsing of built-in IDs; the Feed interface itself never parses
IDs. Both direct lookup and update must verify the fetched object is a PR in the
configured proposal repository, with a provably owned head and branch
associating it to an existing WorkItem from this Feed. Re-fetch and recheck that
ownership immediately before a body update; reject wrong-repository, wrong-kind,
unrelated, or unverifiable proposals without mutation. Feed adapters may add
provider-specific internal query methods rather than expand the shared legacy
Host interface. They may reuse existing `GitHubHost` and `ForgejoHost`
internally for issue and PR transport, but expose only Feed behavior to
consumers. The adapter, not the caller, maps numeric issue/PR numbers to native
strings, filters proposals by the associated WorkItem, and owns pagination,
conversation loading, status/reply writes, and review/body updates. Git
repository operations remain inside the existing kernel; the Feed does not own
Git. An injected transport/Host is an internal seam for provider tests; external
plugins are never required to accept it. Avoid a thin translation that simply
exposes the entire Host interface again.

The legacy seam remains `src/host/types.ts` and `src/host/factory.ts`.
`src/cli/commands/run-once/deps.ts` continues to inject `Host` into
`WorkflowState`, `run-once`, and PR review until the kernel migration.
`src/kernel/label-workflow.ts` and `src/kernel/local-workflow.ts` retain their
current ordering and persistence. Do not reinterpret old `.patchmill` issue
copies or issue-number branch names as Feed IDs. This preserves locality: the
new Feed adapters own provider translation while legacy state retains numeric
ownership. Removing the adapters would force every Feed caller to understand
provider-specific conversations and proposals.

## Scenarios and verification

- Two sources each return native ID `7`: both objects remain distinct by source.
  A nonnumeric `task-uuid` is retrieved without number conversion.
- GitHub and Forgejo list a ticket, read its complete replies across pages, set
  its status, post a reply, and find/update its associated PR through the same
  interface. A PR for a different ticket or from another repository is not
  attached. Deleted PR heads cannot pass the association check and direct lookup
  rejects them.
- An external CommonJS package factory returns a Feed directly, with no built-in
  provider selection. Invalid module or missing item produces an explicit error.
- A question without summary fails validation before mutation. A required
  question post fails: status remains unchanged. An optional reply failure after
  status change returns a warning. A missing WorkItem never creates local
  status.
- Legacy Host tests and kernel resume/review tests still pass; dstask's existing
  read-only tests continue to reject writes. No state migration runs.

Apply the Testing Value Gate to behavior and interface tests above. Use direct
inspection for documentation and static config; do not add tests for literal
text.

## Open assumptions

The issue allows the full kernel migration as another scoped issue. Choose a
standalone Feed alongside the existing execution path for this slice, because
changing durable numeric keys now risks corrupting resume. A maintainer can
request the subsequent migration before exposing nonnumeric Feed runs to
operators.

## Visual explanation

The new external seam does not replace the existing run path in this slice:

```text
external package ──> Feed interface <── GitHub / Forgejo Feed adapters
                         │
                         └── WorkItem ── replies, status, Proposals

existing run-once ──> WorkflowState ──> Host
                              │             └── dstask read-only prototype
                              └── local numeric state (when configured)
```

## Companion artifacts

- `GLOSSARY.md`: [domain terms](../../GLOSSARY.md).

## Planning review

- Scope: specification and
  `docs/plans/2026-12-01-issue-1-introduce-pluggable-feed-workitem-and-proposal-a-plan.md`.
- Reviewer: canonical `reviewer`, `openai-codex/gpt-6.2-sol`, high thinking;
  base `fd356c3834d0c2cc34b2407d103934970ef47233`.
- Initial pass: independent source survey found five blockers. Initial body
  hashes were not captured before edits; do not treat this entry as a ready
  receipt.
- B1 accepted: add installed runtime and declaration export and outside-package
  test. B2 accepted: specify provider-private PR enumeration and ownership. B3
  accepted: page replies and return posted reply URL. B4 accepted: validate
  question inputs and report partial writes. B5 accepted: synchronize listings
  and pre-read before status writes.
- Scoped confirmation: B3 resolved. B1 still lacks normal prepack declarations
  and package.json export. B2 lacks lookup/update ownership checks. B4 does not
  guarantee the actual question text. B5 permits mismatched workflow and
  issue-as-PR mutation. All four remain blockers; outcome **blocked**.
- Inspection limits: no live provider calls or installed package validation.
  Final reviewed spec body SHA-256:
  `96528e2c588670908a5d9646642d33d3c94922743a99b008d550d6d467ac324f`; plan body
  SHA-256: `d9eaed5b5b28d4be59a9c48b799819a75babac993f7e5933746ef5e8dc21f3ee`.
- Follow-up review (2026-12-01): after the operator authorized revision on issue
  #1, an independent read-only general-purpose reviewer checked
  provider/workflow code and both revised documents. B1, B2, and B5 are ready;
  B4 now preserves the question in both tracking modes, and the package exports
  its built-in adapters. Scoped confirmation found the label-write failure URL
  assertion; after adding it, outcome **ready**. This reviews the plan, not
  working adapters or live providers. Reviewed spec body SHA-256:
  `4bc9ef48f0519cfaf0bf4af890a05f84bc003c83e5d2782c720c09aa3594d37e`; plan body
  SHA-256: `380b488eebf333930e22e714365675db4f19c4cabf12c670bd7db0ac18fc31f0`.
