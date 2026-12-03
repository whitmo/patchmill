# Dstask Feed extension

This is a Patchmill Feed plugin for a **dedicated dstask Git checkout**. It
reads Requests by the UUID in `pending/`, `active/` or `resolved/` task YAML
filenames. Unlike the older dstask Host prototype, it never hashes UUIDs into
numeric issue IDs or sends writes to dstask's ephemeral numeric IDs. Each write
targets a checked UUID, appends a versioned JSON block to its task notes, and
commits that task file on the configured branch. Human-written notes are
preserved. Replies have their own UUIDs inside the note blocks.

A proposal is a new dstask task tagged `pm-proposal` and with the configured
context tag. Its structured note links the source Request (possibly from another
Feed) and records body, head repository/branch, base branch, draft flag and
review state. Closing/merging the proposal moves its task to `resolved/`. An
ordinary Request's Patchmill status lives in notes; it does not change the
task's native pending/active/resolved state. A normal dstask task without a
Patchmill status note is `untriaged`. Replies are note entries, not standalone
dstask tasks.

Install this extension in the **project running Patchmill** so the module and
its YAML dependency resolve from that project's root:

```sh
npm install -D /path/to/patchmill/extensions/dstask-feed
```

Keep the task checkout separate from the code checkout. Set its branch and
remote explicitly, then verify them. For the truth-migration prototype the
branch is `whitmo/pm-task`; the task remote URL still requires an operator
decision. Do not point this at `~/.dstask` or a live task store by accident.
Example `patchmill.config.json` sections:

```json
{
  "work": {
    "mode": "feed",
    "intake": {
      "plugin": "patchmill-dstask-feed",
      "options": {
        "repo": ".patchmill/dstask-repo",
        "branch": "whitmo/pm-task",
        "context": "pm-truth-migration",
        "source": "dstask:truth-migration"
      }
    },
    "feeds": {
      "task-proposals": {
        "plugin": "patchmill-dstask-feed",
        "options": {
          "repo": ".patchmill/dstask-repo",
          "branch": "whitmo/pm-task",
          "context": "pm-truth-migration",
          "source": "dstask:truth-migration",
          "headRepository": "owner/code"
        }
      }
    },
    "routes": { "proposal": "task-proposals" },
    "publish": { "proposal": "hold" }
  },
  "git": { "baseBranch": "main" }
}
```

Change `owner/code`, directory, context and source for each project; keep
`source` stable across workstations. Set `paths.worktreeDir` if the code
repository requires a different worktree location. `release` pushes the code
branch to the **code repository's** `origin` before committing a dstask proposal
locally; it does **not** push the dstask Git branch. Verify both remotes before
releasing, then push/sync the task branch yourself. You may instead route the
same dstask intake to a GitHub/Forgejo proposal Feed.

The plugin rejects a wrong branch, foreign context/reference, stale revision,
malformed markers, and dirty task file. Writes use an extension-local lock under
the dstask checkout's `.git/`; other dstask processes do not honor it. Use a
dedicated checkout with one writer; do not use the dstask CLI to mutate it
concurrently with Patchmill. If a write fails after touching a task file,
inspect `git status` and repair the checkout before retrying. If a process
crashes, remove a stale `.git/patchmill-feed.lock` only after verifying there is
no active writer. The adapter never performs a remote push or auto-merge.

Run `npm test` in this extension directory with `dstask` on `PATH`. Tests create
and delete disposable dstask Git repositories; no user task data or remote is
touched. See [Feed mode](../../docs/devops/feed-adapters.md) for
triage/run/release commands.
