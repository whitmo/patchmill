import { feedKey, type FeedItem, type FeedRef } from "../../feed/types.ts";
import { Provenance } from "./provenance.ts";
import { FeedStore } from "./storage.ts";

export type FeedQueueEntry = {
  item: FeedItem;
  decision: "pending" | "act" | "defer";
};
type Entry = FeedQueueEntry;
function entryRecord(value: Entry | undefined): Entry | undefined {
  if (value === undefined) return undefined;
  if (
    !value ||
    !["pending", "act", "defer"].includes(value.decision) ||
    !value.item ||
    !value.item.ref ||
    !["request", "comment", "proposal"].includes(value.item.kind) ||
    value.item.ref.kind !== value.item.kind ||
    typeof value.item.ref.source !== "string" ||
    typeof value.item.ref.id !== "string" ||
    typeof value.item.revision !== "string" ||
    typeof value.item.createdAt !== "string"
  )
    throw new Error("Invalid Feed queue record");
  return value;
}

/** Persistent intake keyed by full origin reference and content revision. */
export class FeedQueue {
  private readonly store: FeedStore;
  private readonly provenance: Provenance | undefined;
  constructor(repoRoot: string, provenance?: Provenance) {
    this.store = new FeedStore(repoRoot);
    this.provenance = provenance;
  }
  async ingest(items: FeedItem[]): Promise<void> {
    for (const item of items) {
      const own = (await this.provenance?.isOwn(item.ref)) ?? false;
      await this.store.withLock(async () => {
        const path = this.store.path("queue", item.ref);
        const old = entryRecord(await this.store.read<Entry>(path));
        if (old && feedKey(old.item.ref) !== feedKey(item.ref))
          throw new Error(`Feed queue identity hash collision: ${path}`);
        if (old?.item.revision === item.revision) return;
        await this.store.write(path, {
          item,
          decision: own ? "defer" : "pending",
        } satisfies Entry);
      });
    }
  }
  async entries(): Promise<FeedQueueEntry[]> {
    return this.store.withLock(async () =>
      (await this.store.list<Entry>("queue")).map((row) => entryRecord(row)!),
    );
  }
  async next(): Promise<FeedItem | null> {
    const rows = await this.store.withLock(async () =>
      (await this.store.list<Entry>("queue"))
        .map((row) => entryRecord(row)!)
        .filter((entry) => entry.decision === "pending"),
    );
    rows.sort(
      (a, b) =>
        Number(b.item.kind === "comment") - Number(a.item.kind === "comment") ||
        a.item.createdAt.localeCompare(b.item.createdAt) ||
        feedKey(a.item.ref).localeCompare(feedKey(b.item.ref)),
    );
    for (const entry of rows) {
      if (!(await this.provenance?.isOwn(entry.item.ref))) return entry.item;
      await this.store.withLock(async () => {
        const path = this.store.path("queue", entry.item.ref);
        const current = entryRecord(await this.store.read<Entry>(path));
        if (
          current?.decision === "pending" &&
          current.item.revision === entry.item.revision
        )
          await this.store.write(path, {
            ...current,
            decision: "defer",
          } satisfies Entry);
      });
    }
    return null;
  }
  async decide(
    ref: FeedRef,
    revision: string,
    decision: "act" | "defer",
  ): Promise<void> {
    await this.store.withLock(async () => {
      const path = this.store.path("queue", ref);
      const entry = entryRecord(await this.store.read<Entry>(path));
      if (!entry || feedKey(entry.item.ref) !== feedKey(ref))
        throw new Error("Unknown Feed queue item");
      if (entry.item.revision !== revision)
        throw new Error("Feed revision changed before decision");
      await this.store.write(path, { ...entry, decision } satisfies Entry);
    });
  }
}
