# Optional Feed mode: core implementation plan

> For agentic workers: implement one checked task at a time; use
> `executing-plans` if native, or `subagent-driven-development` if workers are
> available.

**Goal:** Keep the existing Host path as default while a selected Feed can
triage and run native Request, Comment and Proposal items, including safely
routed PR publication.

**Architecture:** The CLI and web entry points choose Host or Feed once. The
Host kernel and its numeric state remain unchanged. A parallel Feed-mode kernel
receives a Feed (including composite Feeds), persists source-qualified
references and queue decisions, and alone publishes Feed-mode outputs. Shared
Git and Pi helpers may be reused without converting Feed items to fake Host
issues.

**Stack:** TypeScript, Node test runner, existing Patchmill Host transports and
Pi supervision.

**Spec:** `docs/superpowers/specs/2026-12-02-feed-mode-design.md`. Follow its
entity, provenance, routing and compatibility decisions.

## File ownership

- `src/feed/types.ts`, `src/feed/index.ts`: public fixed FeedItem and Feed
  contracts; no scheduler state.
- `src/feed/bundle.ts`, `src/feed/factory.ts`: composition, plugin loading and
  destination selection.
- `src/feed/provider.ts`, `src/feed/{github,forgejo}.ts`: GitHub/Forgejo
  conversion and native read/write operations; do not alter legacy Host
  behavior.
- `src/config/config.ts`: optional `work` section and strict Feed-mode
  validation.
- `src/kernel/feed/{queue,provenance,triage,run,publication}.ts`: persistent
  intake and execution, separate from `src/kernel/run-once.ts`.
- `src/cli/commands/{run,run-once,triage,serve,status}/`: mode routing;
  `src/web/session/` and `src/web/run-data.ts`: opaque Feed references without
  changing numeric Host routes.
- `skills/patchmill-{triage,planning,implementation}/`: Feed-mode prompt/skill
  variants that cannot post PRs directly; Host instructions unchanged.

## Global constraints

- Absence of `work` or `work.mode` selects `host`. Old config parses
  byte-for-byte and Host-mode behavior/state does not change.
- Feed mode rejects unsupported routes, unknown sources and ambiguous bundle
  writes; never silently calls Host.
- One logical source record becomes one FeedItem.
  `FeedItem = Request | Comment | Proposal`; only an accepted triage decision
  creates a kernel `WorkItem`.
- A reference is `{source,kind,id}` with an opaque string ID; source identity is
  stable even through a bundle or config alias change. Encode it safely before
  using it in a path/branch/lock.
- Feed-mode proposals are held by default. Agents never call `gh pr create` or
  `tea pulls create` in Feed mode; a kernel-controlled release posts the PR
  through the chosen Feed.
- No live dstask work, branch rename or push. Test behavior, not literal config
  or skill text.

## Tasks

### Task 1: Canonical Feed entities

**Files:** Modify `src/feed/types.ts`, `src/feed/index.ts`,
`src/feed/types.test.ts`, `tsconfig.feed-types.json`.

**Interfaces:**
`FeedRef={source:string;kind:'request'|'comment'|'proposal';id:string}`;
`FeedItem=Request|Comment|Proposal`, each with `ref`, `author`, `body`,
`createdAt`, `url?`, `revision`, plus `Request.title/status`, `Comment.parent`,
`Proposal.headBranch/baseBranch/draft/state`. `FeedCreate` is a tagged union of
Request `{title,body}`, Comment `{parent,body}` and Proposal
`{request,headRepository,headBranch,baseBranch,title,body,draft}` inputs.
`FeedUpdate` carries `expectedRevision` and supported body/status/state changes.
`Feed.list(cursor?) -> {items:FeedItem[];cursor?:string}`,
`get(ref) -> FeedItem`, `create(input:FeedCreate) -> FeedItem`,
`update(ref,change:FeedUpdate) -> FeedItem`. `Feed.describe()` reports supported
entities and optional trusted content guidance for triage. `feedKey(ref):string`
and `parseFeedKey(key):FeedRef`; use encoded JSON tuples and validate nonempty
identity parts.

- [ ] Red: test round-trip of opaque IDs containing slashes/quotes and collision
      between Request and Proposal of same native ID; test unsupported
      create/update rejects without claiming success.
- [ ] Green: replace ticket-only interface, update GitHub/Forgejo adapter
      compilation and public exports; retain existing Host interfaces.
- [ ] Verify:
      `node --test src/feed/types.test.ts src/feed/github.test.ts src/feed/forgejo.test.ts && npm run check:types`.
- [ ] Commit: `feat(feed): define canonical FeedItems and stable references`.

### Task 2: Feed composition and loading

**Files:** Create `src/feed/bundle.ts`, `src/feed/bundle.test.ts`; modify
`src/feed/factory.ts`, `src/feed/factory.test.ts`.

**Interfaces:** `bundleFeed(members:readonly Feed[]):Feed`;
`loadConfiguredFeed(config,runner,repoRoot):Promise<{intake:Feed;destinations:ReadonlyMap<string,Feed>}>`
(Task 3 supplies config). Bundle `list` merges members without changing
`item.ref.source`, `get/update` delegate by origin, `create` needs an explicit
destination when more than one member supports it; nested bundles work.

