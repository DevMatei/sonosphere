import { and, eq, inArray, isNull, like, lt, notExists, notInArray, sql } from "drizzle-orm";
import type { Conn } from "../db/client";
import { albums, artists, catalogueImages, changelogPosts, images, siteStorage, users } from "../db/schema";
import { now } from "../util";

const IMAGE_REF = /\/api\/image\/([0-9a-f]{32})/g;
const LINKED_TEXT = "%/api/image/%";

// One pass over the text that can hold image links, instead of a scan per candidate image.
async function referencedIds(conn: Conn): Promise<Set<string>> {
  const abouts = await conn.select({ text: users.about }).from(users).where(like(users.about, LINKED_TEXT));
  const bodies = await conn
    .select({ text: changelogPosts.body })
    .from(changelogPosts)
    .where(like(changelogPosts.body, LINKED_TEXT));
  const ids = new Set<string>();
  for (const { text } of [...abouts, ...bodies]) {
    for (const match of text.matchAll(IMAGE_REF)) ids.add(match[1]!);
  }
  return ids;
}

const unused = (db: Conn) =>
  and(
    notExists(db.select({ x: sql`1` }).from(users).where(eq(users.imageId, images.id))),
    notExists(db.select({ x: sql`1` }).from(users).where(eq(users.bannerId, images.id))),
    notExists(db.select({ x: sql`1` }).from(artists).where(eq(artists.imageId, images.id))),
    notExists(db.select({ x: sql`1` }).from(albums).where(eq(albums.imageId, images.id))),
    notExists(db.select({ x: sql`1` }).from(catalogueImages).where(eq(catalogueImages.imageId, images.id))),
    // Spotify player art is addressed by content hash from pages that may outlive any cache entry
    sql`NOT (${isNull(images.uploaderId)} AND ${isNull(images.key)} AND ${like(
      images.url,
      "https://i.scdn.co/image/%"
    )})`
  );

const SWEEP_LIMIT = 200;
const DELETE_CONCURRENCY = 4;

async function deleteObjects(keys: string[], deleteFiles: (key: string) => Promise<void>): Promise<void> {
  let failed: unknown;
  for (let offset = 0; offset < keys.length; offset += DELETE_CONCURRENCY) {
    const results = await Promise.allSettled(keys.slice(offset, offset + DELETE_CONCURRENCY).map(deleteFiles));
    for (const result of results) if (result.status === "rejected" && failed === undefined) failed = result.reason;
  }
  if (failed !== undefined) throw failed;
}

// pictures younger than an hour are left alone: one just uploaded is not attached yet
export async function sweepUnused(db: Conn, deleteFiles: (key: string) => Promise<void>): Promise<void> {
  const cutoff = now() - 3600;
  const linked = await referencedIds(db);
  const rows = await db
    .select({ id: images.id })
    .from(images)
    .where(and(unused(db), linked.size ? notInArray(images.id, [...linked]) : undefined, lt(images.createdAt, cutoff)))
    .orderBy(images.id)
    .limit(SWEEP_LIMIT);
  if (!rows.length) return;

  const removed = await db.transaction(async (tx) => {
    // Lock before rechecking references so an FK attachment cannot slip between the check and delete.
    const locked = await tx
      .select({ id: images.id })
      .from(images)
      .where(
        and(
          inArray(
            images.id,
            rows.map(({ id }) => id)
          ),
          lt(images.createdAt, cutoff)
        )
      )
      .orderBy(images.id)
      .for("update", { skipLocked: true });
    if (!locked.length) return [];

    const linked = await referencedIds(tx);
    const deleted = await tx
      .delete(images)
      .where(
        and(
          inArray(
            images.id,
            locked.map(({ id }) => id)
          ),
          linked.size ? notInArray(images.id, [...linked]) : undefined,
          unused(tx)
        )
      )
      .returning({ key: images.key, size: images.size });
    if (!deleted.length) return [];

    const bytes = deleted.reduce((sum, row) => sum + row.size, 0);
    await tx
      .update(siteStorage)
      .set({ used: sql`${siteStorage.used} - ${bytes}` })
      .where(eq(siteStorage.id, 1));
    return deleted;
  });

  // Rows are gone first, so a failed object delete leaves an orphan rather than a row without files.
  await deleteObjects(
    removed.flatMap(({ key }) => (key ? [key] : [])),
    deleteFiles
  );
}
