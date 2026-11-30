import { and, desc, eq, sql, type SQL } from "drizzle-orm";
import { movePairs, moveRefsTx } from "../catalog/moves";
import { db, transact, type Conn, type Tx } from "../db/client";
import { albums, artists, catalogueImages, catalogueImageVotes, images, shouts, users } from "../db/schema";
import { HttpError, bad, fail, missing, type Viewer } from "../http";
import { auditTx } from "../site/audit";
import { isStaff } from "../site/roles";
import { now } from "../util";
import { pickMain, type MainCandidate } from "./main";
import type { GalleryKind, GalleryList, GalleryVote } from "../../shared/images";

const MAX_IMAGES = 12;
const LIST_CACHE_TTL = 60_000;
const LIST_CACHE_LIMIT = 512;
const anonymousLists = new Map<string, { result: GalleryList; expiresAt: number }>();

const candidateScore = sql<number>`COALESCE(SUM(${catalogueImageVotes.value}), 0)::int`;

async function candidateRows(conn: Conn, kind: GalleryKind, id: number): Promise<MainCandidate[]> {
  return conn
    .select({
      entryId: catalogueImages.id,
      imageId: catalogueImages.imageId,
      createdAt: catalogueImages.createdAt,
      score: candidateScore,
    })
    .from(catalogueImages)
    .leftJoin(catalogueImageVotes, eq(catalogueImageVotes.entryId, catalogueImages.id))
    .where(and(eq(catalogueImages.itemType, kind), eq(catalogueImages.itemId, id)))
    .groupBy(catalogueImages.id, catalogueImages.imageId, catalogueImages.createdAt);
}

async function lockItem(tx: Tx, kind: GalleryKind, id: number): Promise<string | null | undefined> {
  if (kind === "artist") {
    const [row] = await tx.select({ imageId: artists.imageId }).from(artists).where(eq(artists.id, id)).for("update");
    return row ? row.imageId : undefined;
  }
  const [row] = await tx.select({ imageId: albums.imageId }).from(albums).where(eq(albums.id, id)).for("update");
  return row ? row.imageId : undefined;
}

async function setMainTx(tx: Tx, kind: GalleryKind, id: number, imageId: string | null): Promise<void> {
  if (kind === "artist") await tx.update(artists).set({ imageId }).where(eq(artists.id, id));
  else await tx.update(albums).set({ imageId }).where(eq(albums.id, id));
}

export async function syncMainTx(tx: Tx, kind: GalleryKind, id: number): Promise<string | null> {
  const current = await lockItem(tx, kind, id);
  if (current === undefined) return null;
  const chosen = pickMain(await candidateRows(tx, kind, id), current);
  const imageId = chosen?.imageId ?? null;
  if (imageId !== current) await setMainTx(tx, kind, id, imageId);
  return imageId;
}

async function itemName(tx: Tx, kind: GalleryKind, id: number): Promise<string> {
  if (kind === "artist") {
    const [row] = await tx.select({ name: artists.name }).from(artists).where(eq(artists.id, id));
    return row?.name ?? "";
  }
  const [row] = await tx.select({ name: albums.title }).from(albums).where(eq(albums.id, id));
  return row?.name ?? "";
}

