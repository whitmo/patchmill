import { createHash } from "node:crypto";
import {
  feedKey,
  type FeedCreate,
  type FeedItem,
  type FeedRef,
} from "../../feed/types.ts";
import { FeedStore } from "./storage.ts";

type Intent = {
  id: string;
  origin: FeedRef;
  write: FeedCreate;
  state: "pending" | "complete";
  created?: FeedItem;
};
export function intentIdFor(origin: FeedRef, write: FeedCreate): string {
  const identity =
    write.kind === "proposal"
      ? [
          feedKey(origin),
          write.kind,
          write.headRepository,
          write.headBranch,
          write.baseBranch,
        ]
      : [feedKey(origin), write];
  return createHash("sha256")
    .update(JSON.stringify(identity))
    .digest("hex")
    .slice(0, 24);
}
export function markerForIntent(id: string): string {
  if (!/^[a-f0-9]{24}$/.test(id)) throw new Error("Invalid Feed intent ID");
  return `<!-- patchmill-feed:${id} -->`;
}
/** Local write journal; an unresolved attempt must never silently retry. */
export class Provenance {
  private readonly store: FeedStore;
  constructor(repoRoot: string) {
    this.store = new FeedStore(repoRoot);
  }

  async begin(origin: FeedRef, write: FeedCreate): Promise<string> {
    const id = intentIdFor(origin, write);
    await this.store.withLock(async () => {
      const path = this.store.intentPath(id);
      const old = await this.store.read<Intent>(path);
      if (old)
        throw new Error(
          `Feed intent ${id} ${old.state}; reconcile before retry`,
        );
      await this.store.write(path, {
        id,
        origin,
        write,
        state: "pending",
      } satisfies Intent);
    });
    return id;
  }
  async complete(id: string, created: FeedItem): Promise<void> {
    await this.store.withLock(async () => {
      const path = this.store.intentPath(id);
      const intent = await this.store.read<Intent>(path);
      if (!intent) throw new Error(`Unknown Feed intent: ${id}`);
      if (
        created.ref.kind !== intent.write.kind ||
        created.kind !== intent.write.kind ||
        !created.ref.id ||
        !created.ref.source
      )
        throw new Error(
          `Feed intent ${id} created identity does not match write kind`,
        );
      if (intent.state === "complete") {
        if (
          intent.created &&
          feedKey(intent.created.ref) === feedKey(created.ref)
        )
          return;
        throw new Error(
          `Feed intent ${id} already completed for a different identity`,
        );
      }
      await this.store.write(path, {
        ...intent,
        state: "complete",
        created,
      } satisfies Intent);
    });
  }
  async reconcile(
    id: string,
    lookup: (marker: string) => Promise<FeedItem | undefined>,
  ): Promise<FeedItem | null> {
    const intent = await this.store.withLock(() =>
      this.store.read<Intent>(this.store.intentPath(id)),
    );
    if (!intent) throw new Error(`Unknown Feed intent: ${id}`);
    if (intent.state === "complete") return intent.created ?? null;
    const marker = markerForIntent(id);
    const found = await lookup(marker);
    if (!found) return null;
    if (!found.body.includes(marker))
      throw new Error(`Feed intent ${id} marker mismatch`);
    await this.complete(id, found);
    return found;
  }
  async isOwn(ref: FeedRef): Promise<boolean> {
    return this.store.withLock(async () => {
      for (const intent of await this.store.list<Intent>("intents")) {
        if (
          intent.state === "complete" &&
          intent.created &&
          feedKey(intent.created.ref) === feedKey(ref)
        )
          return true;
      }
      return false;
    });
  }
}