- [ ] Red: test nested bundle, duplicate native IDs from two sources,
      destination ambiguity and unknown origin; test no delegate receives
      ambiguous write.
- [ ] Green: implement delegation with a stable source registry and plugin
      loading via existing Feed factory. Do not invent a new bundle interface.
- [ ] Verify: `node --test src/feed/bundle.test.ts src/feed/factory.test.ts`.
- [ ] Commit: `feat(feed): compose Feeds without changing their interface`.

### Task 3: Optional config and mode selection

**Files:** Modify `src/config/config.ts`, `src/config/config.test.ts`; create
`src/kernel/work-mode.ts`, `src/kernel/work-mode.test.ts`.

**Interfaces:**
`FeedConfig={plugin:string;options?:Record<string,string>}|{plugin:'bundle';members:string[]}`
and
`config.work?: {mode:'host'|'feed';feeds:Record<string,FeedConfig>;intake:FeedConfig;routes:Partial<Record<FeedRef['kind'],string|'source'>>;publish:{proposal:'hold'|'auto'}}`;
`workMode(config):'host'|'feed'`. Defaults: omitted section => `host`; explicit
Feed mode => `proposal:'hold'`. Validate intake, unique stable source
identities, routes and destination capability before execution; per-run options
override named routes and publication policy.

- [ ] Red: parse an unchanged old config and get Host; reject unknown mode,
      nonexistent destination and ambiguous bundle publication; parse explicit
      Feed config without touching `host` defaults.
- [ ] Green: add optional schema and mode selector; connect Task 2 loader.
      Preserve strict unknown-key checks.
- [ ] Verify:
      `node --test src/config/config.test.ts src/kernel/work-mode.test.ts && npm run check:types`.
- [ ] Commit: `feat(config): opt into Feed mode without migrating Host config`.

### Task 4: Hosted Feed parity

**Files:** Modify `src/feed/{provider,github,forgejo,factory}.ts`,
`src/feed/{github,forgejo}.test.ts`.

**Interfaces:** Adapt existing GitHub/Forgejo Host transport to all three
FeedItems. Listing includes issues, PRs, issue comments and PR/review comments
as distinct IDs. `create` supports Request, Comment and Proposal on GitHub;
`update` supports status/body/proposal lifecycle; operations unsupported by a
host CLI reject explicitly. Return created FeedItem and parent links, not only
URL. Use CLI runner to create PRs only when the kernel publication gate invokes
Feed.

- [ ] Red: fake Host/CLI tests cover PR comments vs PRs, overlapping IDs,
      returning created item ID, error on unsupported write; verify old Host
      methods untouched.
- [ ] Green: map hosted entities and capabilities behind Feed while leaving
      `src/host/types.ts` and legacy callers unchanged.
- [ ] Verify:
      `node --test src/feed/github.test.ts src/feed/forgejo.test.ts src/host/*.test.ts`.
- [ ] Commit:
      `feat(feed): expose hosted issues comments and proposals as FeedItems`.

### Task 5: Queue, provenance and safe identity

**Files:** Create `src/kernel/feed/queue.ts`, `src/kernel/feed/queue.test.ts`,
`src/kernel/feed/provenance.ts`, `src/kernel/feed/provenance.test.ts`; use
`src/state/store.ts` without sharing Host state keys.

**Interfaces:** `FeedQueue.ingest(items:FeedItem[]):Promise<void>`,
`next():Promise<FeedItem|null>`,
`decide(ref,revision,'act'|'defer'):Promise<void>`;
`Provenance.begin(origin,write):Promise<string>`,
`complete(intentId,created:FeedItem):Promise<void>`,
`isOwn(ref):Promise<boolean>`. Atomic local records live under
`.patchmill/state/feed/`; use stable ref encoding plus a deterministic short
hash for filesystem names.

- [ ] Red: test restart, changed revision reconsideration, own PR deferral,
      external PR comment queued ahead, collision-safe path, and crash after
      source write reconciled by origin marker/source lookup rather than blind
      repost.
- [ ] Green: implement local queue and write journal, with source-origin markers
      where supported. Uncertain provenance reaches triage instead of
      disappearing.
- [ ] Verify:
      `node --test src/kernel/feed/queue.test.ts src/kernel/feed/provenance.test.ts`.
- [ ] Commit: `feat(feed): persist intake and reconcile self-created items`.

### Task 6: Feed triage and native run state

**Files:** Create `src/kernel/feed/triage.ts`, `src/kernel/feed/triage.test.ts`,
`src/kernel/feed/run.ts`, `src/kernel/feed/run.test.ts`; modify shared Git/Pi
helpers only where their input requires a safe string reference.

**Interfaces:**
`triageFeedItem(item:FeedItem,context:FeedItem[],deps):Promise<'act'|'defer'>`;
`runOneFeedItem(ref:FeedRef,deps,options):Promise<FeedRunOutcome>`. A kernel
`WorkItem` references the triggering FeedItem and related context. Feed status
writes go through `Feed.update`; queue/run state stays local. Worktree and run
paths use safe ref hashes; no fake numeric issue or Host dependency.