export async function list(
  kind: GalleryKind,
  itemId: number,
  main: string | null,
  viewerId: number | null
): Promise<GalleryList> {
  const cacheKey = viewerId === null ? JSON.stringify([kind, itemId, main]) : null;
  if (cacheKey !== null) {
    const cached = anonymousLists.get(cacheKey);
    if (cached && cached.expiresAt > Date.now()) return cached.result;
  }

  const isMain = sql<boolean>`${catalogueImages.imageId} IS NOT DISTINCT FROM ${main}`;
  const viewerVote = viewerId
    ? sql<number>`COALESCE(MAX(${catalogueImageVotes.value}) FILTER (WHERE ${catalogueImageVotes.userId} = ${viewerId}), 0)`
    : sql<number>`0`;
  const entries = await db
    .select({
      id: catalogueImages.id,
      image: catalogueImages.imageId,
      width: images.width,
      height: images.height,
      resized: sql<boolean>`${images.key} IS NOT NULL`,
      score: candidateScore,
      up: sql<number>`COUNT(*) FILTER (WHERE ${catalogueImageVotes.value} = 1)::int`,
      down: sql<number>`COUNT(*) FILTER (WHERE ${catalogueImageVotes.value} = -1)::int`,
      mine: viewerVote,
      main: isMain,
      uploaderId: catalogueImages.uploaderId,
      uploader: users.username,
      createdAt: catalogueImages.createdAt,
    })
    .from(catalogueImages)
    .innerJoin(images, eq(images.id, catalogueImages.imageId))
    .leftJoin(users, eq(users.id, catalogueImages.uploaderId))
    .leftJoin(catalogueImageVotes, eq(catalogueImageVotes.entryId, catalogueImages.id))
    .where(and(eq(catalogueImages.itemType, kind), eq(catalogueImages.itemId, itemId)))
    .groupBy(catalogueImages.id, images.id, users.id)
    .orderBy(desc(isMain), desc(candidateScore), catalogueImages.createdAt, catalogueImages.id);

  const result: GalleryList = {
    items: entries.map((entry) => ({ ...entry, mine: entry.mine === 1 || entry.mine === -1 ? entry.mine : 0 })),
    main,
  };
  if (cacheKey !== null) {
    anonymousLists.delete(cacheKey);
    anonymousLists.set(cacheKey, { result, expiresAt: Date.now() + LIST_CACHE_TTL });
    const oldest = anonymousLists.keys().next();
    if (anonymousLists.size > LIST_CACHE_LIMIT && !oldest.done) anonymousLists.delete(oldest.value);
  }
  return result;
}

export async function hasRoom(kind: GalleryKind, itemId: number): Promise<boolean> {
  return (await count(kind, itemId)) < MAX_IMAGES;
}

export async function count(kind: GalleryKind, itemId: number): Promise<number> {
  const [row] = await db
    .select({ n: sql<number>`COUNT(*)::int` })
    .from(catalogueImages)
    .where(and(eq(catalogueImages.itemType, kind), eq(catalogueImages.itemId, itemId)));
  return row?.n ?? 0;
}

export async function entryExists(entryId: number): Promise<boolean> {
  const [row] = await db
    .select({ id: catalogueImages.id })
    .from(catalogueImages)
    .where(eq(catalogueImages.id, entryId))
    .limit(1);
  return !!row;
}

export async function add(
  kind: GalleryKind,
  itemId: number,
  imageId: string,
  uploaderId: number | null,
  at = now()
): Promise<number> {
  return transact(async (tx) => {
    const current = await lockItem(tx, kind, itemId);
    if (current === undefined) missing("itemNotFound");
    const [existing] = await tx
      .select({ id: catalogueImages.id })
      .from(catalogueImages)
      .where(
        and(
          eq(catalogueImages.itemType, kind),
          eq(catalogueImages.itemId, itemId),
          eq(catalogueImages.imageId, imageId)
        )
      )
      .limit(1);
    if (existing) return existing.id;
    const [counted] = await tx
      .select({ n: sql<number>`COUNT(*)::int` })
      .from(catalogueImages)
      .where(and(eq(catalogueImages.itemType, kind), eq(catalogueImages.itemId, itemId)));
    if ((counted?.n ?? 0) >= MAX_IMAGES) bad("galleryFull");
    const [entry] = await tx
      .insert(catalogueImages)
      .values({ itemType: kind, itemId, imageId, uploaderId, createdAt: at })
      .returning({ id: catalogueImages.id });
    if (!current) await setMainTx(tx, kind, itemId, imageId);
    return entry!.id;
  });
}

export async function offer(
  kind: GalleryKind,
  itemId: number,
  imageId: string,
  uploaderId: number | null = null,
  at = now()
): Promise<boolean> {
  try {
    await add(kind, itemId, imageId, uploaderId, at);
    return true;
  } catch (e) {
    if (e instanceof HttpError && e.key === "galleryFull") return false;
    throw e;
  }
}

