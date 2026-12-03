# Feed mode (opt-in)

Existing configurations use `work.mode: "host"` by default. Host issues, status,
run-once, Web sessions, and PRs keep their current behavior. Feed mode uses
`FeedItem` references, not numeric Host issue IDs; it does not migrate Host
state or use Host issue queues. Configure it deliberately:

```json
{
  "work": {
    "mode": "feed",
    "intake": {
      "plugin": "github",
      "options": { "repository": "owner/tickets" }
    },
    "feeds": {
      "code": { "plugin": "github", "options": { "repository": "owner/code" } }
    },
    "routes": { "proposal": "code" },
    "publish": { "proposal": "hold" }
  },
  "git": { "baseBranch": "main" }
}
```

The example belongs in `patchmill.config.json` alongside the existing
configuration. `github` uses `gh`; `forgejo` needs
`options.repository: "owner/repo"` and `options.instance` with its server URL. A
plugin may be a CommonJS package resolved from the repository or a path relative
to it. The bundled
[Markdown specification example](../../extensions/file-feed/README.md) is
read-only; install Patchmill locally to use `"plugin": "patchmill/file-feed"`,
or copy its `plugin.cjs` into the project. The
[dstask Feed extension](../../extensions/dstask-feed/README.md) provides native
UUID Requests, structured notes and tagged Proposal tasks. `work.intake` is what
Patchmill reads; named `work.feeds` are proposal destinations and may also
contain review comments. A `bundle` Feed lists several named Feeds:
`{ "plugin": "bundle", "members": ["a", "b"] }`. A bundled intake requires a
named concrete proposal destination, not another bundle. The selected proposal
Feed needs `options.repository` or `options.headRepository` (`owner/repo`) to
identify the pushed Git head. The route defaults to `source` for a single
writable intake; choose `work.routes.proposal` or `--proposal-feed NAME` when
intake and code destinations differ. Publication defaults to `hold`; only
`work.publish.proposal: "auto"` or `--publish-proposal auto` opts out.

`patchmill run-once` and `patchmill run` read and queue Feed items and run a
worker under `paths.worktreeDir` (default `.worktrees`; set `.agents/worktrees`
where repository policy requires it). They record the origin and related Feed
context. Ready, open Requests are eligible by default; untriaged/closed
Requests, Comments and Proposals defer unless an operator explicitly selects a
Feed item with `--item KEY --act`. A Feed key is `feedKey({source, kind, id})`,
a JSON array string such as
`'["github:https://github.com/owner/tickets","request","17"]'`. Do not use
`--issue N` in Feed mode. Keep the full key: IDs are opaque, and same-looking
IDs from different Feeds are different items.

```sh
patchmill triage --dry-run
patchmill triage --item '["github:https://github.com/owner/tickets","request","17"]'
patchmill status --all                  # includes source items and decisions
patchmill run-once --dry-run           # no claim or publication route written
patchmill run-once --item '["github:https://github.com/owner/tickets","request","17"]'
patchmill status                        # queue, including deferred comments
patchmill release --item '["github:https://github.com/owner/tickets","request","17"]'
```

A successful run stores the proposed branch and body locally. `release` checks
the worktree, pushes its branch to Git remote `origin`, creates the proposal at
the chosen Feed, and records it for safe retries. **Before release, verify that
`origin` is the intended fork/head repository and that its default branch and
the configured proposal destination agree.** A held route does not stop a worker
with independent GitHub credentials from posting its own PR; Patchmill detects
known direct proposals and stops rather than claiming a hold it cannot enforce.
Review comments from configured Feeds enter the queue but are deferred until
selected with `run-once --item KEY --act`.

`patchmill serve` in Feed mode has authenticated, origin-checked API endpoints:
`GET /api/feed/items`, `GET /api/feed/items/{encodeURIComponent(KEY)}`,
`POST /api/feed/items/{KEY}/run` (optional `?proposal-feed=NAME&publish=hold`),
and `POST /api/feed/items/{KEY}/release`. URL-encode the whole Feed key,
including slashes. These endpoints do not convert it to an issue number. The
existing numeric Host board and interactive Host Web sessions are not a Feed UI;
Feed mode leaves the Host board empty. `serve --sample` remains view-only.

## Plugin contract

`patchmill/feed` exports `Feed`, `FeedItem`, `FeedRef`, `feedKey`,
`parseFeedKey`, `loadFeed`, and built-in adapters. A plugin exports
`module.exports = ({ repoRoot, options }) => feed` with stable `feed.source` and
`describe()`, `list(cursor?)`, `get(ref)`, `create(input)`,
`update(ref, change)` methods. A `FeedItem` is a Request, Comment, or Proposal;
it is not automatically a work attempt. `FeedRef` is `(source, kind, id)`;
`revision` identifies the currently read content. `describe().read` and `.write`
list supported kinds. Return pages with `{items, cursor?}`; use stable native
IDs, complete related content and explicit errors for missing/unsupported
writes. Do not load a plugin path from an issue body. The kernel handles triage,
origin tracking, local queue state, Git worktrees and publication retries.
Built-in GitHub and Forgejo Feeds use their providers for transport but do not
make the Feed kernel depend on Host issue numbers.

The older `getWorkItem`/`addReply` Feed contract is transitional and is not used
by Feed mode. The older dstask Host prototype remains read-only. The dstask Feed
extension commits to its configured task branch but does not push it; verify the
code repository's `origin` and the task remote separately before release.
