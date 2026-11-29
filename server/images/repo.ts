import { eq, sql } from "drizzle-orm";
import { db, retrySql } from "../db/client";
import { images, users } from "../db/schema";
import { store } from "../storage";
import { spendWrites } from "../storage/budget";
import { first, now, rid } from "../util";
import type { Converted } from "./process";
import { sweepUnused as sweepUnusedDb } from "./sweep";
import { uploadWithCleanup } from "./upload";

type Variant = "large" | "small";
export const fileOf = (key: string, v: Variant) => (v === "small" ? `${key}-s.webp` : `${key}.webp`);

async function putFiles(img: Converted, key: string): Promise<void> {
  await spendWrites(2);
  // sequential, not parallel: two puts to the same object prefix can trigger S3 rate limiting
  await store.put(fileOf(key, "large"), img.large, "image/webp");
  await store.put(fileOf(key, "small"), img.small, "image/webp");
}

async function deleteFiles(key: string): Promise<void> {
  await spendWrites(2);
  await Promise.all([store.delete(fileOf(key, "large")), store.delete(fileOf(key, "small"))]);
}

// files go up before the row exists, so a row never points at missing files
export async function saveImage(img: Converted, uploaderId: number | null, at = now()): Promise<string> {
  const id = rid(16);
  const key = `img/${id}`;
  return uploadWithCleanup(
    key,
    async () => {
      await putFiles(img, key);
      await retrySql(() =>
        db.insert(images).values({
          id,
          mime: "image/webp",
          key,
          size: img.large.length + img.small.length,
          width: img.width,
          height: img.height,
          uploaderId,
          createdAt: at,
        })
      );
      return id;
    },
    deleteFiles
  );
}

export async function saveGif(data: Uint8Array, uploaderId: number): Promise<string> {
  const id = rid(16);
  const bytes = Buffer.from(data);
  await retrySql(() =>
    db.insert(images).values({
      id,
      mime: "image/gif",
      data: bytes,
      size: bytes.length,
      width: bytes.readUInt16LE(6),
      height: bytes.readUInt16LE(8),
      uploaderId,
      createdAt: now(),
    })
  );
  return id;
}

type Found = { key: string } | { url: string } | { mime: string; data: Uint8Array<ArrayBuffer> };

// `data` holds the original bytes of pictures uploaded before object storage
export async function findImage(id: string): Promise<Found | null> {
  const row = await first(
    db
      .select({ key: images.key, url: images.url, mime: images.mime, data: images.data })
      .from(images)
      .where(eq(images.id, id))
      .limit(1)
  );
  if (!row) return null;
  if (row.key) return { key: row.key };
  if (row.url) return { url: row.url };
  return row.data instanceof Uint8Array ? { mime: row.mime, data: new Uint8Array(row.data) } : null;
}

const totalSize = sql<number>`COALESCE(SUM(${images.size}), 0)::bigint`;

export async function bytesBy(userId: number): Promise<number> {
  const row = await first(db.select({ n: totalSize }).from(images).where(eq(images.uploaderId, userId)));
  return Number(row?.n ?? 0);
}

export async function bytesTotal(): Promise<number> {
  const row = await first(db.select({ n: totalSize }).from(images));
  return Number(row?.n ?? 0);
}

export async function setUserImage(userId: number, imageId: string | null): Promise<void> {
  await db.update(users).set({ imageId }).where(eq(users.id, userId));
}

export async function setUserBanner(userId: number, bannerId: string | null): Promise<void> {
  await db.update(users).set({ bannerId }).where(eq(users.id, userId));
}

/** Records a picture hotlinked from another site; nothing is stored here. */
export async function saveRemoteImage(url: string, width: number | null, height: number | null): Promise<string> {
  const id = rid(16);
  await retrySql(() =>
    db.insert(images).values({ id, mime: "image/jpeg", url, width, height, uploaderId: null, createdAt: now() })
  );
  return id;
}

export async function sweepUnused(): Promise<void> {
  await sweepUnusedDb(db, deleteFiles);
}
