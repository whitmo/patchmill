# Dstask host extension

This extension supplies **read-only dstask tickets** to Patchmill's host plugin
seam. GitHub still handles repository and PR operations. Ticket writes fail
closed; do not use it for triage or `run-once` yet.

For a local source checkout at `truth-migration/patchmill`, the eventual project
configuration is:

```json
{
  "host": {
    "provider": "github-gh",
    "plugin": "patchmill/extensions/dstask/plugin.cjs",
    "pluginOptions": {
      "repo": ".patchmill/dstask-repo",
      "branch": "whitmo/pm-task",
      "context": "pm-truth-migration"
    }
  },
  "workflow": { "stateTracking": "local" }
}
```

Each project must configure its own dedicated dstask Git checkout, branch, and
context tag. The plugin sets `DSTASK_GIT_REPO` and `DSTASK_CONTEXT` for its
commands. It verifies the checked-out branch but never switches it, pushes, or
touches `~/.dstask`. The task remote for truth-migration and the hosted PR
target are not yet chosen; do not activate this configuration or start issue
work.

## Why IDs come from UUIDs

[Dstask task.go](https://github.com/naggie/dstask/blob/cdfd902d8439ba750d4425dc403e1f74b7e7c024/task.go#L23-L35)
defines the UUID as the task filename and its numeric ID as ephemeral.
[Its local state](https://github.com/naggie/dstask/blob/cdfd902d8439ba750d4425dc403e1f74b7e7c024/localstate.go#L22-L27)
caches UUID-to-ID only on the current machine in
`<DSTASK_GIT_REPO>/.git/dstask/ids.bin`. A
[resolved task gets ID 0](https://github.com/naggie/dstask/blob/cdfd902d8439ba750d4425dc403e1f74b7e7c024/task.go#L222-L230);
[the next task can reuse its old number](https://github.com/naggie/dstask/blob/cdfd902d8439ba750d4425dc403e1f74b7e7c024/taskset.go#L201-L220).

The extension hashes the UUID with the project context to a positive, safe
integer and shows `{context}-{integer}`. It checks for collisions. Never address
a task by Patchmill's integer as though it were a dstask CLI ID; concurrent
writes need a safe UUID-based strategy before mutations can be enabled.

Run `npm test` in this extension's directory with dstask on `PATH`.