export async function vote(
  userId: number,
  entryId: number,
  value: GalleryVote
): Promise<{ kind: GalleryKind; itemId: number; main: string | null }> {
  return transact(async (tx) => {
    const [entry] = await tx
      .select({ itemType: catalogueImages.itemType, itemId: catalogueImages.itemId })
      .from(catalogueImages)
      .where(eq(catalogueImages.id, entryId))
      .limit(1);
    if (!entry || (entry.itemType !== "artist" && entry.itemType !== "album")) missing("imageNotFound");
    const kind: GalleryKind = entry.itemType === "artist" ? "artist" : "album";
    if ((await lockItem(tx, kind, entry.itemId)) === undefined) missing("itemNotFound");
    if (value === 0) {
      await tx
        .delete(catalogueImageVotes)
        .where(and(eq(catalogueImageVotes.entryId, entryId), eq(catalogueImageVotes.userId, userId)));
    } else {
      await tx
        .insert(catalogueImageVotes)
        .values({ entryId, userId, value, createdAt: now() })
        .onConflictDoUpdate({
          target: [catalogueImageVotes.entryId, catalogueImageVotes.userId],
          set: { value, createdAt: now() },
        });
    }
    return { kind, itemId: entry.itemId, main: await syncMainTx(tx, kind, entry.itemId) };
  });
}

export async function remove(
  viewer: Viewer,
  actor: Viewer,
  entryId: number
): Promise<{ kind: GalleryKind; itemId: number; main: string | null }> {
  return transact(async (tx) => {
    const [entry] = await tx
      .select({
        itemType: catalogueImages.itemType,
        itemId: catalogueImages.itemId,
        imageId: catalogueImages.imageId,
        uploaderId: catalogueImages.uploaderId,
      })
      .from(catalogueImages)
      .where(eq(catalogueImages.id, entryId))
      .limit(1);
    if (!entry || (entry.itemType !== "artist" && entry.itemType !== "album")) missing("imageNotFound");
    const staff = isStaff(viewer);
    if (entry.uploaderId !== viewer.id && !staff) fail(403, "notYourImage");
    const kind: GalleryKind = entry.itemType === "artist" ? "artist" : "album";
    if ((await lockItem(tx, kind, entry.itemId)) === undefined) missing("itemNotFound");
    const name = await itemName(tx, kind, entry.itemId);
    await tx.delete(catalogueImages).where(eq(catalogueImages.id, entryId));
    const main = await syncMainTx(tx, kind, entry.itemId);
    if (staff) {
      await auditTx(tx, actor, {
        action: "image.remove",
        targetType: kind,
        targetId: entry.itemId,
        label: `Image for ${name}`,
        data: { entryId, imageId: entry.imageId, uploaderId: entry.uploaderId },
      });
    }
    return { kind, itemId: entry.itemId, main };
  });
}

export async function moveEntriesTx(tx: Tx, kind: GalleryKind, pairs: SQL): Promise<void> {
  const duplicates = await tx.execute<{ source: number; target: number }>(sql`
    SELECT s.id AS source, d.id AS target
    FROM ${pairs}
    JOIN ${catalogueImages} s ON s.item_type = ${kind} AND s.item_id = move.source
    JOIN ${catalogueImages} d ON d.item_type = s.item_type AND d.item_id = move.target AND d.image_id = s.image_id
  `);
  if (duplicates.length) {
    const entries = movePairs(duplicates);
    await moveRefsTx(tx, entries, catalogueImageVotes.entryId, undefined, [catalogueImageVotes.userId]);
    await moveRefsTx(tx, entries, shouts.targetId, sql`ref.target_type = 'image'`);
    await tx.execute(sql`DELETE FROM ${catalogueImages} e USING ${entries} WHERE e.id = move.source`);
  }
  await moveRefsTx(tx, pairs, catalogueImages.itemId, sql`ref.item_type = ${kind}`);
}

export async function syncAlbumMainsTx(tx: Tx, pairs: SQL): Promise<void> {
  await tx.execute(sql`
    UPDATE ${albums} a SET image_id = chosen.image_id
    FROM ${pairs}
    JOIN ${albums} d ON d.id = move.target
    LEFT JOIN LATERAL (
      SELECT e.image_id
      FROM ${catalogueImages} e
      LEFT JOIN ${catalogueImageVotes} v ON v.entry_id = e.id
      WHERE e.item_type = 'album' AND e.item_id = d.id
      GROUP BY e.id
      ORDER BY COALESCE(SUM(v.value), 0) DESC, (e.image_id = d.image_id) DESC, e.created_at, e.id
      LIMIT 1
    ) chosen ON true
    WHERE a.id = d.id AND a.image_id IS DISTINCT FROM chosen.image_id
  `);
}
