# Feed mode for Patchmill

Status: approved for implementation planning on 2026-12-02. Not yet a working
config.

## Intent

A miller can source work from a GitHub issue, a PR review, a dstask task or
note, or a directory of specifications. Every newly observed item can enter
triage; triage decides whether to act or defer. Work may change the codebase and
create further items in a chosen Feed. The miller controls where and when those
writes happen. Upstream Patchmill has only Host; our fork added a programmatic
Feed interface in PR #2, but `patchmill run` does not use it.

## Approach

Do not shim every source into numeric Host issues and PRs: it would give
comments and files fake identities and make dstask pretend to host PRs. Instead,
add an optional Feed path at the same kernel boundary as Host. Keep `mode: host`
as the default and preserve its current commands, state and outputs.
`mode: feed` uses native item references throughout the queue, workflow,
prompts, worktrees, resume and publication. Branch and path names use a safe
deterministic encoding of those references, never raw source IDs. The kernel
still owns triage, execution and routing; adapters own source-specific reads and
writes. Eventually GitHub and Forgejo Host transports can back Feed adapters,
and Host mode can be retired only after parity, not in this change.

```mermaid
flowchart LR
    Config --> Mode
    Mode --> Host
    Mode --> Feed
    Host --> Kernel
    Feed --> Kernel
    Kernel --> Triage
    Kernel --> GitWorktrees
    Kernel --> WriteRouting
```

## Feed contract

A Feed has the same interface whether backed by one source or composed from
several Feeds. It lists new or changed `FeedItem`s, retrieves one, and creates
or updates the entities its members support. A bundle preserves the originating
source identity on reads and delegates writes to a selected member; it never
guesses between eligible destinations.

`FeedItem` is a fixed union of **Request**, **Comment** and **Proposal**. A
dstask task, GitHub issue or Markdown spec is a Request; a review, reply or
convention-delimited dstask note entry is a Comment; a GitHub PR is a Proposal.
These are observations, not instructions to work. One logical source record
yields one FeedItem. An adapter can map native fields directly, or provide
content and trusted extraction rules for generic normalization; triage
interprets intent, not source-specific storage. Plain notes without a stable
separate identity remain Request content.

Creating a Request, Comment or Proposal returns its FeedItem, not just a URL.
Each has a kind, native opaque ID, stable source identity, author, body, time,
URL where applicable, and links to related items. A durable reference includes
source, kind and ID so providers whose IDs overlap across kinds do not collide.
An update may mutate an existing item; source-generated update events can also
appear as new items. Unsupported writes reject before reporting success. No
adapter has to fabricate an unsupported entity. Mapping instructions come from
operator-installed adapters, never from untrusted item content.

PR items also expose the review and publication facts the kernel needs: draft,
open/closed/merged state, head and base branches, body, and review replies. A
GitHub Feed can create and update them; no Feed is required to support a kind
its source cannot represent. Host-only release commands remain unavailable in
Feed mode until adapted.

The Feed interface from PR #2 is a starting point, not the final contract: its
ticket-shaped `WorkItem` becomes `FeedItem`, with fixed Request, Comment and
Proposal variants and links between them. `WorkItem` names the kernel's accepted
unit of work, not every item seen in a Feed. Existing GitHub and Forgejo
transports remain usable behind revised Feed adapters. The published
`patchmill/feed` entry point changes deliberately within this fork before an
upstream release.

## Queue, provenance and publication

Every newly observed FeedItem is eligible for triage, including Proposals and
Comments. That does **not** mean every item starts a coding run. Triage records
act or defer for its reference. Acting creates a kernel WorkItem containing the
triggering reference and relevant related FeedItems. The queue persists seen
item versions and triage outcomes across restarts; changed items can be
reconsidered. Feed mode writes workflow status to its source and records
run/queue state separately; an unsupported status write cannot claim success.
Before a write, Patchmill records an intent; after the write, it records the
returned item reference, parent links, destination and originating run. Where a
source supports it, an adapter also writes a machine-readable origin marker. Own
outputs are normally deferred, not dropped forever. A new external reply or
review is a distinct item and enters triage. Ambiguous provenance is shown to
triage rather than silently discarded. Tests must prove that a self-created PR
does not loop and an external comment on that PR is considered.

