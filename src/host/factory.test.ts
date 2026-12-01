import assert from "node:assert/strict";
import { mkdtemp, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { parseConfig } from "../config/config.ts";
import { recordingRunner } from "../../test-support/recording-runner.ts";
import { createHost } from "./factory.ts";
import { GitHubHost } from "./github-gh.ts";

test("loads a configured host plugin and passes options and base host", async () => {
  const root = await mkdtemp(join(tmpdir(), "patchmill-host-plugin-"));
  const path = join(root, "host.cjs");
  await writeFile(
    path,
    `module.exports = ({host, options, repoRoot}) => {
    if (options.context !== "pm-project" || repoRoot !== ${JSON.stringify(root)})
      throw Error("bad plugin inputs");
    host.pluginMarker = true;
    return host;
  };`,
  );
  const host = createHost(
    parseConfig({
      host: { plugin: "host.cjs", pluginOptions: { context: "pm-project" } },
    }),
    recordingRunner([]),
    root,
  );
  assert.ok(host instanceof GitHubHost);
  assert.equal(
    (host as GitHubHost & { pluginMarker: boolean }).pluginMarker,
    true,
  );
});

test("missing host plugin fails without falling back", () => {
  assert.throws(
    () =>
      createHost(
        parseConfig({ host: { plugin: "missing.cjs" } }),
        recordingRunner([]),
        "/repo",
      ),
    /missing.cjs/,
  );
});
