# Dstask Feed plugin implementation plan

> For agentic workers: implement one checked task at a time; use
> `executing-plans` if native, or `subagent-driven-development` if workers are
> available.

**Goal:** Dstask tasks and convention-delimited note entries become first-class
Patchmill Request and Comment FeedItems; replies and status can be written back,
and PRs route to a separate hosted Feed.

**Architecture:** A separately loadable plugin package implements the same
`Feed` contract as single-source and bundle Feeds. Native dstask UUIDs are
stable; its numeric task IDs are display-only. Legacy unstructured `notes`
remain Request content. Marked entries inside `notes` are logical Comment
records with their own IDs.

**Stack:** TypeScript, dstask CLI, Git-backed dstask task store, Node test
runner.

**Spec:** `docs/superpowers/specs/2026-12-02-feed-mode-design.md`.
**Prerequisite:** `2026-12-02-feed-mode-core.md` is implemented; file Feed is a
sample client of the same contract.

## File ownership

- `packages/patchmill-feed-dstask/{package.json,tsconfig.json,src/index.ts}`:
  independent plugin and `createFeed` export.
- `packages/patchmill-feed-dstask/src/{dstask,notes}.ts`: CLI transport, native
  UUID lookup, note-entry codec and status writes.
- `packages/patchmill-feed-dstask/test/{dstask,notes}.test.ts`: temporary Git
  repository and mocked CLI tests, never the operator's live task store.
- `docs/devops/patchmill.md`: branch/remote setup, plugin config and unsupported
  PR creation in dstask.

## Global constraints

- Per-project options select dstask Git repo and branch. For this project the
  intended branch is `whitmo/pm-task`, but `~/.dstask` remains on `main` with no
  remote until `<migration-workspace>` is known. No live reads that process
  tasks, renames, pushes or issue runs before remote and deployment checks.
- Task UUID -> Request ID. Each marked note entry carries its own UUID ->
  Comment ID. Unknown free-form notes stay in the parent Request body. Dstask
  has no native Proposal; route to a configured GitHub Feed.
- One operator writes to the branch at a time. A write rereads and checks task
  revision before modifying its notes field; a detected stale read rejects
  instead of overwriting human edits. This is not a cross-machine transaction.
  Return the created/updated FeedItem.

## Tasks

### Task 1: Plugin packaging and task intake

**Files:** Create
`packages/patchmill-feed-dstask/{package.json,tsconfig.json,src/index.ts,src/dstask.ts,test/dstask.test.ts}`;
modify `src/feed/factory.test.ts` if plugin loading needs a regression test.

**Interfaces:**
`createFeed(options:{repoPath:string;branch:string;sourceId:string;runner?:CommandRunner}):Promise<Feed>`
exposed as a loadable plugin. `list(cursor?)`, `get(ref)` map task UUID to
Request with native status and raw unstructured notes; source identity is the
configured `sourceId`, not a machine-specific repository path. Refuse wrong
branch on write.

- [ ] Red: fixture task UUID stays stable if numeric ID changes; two tasks list
      as Requests; missing UUID and wrong-branch write reject; plugin loads
      through public `patchmill/feed` contract.
- [ ] Green: implement scoped CLI transport; no live operator task changes.
      Verify dstask commands against its installed source/help rather than
      guessing subcommands.
- [ ] Verify: `node --test packages/patchmill-feed-dstask/test/dstask.test.ts`
      and plugin type build.
- [ ] Commit: `feat(dstask): load tasks as Request FeedItems`.

### Task 2: Structured note-entry Comments

**Files:** Create `packages/patchmill-feed-dstask/src/notes.ts`,
`packages/patchmill-feed-dstask/test/notes.test.ts`; modify `src/dstask.ts`,
`test/dstask.test.ts`.

**Interfaces:**
`parseNotes(notes:string):{plain:string;comments:CommentEntry[]}` and
`appendNote(notes:string,entry:CommentEntry):string`; each entry has a UUID,
parent task UUID, author, time and body.
`Feed.create({kind:'comment',parent,body})` appends one marked entry with a
fresh UUID and returns its Comment. `Feed.get(ref)` finds that logical entry;
Proposal creation rejects.

- [ ] Red: unstructured text is preserved byte-for-byte, marked entries
      round-trip through reread, duplicate UUID is rejected, malformed markers
      stay plain text rather than becoming fake Comments, concurrent notes edit
      rejects without loss.
- [ ] Green: implement documented delimiters and optimistic revision check
      through the dstask CLI; reread after write to return the created item.
- [ ] Verify:
      `node --test packages/patchmill-feed-dstask/test/notes.test.ts packages/patchmill-feed-dstask/test/dstask.test.ts`.
- [ ] Commit: `feat(dstask): map marked note entries to Comments`.

### Task 3: Status, routing and operator guidance

**Files:** Modify `packages/patchmill-feed-dstask/src/dstask.ts`,
`test/dstask.test.ts`, `docs/devops/patchmill.md`; add
`packages/patchmill-feed-dstask/test/integration.test.ts`.

**Interfaces:** `Feed.update(taskRef,{status,expectedRevision}) -> Request`; map
Patchmill status to supported dstask state, preserving any extra status in
explicit metadata if required. Running with a bundle routes Proposal writes to
GitHub; returned Proposal links to task reference. `create({kind:'request'})`
creates a dstask task and returns its UUID-backed Request.

- [ ] Red: new task, status update and reply survive reread from temporary Git
      repo; stale update rejects; missing GitHub route rejects before PR post; a
      linked hosted Proposal records origin and does not loop, but an external
      review Comment is triaged.
- [ ] Green: implement status/task creation and document config, intended
      branch, remote prerequisite, and exact operator checks before live work.
      No tests for docs or static config literals.
- [ ] Verify: focused plugin tests, plugin type build, `npm run lint`,
      `npm test`, `npm run build`; full suite and Nix build once in clean
      combined checkout before integration.
- [ ] Commit: `docs(dstask): document plugin and branch prerequisites`.

## Review focus

- Numeric dstask ID changes while UUID remains stable (Task 1 test).
- Human edit to `notes` between read and append (Task 2 test).
- Free-form notes that resemble incomplete markers (Task 2 test).
- Plugin accidentally using the operator's live `~/.dstask` in tests (Tasks 1/3
  tests use temp repo).
- Hosted PR with no configured route being posted anyway (Task 3 test).