A configured Feed can be a source or a bundle used for intake; other Feeds can
be write destinations. Config supplies a default destination per output entity
and a default publication policy. A miller may override destination and
hold/release publication for an individual run; the choice persists through
resume. Writes to the original item normally return to its source Feed. A dstask
Feed need not create PRs: its run can create a PR item in a configured GitHub
Feed and link both references. A missing capability or route fails explicitly,
without silently falling back to Host. Feed mode holds proposals by default
until the operator releases them; Host mode keeps its existing behavior. Current
agent skills can publish PRs directly with `gh` or `tea`; in Feed mode they hand
the proposed branch and body to the kernel instead. Only the kernel may publish
through a selected Feed, so hold and destination overrides cannot be bypassed.
Host-mode skill instructions remain unchanged.

```mermaid
flowchart LR
    Feed --> FeedItems
    FeedItems --> Queue
    Queue --> ProvenanceCheck
    ProvenanceCheck --> Triage
    Triage --> Deferred
    Triage --> WorkItem
    WorkItem --> Worktree
    Worktree --> RoutedWrite
    RoutedWrite --> Feed
    RoutedWrite --> WriteRecord
    WriteRecord --> ProvenanceCheck
```

## Config and operator surface

A new top-level work mode selects `host` or `feed`; absent means `host`. Feed
config names plugin instances, intake Feeds, per-kind default routes and
publication defaults. Per-run destination and hold/release overrides are
available from the CLI and persisted before work starts. Feed-mode `run`,
`run-once`, `triage`, `status` and `serve` use the selected boundary; commands
that only make sense for Host labels or releases fail clearly in Feed mode until
adapted. Doctor reports configured Feed capabilities and missing routes. An
illustrative shape (not yet implemented) is:

```json
{
  "work": {
    "mode": "feed",
    "feeds": {
      "tasks": {
        "plugin": "dstask",
        "options": { "branch": "whitmo/pm-task" }
      },
      "code": {
        "plugin": "github",
        "options": { "repository": "whitmo/patchmill" }
      }
    },
    "intake": { "plugin": "bundle", "members": ["tasks", "code"] },
    "routes": { "proposal": "code", "comment": "source" },
    "publish": { "proposal": "hold" }
  }
}
```

No existing Host config is reinterpreted as Feed config. Host and Feed state
namespaces remain disjoint. Current operator guidance under `docs/devops/`
documents the switch, capabilities and deferred operations.

## First two adapters

1. **File Feed:** a configurable folder of Markdown specifications, using
   Patchmill's `docs/specs/` style as the example. Stable filenames identify
   documents; tracked sidecars hold statuses, related item references and
   append-only comment events without rewriting specification prose. Provide a
   small example folder, not automatic writes to the repository's live specs.
   Confine writes to the configured root. A single writer is supported
   initially; cross-machine file conflict resolution is deferred.
2. **Dstask Feed:** use dstask's persisted task UUID, not its numeric display
   index. Each task maps to a Request. Existing free-form `notes` text remains
   Request content; convention-delimited entries with their own stable UUIDs are
   logical Comment records, although physically stored in the task notes field.
   Require one writer per branch and detect stale revisions before writing; do
   not claim cross-machine atomicity. Map workflow status to native dstask state
   where possible, and use explicit metadata where not. Configure the dstask Git
   repository, branch and stable source identity per project. Source identity
   must not depend on a machine-specific path. For this project the intended
   branch is `whitmo/pm-task`; `~/.dstask` currently has branch `main` and no
   remote. Do not rename, push or run live dstask work until the
   `<migration-workspace>` remote is specified and checked. Tests use a
   temporary dstask Git repository. PR output routes to a GitHub Feed.

## Delivery and acceptance

1. Host mode remains the default. Its existing run, triage, resume and PR
   behavior pass without Feed configuration; switching modes cannot consume the
   other mode's state.
2. Feed mode can list, triage, defer, resume and process native string IDs
   through both console and web run paths. An external PR comment can start
   triage; a Patchmill-created PR does not recursively start work.
3. A file-backed example completes intake, triage, code work and writeback with
   a default route and a persisted per-run override. A held PR is not posted
   until release.
4. A dstask task and note enter triage with stable identities. Reply and status
   writes survive reread; a run can create a linked GitHub PR through the
   configured route. Adapter tests require no live remote.
5. Native tests cover behavior and error boundaries. A clean CI checkout passes
   the existing suite, package smoke and Nix build before integration.

Out of scope: changing upstream Patchmill, replacing Host mode in this release,
automatically configuring or pushing the user's dstask repository, and making
the file example multi-writer safe. Live dstask use needs the remote URL and a
deployment check before any task is processed.
