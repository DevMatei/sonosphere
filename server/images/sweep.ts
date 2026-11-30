import { and, eq, inArray, isNull, like, lt, notExists, sql } from "drizzle-orm";
import type { Conn } from "../db/client";
import { albums, artists, catalogueImages, changelogPosts, images, siteStorage, users } from "../db/schema";
import { now } from "../util";

const unused = (db: Conn) =>
  and(
    notExists(
      db.select({ x: sql`1` }).from(users).where(sql`${users.about} LIKE '%/api/image/' || ${images.id} || '%'`)
    ),
    notExists(
      db
        .select({ x: sql`1` })
        .from(changelogPosts)
        .where(sql`${changelogPosts.body} LIKE '%/api/image/' || ${images.id} || '%'`)
    ),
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

const BATCH_SIZE = 8;
const SWEEP_LIMIT = 200;

// pictures younger than an hour are left alone: one just uploaded is not attached yet
export async function sweepUnused(db: Conn, deleteFiles: (key: string) => Promise<void>): Promise<void> {
  const cutoff = now() - 3600;
  const rows = await db
    .select({ id: images.id })
    .from(images)
    .where(and(unused(db), lt(images.createdAt, cutoff)))
    .orderBy(images.id)
    .limit(SWEEP_LIMIT);
  for (let offset = 0; offset < rows.length; offset += BATCH_SIZE) {
    const ids = rows.slice(offset, offset + BATCH_SIZE).map(({ id }) => id);
    await db.transaction(async (tx) => {
      // Lock before rechecking references so an FK attachment cannot slip between the check and delete.
      const locked = await tx
        .select({ id: images.id })
        .from(images)
        .where(and(inArray(images.id, ids), lt(images.createdAt, cutoff)))
        .orderBy(images.id)
        .for("update", { skipLocked: true });
      if (!locked.length) return;

      const removed = await tx
        .delete(images)
        .where(
          and(
            inArray(
              images.id,
              locked.map(({ id }) => id)
            ),
            unused(tx)
          )
        )
        .returning({ key: images.key, size: images.size });
      if (!removed.length) return;

      // Keep the row locks until all storage calls settle, even when one fails.
      const results = await Promise.allSettled(removed.flatMap(({ key }) => (key ? [deleteFiles(key)] : [])));
      const failed = results.find((result) => result.status === "rejected");
      if (failed) throw failed.reason;

      const bytes = removed.reduce((sum, row) => sum + row.size, 0);
      await tx
        .update(siteStorage)
        .set({ used: sql`${siteStorage.used} - ${bytes}` })
        .where(eq(siteStorage.id, 1));
    });
  }
}
