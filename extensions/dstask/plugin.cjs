const { createHash } = require("node:crypto");
const { isAbsolute, resolve } = require("node:path");

/** A Patchmill host plugin: dstask tickets, existing host for pull requests. */
module.exports = ({ host, runner, repoRoot, options }) => {
  const { repo, branch, context } = options;
  if (!repo || !branch || !/^[a-z0-9][a-z0-9-]*$/.test(context || ""))
    throw new Error(
      "dstask plugin requires repo, branch and a lowercase context tag",
    );
  const store = isAbsolute(repo) ? repo : resolve(repoRoot, repo);
  const env = {
    ...process.env,
    DSTASK_GIT_REPO: store,
    DSTASK_CONTEXT: "+" + context,
  };

  async function run(command, args) {
    const result = await runner(command, args, { env });
    if (result.code !== 0)
      throw new Error(
        `${command} ${args.join(" ")} failed: ${result.stderr.trim() || result.stdout.trim()}`,
      );
    return result.stdout.trim();
  }

  async function checkBranch() {
    const actual = await run("git", ["-C", store, "branch", "--show-current"]);
    if (actual !== branch)
      throw new Error(
        `Expected dstask branch ${branch}, found ${actual || "(detached)"} in ${store}`,
      );
  }

  function numberOf(uuid) {
    if (!/^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/.test(uuid))
      throw new Error(`Invalid dstask UUID: ${uuid}`);
    return (
      createHash("sha256")
        .update(context + "\0" + uuid)
        .digest()
        .readUIntBE(0, 6) + 1
    );
  }

  async function tasks() {
    await checkBranch();
    const groups = await Promise.all(
      ["show-open", "show-resolved"].map(async (name) => {
        const parsed = JSON.parse(await run("dstask", [name]));
        if (!Array.isArray(parsed))
          throw new Error(`Invalid dstask output for ${name}`);
        return parsed;
      }),
    );
    const byNumber = new Map();
    const byUuid = new Map();
    for (const task of groups.flat()) {
      if (!Array.isArray(task.tags) || !task.tags.includes(context)) continue;
      const number = numberOf(task.uuid);
      if (byNumber.has(number) || byUuid.has(task.uuid))
        throw new Error(`Duplicate dstask ticket ID for ${task.uuid}`);
      byNumber.set(number, task);
      byUuid.set(task.uuid, task);
    }
    return { byNumber, byUuid };
  }

  function issue(task) {
    const number = numberOf(task.uuid);
    const created = new Date(task.created);
    if (!Number.isFinite(created.getTime()))
      throw new Error(`Invalid created time for dstask task ${task.uuid}`);
    return {
      number,
      title: `${context}-${number}: ${task.summary}`,
      body: task.notes || "",
      labels: task.tags,
      state: task.status === "resolved" ? "closed" : "open",
      url: `dstask://${context}/${task.uuid}`,
      author: "dstask",
      createdAt: created.toISOString(),
      comments: [],
    };
  }

  async function find(number) {
    const found = (await tasks()).byNumber.get(number);
    if (!found) throw new Error(`Unknown dstask ticket ${context}-${number}`);
    return found;
  }

  const unsupported = async () => {
    throw new Error(
      "dstask ticket mutation is not supported until safe UUID-based writes are available",
    );
  };
  const ticketMethods = {
    checkCli: async () => {
      await checkBranch();
      return host.checkCli();
    },
    listOpenIssues: async () =>
      [...(await tasks()).byNumber.values()]
        .filter((task) => task.status !== "resolved")
        .map(issue),
    listIssuesSince: async () =>
      [...(await tasks()).byNumber.values()].map(issue),
    listCommentsSince: async () => [],
    viewIssue: async (number) => issue(await find(number)),
    parentIssue: async () => undefined,
    listIssueDependencies: async (number) => {
      const { byNumber, byUuid } = await tasks();
      const task = byNumber.get(number);
      if (!task) throw new Error(`Unknown dstask ticket ${context}-${number}`);
      const dependencies = task.dependencies ?? [];
      if (!Array.isArray(dependencies))
        throw new Error(`Invalid dependencies for dstask ticket ${number}`);
      if (!dependencies.length) return [];
      const { owner, repo } = await host.repository();
      return dependencies.map((uuid) => {
        const blocker = byUuid.get(uuid);
        if (!blocker)
          throw new Error(
            `Unknown dstask blocker ${uuid} for ticket ${number}`,
          );
        return {
          repository: `${owner}/${repo}`,
          number: numberOf(uuid),
          state: blocker.status === "resolved" ? "closed" : "open",
        };
      });
    },
    addIssueDependency: unsupported,
    setLabels: unsupported,
    commentIssue: unsupported,
    listLabels: async (...args) =>
      args.length ? host.listLabels(...args) : [],
  };
  return new Proxy(host, {
    get(target, key) {
      if (Object.hasOwn(ticketMethods, key)) return ticketMethods[key];
      const value = Reflect.get(target, key, target);
      return typeof value === "function" ? value.bind(target) : value;
    },
  });
};
