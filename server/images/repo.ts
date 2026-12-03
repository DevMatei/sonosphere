import { count, eq, sql } from "drizzle-orm";
import { type Conn, db, retrySql, transact } from "../db/client";
import { images, userImageStorage, users } from "../db/schema";
import { contentEtag } from "../etag";
import { store } from "../storage";
import { spendWrites } from "../storage/budget";
import { first, now, rid } from "../util";
import type { Converted } from "./process";
import { releaseSiteBytes, reserveSiteBytes } from "./quota";
import { drainImageDeletes as drainImageDeletesDb, sweepUnused as sweepUnusedDb } from "./sweep";

type Variant = "large" | "small";
export const fileOf = (key: string, v: Variant) => (v === "small" ? `${key}-s.webp` : `${key}.webp`);

export type StagedImage = {
  id: string;
  key: string;
  size: number;
  width: number;
  height: number;
  largeEtag: string;
  smallEtag: string;
};

async function putFiles(img: Converted, key: string): Promise<void> {
  await spendWrites(2);
  // sequential, not parallel: two puts to the same object prefix can trigger S3 rate limiting
  await store.put(fileOf(key, "large"), img.large, "image/webp");
  await store.put(fileOf(key, "small"), img.small, "image/webp");
}

async function deleteFiles(key: string): Promise<void> {
  await spendWrites(2);
  const results = await Promise.allSettled([store.delete(fileOf(key, "large")), store.delete(fileOf(key, "small"))]);
  const failed = results.find((result) => result.status === "rejected");
  if (failed) throw failed.reason;
}

async function insertImage(conn: Conn, image: typeof images.$inferInsert): Promise<void> {
  const insert = () => conn.insert(images).values(image);
  if (conn === db) await retrySql(insert);
  else await insert();
}

// files go up before the row exists, so a row never points at missing files
export async function stageImage(img: Converted): Promise<StagedImage> {
  const id = rid(16);
  const key = `img/${id}`;
  const size = img.large.length + img.small.length;
  await reserveSiteBytes(db, size, id);
  try {
    await putFiles(img, key);
  } catch (error) {
    await deleteFiles(key).catch(() => {});
    await releaseSiteBytes(db, size, id).catch(() => {});
    throw error;
  }
  return {
    id,
    key,
    size,
    width: img.width,
    height: img.height,
    largeEtag: contentEtag(img.large, "image/webp"),
    smallEtag: contentEtag(img.small, "image/webp"),
  };
}

export async function commitImage(staged: StagedImage, uploaderId: number | null, at = now()): Promise<string> {
  await insertImage(db, {
    id: staged.id,
    mime: "image/webp",
    key: staged.key,
    largeEtag: staged.largeEtag,
    smallEtag: staged.smallEtag,
    size: staged.size,
    width: staged.width,
    height: staged.height,
    uploaderId,
    createdAt: at,
  });
  return staged.id;
}

export async function discardImage(staged: StagedImage): Promise<void> {
  try {
    await deleteFiles(staged.key);
  } finally {
    await releaseSiteBytes(db, staged.size, staged.id);
  }
}

export async function deleteImage(id: string): Promise<void> {
  const row = await first(db.delete(images).where(eq(images.id, id)).returning({ key: images.key, size: images.size }));
  if (!row) return;
  try {
    if (row.key) await deleteFiles(row.key);
  } finally {
    await releaseSiteBytes(db, row.size, id);
  }
}

export async function saveImage(img: Converted, uploaderId: number | null, at = now()): Promise<string> {
  const staged = await stageImage(img);
  try {
    return await commitImage(staged, uploaderId, at);
  } catch (error) {
    await discardImage(staged).catch(() => {});
    throw error;
  }
}

export async function saveGif(data: Uint8Array, uploaderId: number): Promise<string> {
  const id = rid(16);
  const bytes = Buffer.from(data);
  await transact(async (tx) => {
    await insertImage(tx, {
      id,
      mime: "image/gif",
      data: bytes,
      size: bytes.length,
      width: bytes.readUInt16LE(6),
      height: bytes.readUInt16LE(8),
      uploaderId,
      createdAt: now(),
    });
    // last, so writing the row does not hold the counter lock
    await reserveSiteBytes(tx, bytes.length, id);
  });
  return id;
}

type Found =
  | { key: string; largeEtag: string | null; smallEtag: string | null }
  | { url: string }
  | { mime: string; data: Uint8Array<ArrayBuffer> };

// `data` holds the original bytes of pictures uploaded before object storage
export async function findImage(id: string): Promise<Found | null> {
  const row = await first(
    db
      .select({
        key: images.key,
        largeEtag: images.largeEtag,
        smallEtag: images.smallEtag,
        url: images.url,
        mime: images.mime,
        // legacy rows keep their bytes inline; object and remote rows have no `data` to load
        data: sql<Uint8Array | null>`CASE WHEN ${images.key} IS NULL AND ${images.url} IS NULL THEN ${images.data} END`,
      })
      .from(images)
      .where(eq(images.id, id))
      .limit(1)
  );
  if (!row) return null;
  if (row.key) return { key: row.key, largeEtag: row.largeEtag, smallEtag: row.smallEtag };
  if (row.url) return { url: row.url };
  return row.data instanceof Uint8Array ? { mime: row.mime, data: new Uint8Array(row.data) } : null;
}

export async function bytesBy(userId: number): Promise<number> {
  const row = await first(
    db.select({ used: userImageStorage.used }).from(userImageStorage).where(eq(userImageStorage.userId, userId))
  );
  return row?.used ?? 0;
}

export async function imageCountBy(userId: number): Promise<number> {
  const [row] = await db.select({ total: count() }).from(images).where(eq(images.uploaderId, userId));
  return row?.total ?? 0;
}

export async function setUserImage(userId: number, imageId: string | null): Promise<void> {
  await db.update(users).set({ imageId }).where(eq(users.id, userId));
}

export async function setUserBanner(userId: number, bannerId: string | null): Promise<void> {
  await db.update(users).set({ bannerId }).where(eq(users.id, userId));
}

/** Records a picture hotlinked from another site; nothing is stored here. */
export async function saveRemoteArt(id: string, url: string): Promise<void> {
  await db
    .insert(images)
    .values({ id, mime: "image/jpeg", url, uploaderId: null, createdAt: now() })
    .onConflictDoNothing();
}

export async function saveRemoteImage(url: string, width: number | null, height: number | null): Promise<string> {
  const id = rid(16);
  await retrySql(() =>
    db.insert(images).values({ id, mime: "image/jpeg", url, width, height, uploaderId: null, createdAt: now() })
  );
  return id;
}

export async function sweepUnused(conn: Conn = db): Promise<void> {
  await sweepUnusedDb(conn, deleteFiles);
}

export const drainImageDeletes = (conn: Conn = db): Promise<void> => drainImageDeletesDb(conn, deleteFiles);
