const { randomUUID } = require("node:crypto");
const { isAbsolute, resolve } = require("node:path");
const { TaskStore } = require("./task-store.cjs");
const { append, entries, humanText } = require("./notes.cjs");

const STATUS = new Set([
  "ready",
  "inProgress",
  "needsInfo",
  "done",
  "unsuitable",
]);
const PROPOSAL_TAG = "pm-proposal";
const now = () => new Date().toISOString();
const latest = (notes, kind) =>
  entries(notes)
    .filter((entry) => entry.kind === kind)
    .at(-1);

/** Dedicated dstask Git checkout; UUIDs are native identities, not CLI numeric IDs. */
module.exports = ({ repoRoot, options }) => {
  if (
    !options ||
    !options.repo?.trim() ||
    !options.branch?.trim() ||
    !/^[a-z0-9][a-z0-9-]*$/.test(options.context || "") ||
    !options.source?.trim() ||
    options.context === PROPOSAL_TAG
  )
    throw new Error(
      "Dstask Feed needs repo, branch, lowercase context, and stable source",
    );
  const repo = isAbsolute(options.repo)
    ? options.repo
    : resolve(repoRoot, options.repo);
  const store = new TaskStore(repo, options.branch, options.context);
  const source = options.source;
  const actor = options.actor || "patchmill";
  const ref = (kind, id) => ({ source, kind, id });
  const url = (id) => `dstask://${encodeURIComponent(source)}/${id}`;
  const belongs = (row) => {
    if (!row.task.tags.includes(options.context))
      throw new Error("Foreign dstask context");
    return row;
  };
  const proposal = (row) => row.task.tags.includes(PROPOSAL_TAG);
  function item(row) {
    belongs(row);
    const base = {
      author: "dstask",
      createdAt: new Date(row.task.created).toISOString(),
      revision: row.revision,
      url: url(row.uuid),
    };
    if (proposal(row)) {
      const meta = latest(row.task.notes, "proposal");
      if (!meta)
        throw new Error(`Dstask proposal ${row.uuid} has no Feed metadata`);
      return {
        ...base,
        kind: "proposal",
        ref: ref("proposal", row.uuid),
        ...meta,
        state:
          row.state === "resolved"
            ? meta.state === "merged"
              ? "merged"
              : "closed"
            : meta.state,
      };
    }
    return {
      ...base,
      kind: "request",
      ref: ref("request", row.uuid),
      title: row.task.summary,
      body: humanText(row.task.notes),
      state: row.state === "resolved" ? "closed" : "open",
      status: latest(row.task.notes, "status")?.value || "untriaged",
    };
  }
  function comments(row) {
    const parent = ref(proposal(row) ? "proposal" : "request", row.uuid);
    return entries(row.task.notes)
      .filter((entry) => entry.kind === "comment")
      .map((entry) => ({
        kind: "comment",
        ref: ref("comment", entry.id),
        parent,
        author: entry.author,
        body: entry.body,
        createdAt: entry.createdAt,
        revision: row.revision,
        url: `${url(row.uuid)}#comment-${entry.id}`,
      }));
  }
  const task = (title, body, tags) => ({
    summary: title,
    notes: body,
    tags,
    project: "",
    priority: "P2",
    delegatedto: "",
    subtasks: [],
    dependencies: [],
    created: now(),
    resolved: "0001-01-01T00:00:00Z",
    due: "0001-01-01T00:00:00Z",
  });
  async function own(id, kind) {
    const row = belongs(await store.read(id));
    if (proposal(row) !== (kind === "proposal"))
      throw new Error("Wrong dstask Feed item kind");
    return row;
  }
  return {
    source,
    describe: () => ({
      read: ["request", "comment", "proposal"],
      write: ["request", "comment", "proposal"],
    }),
    async list() {
      const rows = await store.list();
      return { items: rows.flatMap((row) => [item(row), ...comments(row)]) };
    },
    async get(input) {
      if (input.source !== source)
        throw new Error("Foreign dstask Feed source");
      if (input.kind === "request" || input.kind === "proposal")
        return item(await own(input.id, input.kind));
      if (input.kind === "comment") {
        const found = (await store.list())
          .flatMap(comments)
          .filter((comment) => comment.ref.id === input.id);
        if (found.length !== 1)
          throw new Error(`Unknown or duplicate dstask comment: ${input.id}`);
        return found[0];
      }
      throw new Error("Unsupported dstask Feed item kind");
    },
    async create(input) {
      if (input.kind === "request") {
        if (!input.title?.trim() || typeof input.body !== "string")
          throw new Error("Invalid dstask request");
        return item(
          await store.create(task(input.title, input.body, [options.context])),
        );
      }
      if (input.kind === "comment") {
        if (
          input.parent?.source !== source ||
          !["request", "proposal"].includes(input.parent.kind) ||
          typeof input.body !== "string"
        )
          throw new Error("Invalid dstask comment parent or body");
        const id = randomUUID();
        const row = await own(input.parent.id, input.parent.kind);
        const changed = await store.update(row.uuid, row.revision, (value) => {
          value.notes = append(value.notes, {
            kind: "comment",
            id,
            body: input.body,
            author: actor,
            createdAt: now(),
          });
        });
        return comments(changed).find((comment) => comment.ref.id === id);
      }
      if (
        input.kind !== "proposal" ||
        !input.request ||
        input.request.kind !== "request" ||
        !input.title?.trim() ||
        typeof input.body !== "string" ||
        !input.headRepository?.trim() ||
        !input.headBranch?.trim() ||
        !input.baseBranch?.trim() ||
        typeof input.draft !== "boolean"
      )
        throw new Error("Invalid dstask proposal");
      const meta = {
        kind: "proposal",
        request: input.request,
        title: input.title,
        body: input.body,
        headRepository: input.headRepository,
        headBranch: input.headBranch,
        baseBranch: input.baseBranch,
        draft: input.draft,
        state: "open",
      };
      return item(
        await store.create(
          task(input.title, append("", meta), [options.context, PROPOSAL_TAG]),
        ),
      );
    },
    async update(input, change) {
      if (input.source !== source)
        throw new Error("Foreign dstask Feed source");
      if (input.kind === "comment")
        throw new Error("Dstask Feed comments cannot be edited");
      if (input.kind !== "request" && input.kind !== "proposal")
        throw new Error("Unsupported dstask Feed item kind");
      if (
        !change ||
        typeof change !== "object" ||
        Object.keys(change).some(
          (key) =>
            !["expectedRevision", "status", "state", "body", "draft"].includes(
              key,
            ),
        )
      )
        throw new Error("Unsupported dstask Feed update");
      const row = await own(input.id, input.kind);
      if (change.expectedRevision && change.expectedRevision !== row.revision)
        throw new Error(`Stale dstask Feed revision for ${input.id}`);
      if (Object.keys(change).every((key) => key === "expectedRevision"))
        return item(row);
      if (
        input.kind === "request" &&
        (change.body !== undefined || change.draft !== undefined)
      )
        throw new Error(
          "Dstask request bodies and draft flags cannot be edited through Feed",
        );
      if (
        input.kind === "request" &&
        change.state !== undefined &&
        !["open", "closed"].includes(change.state)
      )
        throw new Error("Dstask request state cannot be merged");
      if (input.kind === "proposal" && change.status !== undefined)
        throw new Error("Dstask proposals do not have workflow status");
      if (
        input.kind === "request" &&
        change.status !== undefined &&
        !STATUS.has(change.status)
      )
        throw new Error("Invalid dstask workflow status");
      const changed = await store.update(
        row.uuid,
        change.expectedRevision,
        (value, state) => {
          if (input.kind === "request" && change.status !== undefined)
            value.notes = append(value.notes, {
              kind: "status",
              value: change.status,
            });
          if (input.kind === "proposal") {
            const current = latest(value.notes, "proposal");
            if (!current) throw new Error("Dstask proposal metadata missing");
            value.notes = append(value.notes, {
              ...current,
              ...(change.body === undefined ? {} : { body: change.body }),
              ...(change.draft === undefined ? {} : { draft: change.draft }),
              ...(change.state === undefined ? {} : { state: change.state }),
            });
          }
          if (change.state === "merged" || change.state === "closed") {
            value.resolved = now();
            return "resolved";
          }
          if (change.state === "open" && state === "resolved") {
            value.resolved = "0001-01-01T00:00:00Z";
            return "pending";
          }
        },
      );
      return item(changed);
    },
  };
};
