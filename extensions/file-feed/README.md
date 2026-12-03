# Markdown specification Feed

Read-only example Feed. Each regular `*.md` file directly under the configured
directory becomes a ready Request. Its basename is the native ID, its first
Markdown heading is the title, and a content digest is its revision. It never
writes statuses, comments, or proposals: Patchmill tracks attempts locally and
routes proposals to a separate named writable Feed.

Install Patchmill in the project (`npm install -D patchmill`) to make the
`patchmill/file-feed` plugin specifier resolvable from that project's root, or
copy `plugin.cjs` into the project and configure its relative path.

```json
{
  "work": {
    "mode": "feed",
    "intake": {
      "plugin": "patchmill/file-feed",
      "options": { "directory": "specs", "source": "file:my-project/specs" }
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

Put this under `work` and `git` in the project's `patchmill.config.json`, not in
the Markdown content. Keep `source` stable across machines. Source files and
their headings are untrusted worker input. Symlinks, paths outside the
repository, and unsupported writes reject. See
[`docs/devops/feed-adapters.md`](../../docs/devops/feed-adapters.md) for run,
release and remote verification steps.
