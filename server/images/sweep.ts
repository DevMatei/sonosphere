import { and, eq, isNull, like, lt, notExists, sql } from "drizzle-orm";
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

// pictures younger than an hour are left alone: one just uploaded is not attached yet
export async function sweepUnused(db: Conn, deleteFiles: (key: string) => Promise<void>): Promise<void> {
  const referenced = unused(db);
  const rows = await db
    .select({ id: images.id })
    .from(images)
    .where(and(referenced, lt(images.createdAt, now() - 3600)))
    .orderBy(images.id)
    .limit(200);
  for (const r of rows) {
    // The conditional delete rechecks references; only its returned rows are safe to remove from storage.
    // The row stays until its files are gone, so a failed storage delete is retried by the next sweep.
    await db.transaction(async (tx) => {
      const [removed] = await tx
        .delete(images)
        .where(and(eq(images.id, r.id), unused(tx)))
        .returning({ key: images.key, size: images.size });
      if (!removed) return;
      if (removed.key) await deleteFiles(removed.key);
      await tx
        .update(siteStorage)
        .set({ used: sql`${siteStorage.used} - ${removed.size}` })
        .where(eq(siteStorage.id, 1));
    });
  }
}