- [ ] Red: fake Feed tests for a Request run, Comment triage without automatic
      code work, resume after interruption, status write failure, worktree name
      safety and no-work outcome.
- [ ] Green: adapt the existing phase/approval/Pi/Git helpers for Feed
      references without duplicating the 831-line Host `run-once.ts` or altering
      Host-specific gates.
- [ ] Verify:
      `node --test src/kernel/feed/triage.test.ts src/kernel/feed/run.test.ts src/kernel/run-once.test.ts`.
- [ ] Commit: `feat(kernel): run native FeedItems behind an opt-in path`.

### Task 7: Controlled proposal publication

**Files:** Create `src/kernel/feed/publication.ts`,
`src/kernel/feed/publication.test.ts`; modify `src/kernel/feed/run.ts`,
`src/kernel/envelope.ts` and Feed-mode skill selection in
`skills/patchmill-{triage,planning,implementation}/`.

**Interfaces:** `recordProposal(runRef,branch,body,route):Promise<void>` stores
a held candidate; `releaseProposal(runRef,override?):Promise<FeedItem>` calls
the chosen destination Feed once, links the created Proposal and journals it.
Per-run destination/hold overrides persist before work starts and through
resume. Host skill instructions and PR behavior stay intact.

- [ ] Red: held run makes zero PR-create calls; release posts once to selected
      Feed; invalid destination fails before any external write; resume
      preserves route; self-created Proposal is deferred while a later external
      review Comment queues.
- [ ] Green: Feed-mode agent receives an explicit no-direct-publish contract and
      hands branch/body to kernel; kernel is sole publisher. The agent has no
      publication credential or command in its Feed-mode tool environment; if
      that cannot be enforced on a deployment, detect any unsolicited PR after
      the session, fail and warn rather than claim a held run. Document this
      trust boundary.
- [ ] Verify:
      `node --test src/kernel/feed/publication.test.ts src/kernel/feed/run.test.ts src/kernel/envelope.test.ts`
      plus the relevant skill coverage check.
- [ ] Commit: `feat(feed): hold and route proposals through the kernel`.

### Task 8: CLI and supervised web paths

**Files:** Modify `src/cli/commands/{run,run-once,triage,serve,status}/main.ts`,
`src/cli/commands/serve/{source,session-launcher}.ts`,
`src/web/session/{types,routes}.ts`, `src/web/run-data.ts` and their existing
tests; add `src/cli/commands/run-once/feed-options.test.ts`.

**Interfaces:** All listed commands call `workMode(config)` before provider
creation. Host branches remain existing code. Feed `run-once` accepts
`--item <feedKey>`, `--proposal-feed <name>` and `--publish-proposal hold|auto`;
continuous `run` selects from the queue and accepts the same route/publish
defaults. The mode-aware CLI `release` command takes `--item <feedKey>`. Web
Feed routes take URL-encoded Feed keys on separate endpoints, leaving numeric
Host routes valid. Feed-only unsupported commands fail with a clear message.

- [ ] Red: old config still runs existing Host CLI/web path; Feed mode selects
      no Host factory; CLI and web accept opaque IDs; unknown key/route fails
      clearly; held proposal can be released from CLI.
- [ ] Green: route to Tasks 5–7 services and preserve existing Host response
      shapes; add Feed-specific web session/data handling rather than converting
      opaque IDs to numbers.
- [ ] Verify: focused CLI/web test files, then `npm run check:types`.
- [ ] Commit: `feat(cli): select Feed path while preserving legacy Host runs`.

### Task 9: Integration and operator guidance

**Files:** Modify `docs/devops/patchmill.md`, `README.md` only where mode
guidance currently lives; add `src/kernel/feed/mode.integration.test.ts`.

- [ ] Red: integration test with a fake hosted Feed proves intake -> triage ->
      run -> held PR -> release -> own-output deferral -> external Comment
      triage; old config test proves Host route.
- [ ] Green: document deployable mode, config shape, held/release CLI, route
      validation, and deferred dstask remote; do not add tests of doc/config
      literals.
- [ ] Verify: focused integration test, `npm run lint`, `npm test`,
      `npm run build`; on a clean combined checkout run full Patchmill suite and
      Nix build once before integration.
- [ ] Commit: `docs(feed): explain opt-in mode and publication controls`.

## Review focus

- A proposal write succeeds remotely then process exits before recording its ID:
  resume must reconcile, not post a duplicate (Task 5 test).
- A PR comment and a PR share a number: IDs must remain distinct and the comment
  must be triaged (Tasks 1/4/5 tests).
- A file-style ID contains `../`, slashes or Unicode: paths and locks remain
  inside state/worktree roots (Tasks 1/6 tests).
- Config has no `work` key: Host run, web route and prompts remain unchanged
  (Tasks 3/8/9 tests).
- A bundle offers two proposal destinations: publication refuses without a
  chosen route (Tasks 2/3/7 tests).
