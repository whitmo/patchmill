# Feed adapters

`patchmill/feed` is a programmatic, installed ESM entry point with TypeScript
declarations. The normal `npm run build` and `npm pack` generate both. It
exports `Feed`, `WorkItem`, `Proposal`, `Reply`, `feedKey`, `loadFeed`,
`createGitHubFeed`, and `createForgejoFeed`.

A Feed is a source-scoped container of WorkItems. WorkItems have native string
IDs, title, body, URL, author, creation time, open/closed state, workflow
status, replies and associated Proposals. A Proposal has its own native string
ID, a `workItemId`, URL, state, draft flag, body, head repository and branch,
and base branch. Identity is `(source, kind, id)`; use `feedKey` for
collision-free keys. Never parse external IDs as numbers. Detail reads include
all pages of replies with stable native reply IDs, authors, bodies, timestamps
and URLs. Listings may omit replies. `addReply` returns the created URL; reread
the WorkItem for its reply ID. Missing IDs and unsupported writes reject
explicitly.

An operator can load a CommonJS package or repository-relative path:

```js
import { loadFeed } from "patchmill/feed";
const feed = loadFeed({
  repoRoot: "/path/to/repository",
  plugin: "external-feed", // or "./feed.cjs"
  options: { source: "team:board" },
});
const item = await feed.getWorkItem("task-uuid");
```

The package exports a factory,
`module.exports = ({ repoRoot, options }) => feed`. It returns a complete Feed
directly, without a GitHub/Forgejo Host. Package specifiers resolve from
`repoRoot`; relative paths resolve against it. Only operator-controlled
configuration should choose a module: never load paths supplied by issue text.
Invalid modules fail closed. Source must be a stable, nonempty namespace. A
plugin owns its authentication, pagination, conversation completeness, status
and reply writes, proposal lookup and body updates. Read-only plugins reject
writes rather than returning success. A required status question needs both
question text and a nonempty summary; post the exact question before recording
status. A failed required post leaves status unchanged. Optional post failures
after status recording are warnings.

For built-ins, use `createGitHubFeed` or `createForgejoFeed` with `config`,
`repoRoot`, the issue `repository` (`owner/name`), a provider `instance` (origin
plus any mount path such as `https://forge.test/git`), and a command `runner`.
The adapter checks the provider's repository URL against this configuration
before reads and writes. The instance URL is part of the source namespace, so
identical issue numbers on two servers cannot collide. They bind workflow and
Host to the same repository and provider. In local tracking mode, built-ins keep
status under `.patchmill/state/feeds/<sha256-of-Feed.source>/`, separate from
legacy local state; they do not read or migrate legacy status. The built-in
GitHub transport uses `gh`, and Forgejo uses `tea` and its configured login.
Provider issues and PRs have numeric native IDs, mapped to strings inside the
adapter. Proposal ownership requires the configured proposal repository,
provable head repository, and an issue branch for an existing item; deleted
heads and foreign PRs do not attach. Reads page replies and all PR states;
failed API calls reject. Forgejo label swaps are not atomic: if removal fails
after addition, the operation rejects and reports the partial change.

This seam is not yet selected by `patchmill run`. The legacy numeric Host, local
state, resume, branch naming and PR review remain unchanged. A later kernel
migration must adapt run keys, routes and prompts before nonnumeric items can
run end-to-end. The dstask Host prototype remains read-only; it is not a
writable Feed and has no Git Proposal convention in this release.
