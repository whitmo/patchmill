# Dstask Feed plugin plan

Scope: a repo-local installable extension package that maps a dedicated dstask
Git branch to Patchmill's canonical Feed. No live task/remote changes. A
Proposal is a dstask task tagged `pm-proposal`, linked by a structured note to
its origin Request and Git branch. Status and replies are structured note
entries; dstask's own task state remains available independently. Existing Host
mode and the old read-only dstask Host prototype stay untouched.

## Files

- `extensions/dstask-feed/plugin.cjs`: Feed factory, native UUID identity,
  branch/context checks and provider operations. Split out task IO/notes when it
  grows beyond a focused module.
- `extensions/dstask-feed/task-store.cjs`: direct UUID-targeted task YAML reads,
  compare-and-write, Git commit, and validation; no numeric dstask writes.
- `extensions/dstask-feed/notes.cjs`: versioned note markers for status,
  proposal metadata, and replies; preserve human text.
- `extensions/dstask-feed/plugin.test.cjs`: tests against disposable dstask Git
  checkout and concurrent-write rejection.
- `extensions/dstask-feed/package.json`, `README.md`: explicit YAML dependency,
  installation, operator-owned branch, remote and status convention.
- `docs/devops/feed-adapters.md`: link and example route selection.

## Acceptance

1. Confirm `options.repo`, `branch`, `context`, and `source` before reads or
   writes. List and get Requests by dstask UUID, including comment notes and
   linked Proposal tasks; never use dstask's ephemeral numeric ID.
2. `update(request, {status, expectedRevision})` writes structured status
   without losing existing notes or changing dstask's native task status.
   `create(comment)` appends a reply and returns a stable comment ID and URL.
3. `create(proposal)` creates a tagged linked dstask task with title, branch,
   base, head repository, draft flag and body; rereads its UUID and can update
   draft/body/state with an expected revision. Merge/closed states remain
   explicit metadata and resolve the native task.
4. All writes are Git commits to the configured, checked-out branch. A stale
   revision, foreign reference, unsupported update, changed branch, or failed
   commit rejects; retry does not silently target another task.
5. Direct tests exercise a disposable dstask CLI repo, including native CLI
   visibility; no remote push, no live task modification, no deployment.

## Steps

1. Write failing note codec tests for statuses, comments, proposals and
   malformed markers. Implement minimal stable, versioned JSON note blocks.
2. Write failing store tests using a temporary dstask repository. Implement
   UUID-YAML lookup, lock/CAS/revision, atomic save and scoped Git commit.
3. Write failing Feed tests for opaque ID mapping, branch/context boundaries,
   status/reply writes and linked proposal lifecycle. Implement plugin.
4. Document installation/configuration; run extension tests, syntax checks,
   Patchmill build/lint, focused tests and then the full Patchmill suite in a
   clean integration checkout before merge or release.
