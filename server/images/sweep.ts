import { and, eq, inArray, isNull, like, lt, lte, notExists, sql } from "drizzle-orm";
import type { Conn } from "../db/client";
import {
  albums,
  artists,
  catalogueImages,
  changelogPosts,
  imageObjectDeletes,
  images,
  siteStorage,
  users,
} from "../db/schema";
import { imageTextRefs } from "../db/image-refs";
import { now } from "../util";

const unused = (db: Conn) =>
  and(
    notExists(db.select({ x: sql`1` }).from(users).where(eq(users.imageId, images.id))),
    notExists(db.select({ x: sql`1` }).from(users).where(eq(users.bannerId, images.id))),
    notExists(db.select({ x: sql`1` }).from(artists).where(eq(artists.imageId, images.id))),
    notExists(db.select({ x: sql`1` }).from(albums).where(eq(albums.imageId, images.id))),
    notExists(db.select({ x: sql`1` }).from(catalogueImages).where(eq(catalogueImages.imageId, images.id))),
    notExists(
      db
        .select({ x: sql`1` })
        .from(users)
        .where(sql`${imageTextRefs(users.about)} @> ARRAY[${images.id}]`)
    ),
    notExists(
      db
        .select({ x: sql`1` })
        .from(changelogPosts)
        .where(sql`${imageTextRefs(changelogPosts.body)} @> ARRAY[${images.id}]`)
    ),
    // Spotify player art is addressed by content hash from pages that may outlive any cache entry
    sql`NOT (${isNull(images.uploaderId)} AND ${isNull(images.key)} AND ${like(
      images.url,
      "https://i.scdn.co/image/%"
    )})`
  );

const SWEEP_LIMIT = 200;
const DELETE_CONCURRENCY = 4;

export async function drainImageDeletes(db: Conn, deleteFiles: (key: string) => Promise<void>): Promise<void> {
  const at = now();
  const leaseUntil = at + 10 * 60;
  const due = db
    .$with("due_image_deletes")
    .as(
      db
        .select({ key: imageObjectDeletes.key })
        .from(imageObjectDeletes)
        .where(lte(imageObjectDeletes.nextAt, at))
        .orderBy(imageObjectDeletes.nextAt, imageObjectDeletes.key)
        .limit(SWEEP_LIMIT)
        .for("update", { skipLocked: true })
    );
  const jobs = await db
    .with(due)
    .update(imageObjectDeletes)
    .set({ nextAt: leaseUntil })
    .where(inArray(imageObjectDeletes.key, db.select({ key: due.key }).from(due)))
    .returning({ key: imageObjectDeletes.key });
  let failed: { reason: unknown } | undefined;
  for (let offset = 0; offset < jobs.length; offset += DELETE_CONCURRENCY) {
    const batch = jobs.slice(offset, offset + DELETE_CONCURRENCY);
    const results = await Promise.allSettled(batch.map(({ key }) => deleteFiles(key)));
    const done: string[] = [];
    const retry: string[] = [];
    results.forEach((result, index) => {
      const { key } = batch[index]!;
      if (result.status === "fulfilled") done.push(key);
      else {
        failed ??= { reason: result.reason };
        retry.push(key);
      }
    });
    const owned = eq(imageObjectDeletes.nextAt, leaseUntil);
    if (done.length) await db.delete(imageObjectDeletes).where(and(owned, inArray(imageObjectDeletes.key, done)));
    if (retry.length)
      await db
        .update(imageObjectDeletes)
        .set({ nextAt: now() + 5 * 60 })
        .where(and(owned, inArray(imageObjectDeletes.key, retry)));
  }
  if (failed) throw failed.reason;
}

// pictures younger than an hour are left alone: one just uploaded is not attached yet
export async function sweepUnused(db: Conn, deleteFiles: (key: string) => Promise<void>): Promise<void> {
  const cutoff = now() - 3600;
  const rows = await db
    .select({ id: images.id })
    .from(images)
    .where(and(unused(db), lt(images.createdAt, cutoff)))
    .orderBy(images.id)
    .limit(SWEEP_LIMIT);
  if (rows.length) await queueUnused(db, rows, cutoff);
  await drainImageDeletes(db, deleteFiles);
}

async function queueUnused(db: Conn, rows: { id: string }[], cutoff: number) {
  await db.transaction(async (tx) => {
    // Foreign keys and text reference triggers take key-share locks before attaching an image.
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
    if (!locked.length) return;

    const deleted = await tx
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
    if (!deleted.length) return;

    const bytes = deleted.reduce((sum, row) => sum + row.size, 0);
    await tx
      .update(siteStorage)
      .set({ used: sql`${siteStorage.used} - ${bytes}` })
      .where(eq(siteStorage.id, 1));
    const nextAt = now();
    const jobs = deleted.flatMap(({ key }) => (key ? [{ key, nextAt }] : []));
    if (jobs.length) await tx.insert(imageObjectDeletes).values(jobs).onConflictDoNothing();
  });
}
