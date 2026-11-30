import { and, eq, inArray, isNull } from "drizzle-orm";
import { db } from "../db/client";
import { albums, tracks } from "../db/schema";
import { setAdd } from "../kv";

export const WANTED = "meta-wanted";
type Wanted = "artist" | "album" | "track";

/** Cheap: the queue holds each once, and ones already done are skipped when it's drained. */
export function want(kind: Wanted, ids: (number | null | undefined)[]): void {
  const members = [...new Set(ids.filter((i): i is number => !!i))].map((i) => `${kind}:${i}`);
  setAdd(WANTED, members, 20_000).catch(() => {});
}

/** Queues the cards with no picture, and hands the list back. */
export function wantBare<T extends { image: string | null }>(kind: Wanted, rows: T[], id: (r: T) => number): T[] {
  want(kind, rows.filter((r) => !r.image).map(id));
  return rows;
}

const COVER_FLUSH_MS = 100;
const pending = new Set<number>();
let timer: ReturnType<typeof setTimeout> | undefined;

function flushCovers(): void {
  timer = undefined;
  if (!pending.size) return;
  const ids = [...pending];
  pending.clear();
  db.select({ id: tracks.id })
    .from(tracks)
    .leftJoin(albums, eq(albums.id, tracks.albumId))
    .where(and(inArray(tracks.id, ids), isNull(albums.imageId)))
    .then((found) =>
      want(
        "track",
        found.map((r) => r.id)
      )
    )
    .catch(() => {});
}

/**
 * Queues the tracks whose album has no cover of its own, though the artist's picture may stand in for it. Rows
 * that already show a picture are skipped, and one query covers every page collected in the same burst.
 */
export function wantCovers<T extends { image?: string | null }>(rows: T[], id: (r: T) => number): T[] {
  for (const row of rows) if (!row.image) pending.add(id(row));
  if (pending.size && !timer) timer = setTimeout(flushCovers, COVER_FLUSH_MS);
  return rows;
}
