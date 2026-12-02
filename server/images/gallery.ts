import { and, desc, eq, sql, type SQL } from "drizzle-orm";
import { movePairs, moveRefsTx } from "../catalog/moves";
import { db, transact, type Conn, type Tx } from "../db/client";
import { albums, artists, catalogueImages, catalogueImageVotes, images, shouts, users } from "../db/schema";
import { HttpError, bad, fail, missing, type Viewer } from "../http";
import { auditTx } from "../site/audit";
import { allows } from "../../shared/access";
import { now } from "../util";
import { pickMain, type MainCandidate } from "./main";
import type { GalleryKind, GalleryList, GalleryVote } from "../../shared/images";

const MAX_IMAGES = 12;
const LIST_CACHE_TTL = 60_000;
const LIST_CACHE_LIMIT = 512;
const anonymousLists = new Map<string, { result: GalleryList; expiresAt: number }>();

async function candidateRows(conn: Conn, kind: GalleryKind, id: number): Promise<MainCandidate[]> {
  return conn
    .select({
      entryId: catalogueImages.id,
      imageId: catalogueImages.imageId,
      createdAt: catalogueImages.createdAt,
      score: catalogueImages.score,
    })
    .from(catalogueImages)
    .where(and(eq(catalogueImages.itemType, kind), eq(catalogueImages.itemId, id)));
}

type LockedItem = { imageId: string | null; name: string };

async function lockItem(tx: Tx, kind: GalleryKind, id: number): Promise<LockedItem | undefined> {
  if (kind === "artist") {
    const [row] = await tx
      .select({ imageId: artists.imageId, name: artists.name })
      .from(artists)
      .where(eq(artists.id, id))
      .for("no key update");
    return row;
  }
  const [row] = await tx
    .select({ imageId: albums.imageId, name: albums.title })
    .from(albums)
    .where(eq(albums.id, id))
    .for("no key update");
  return row;
}

async function setMainTx(tx: Tx, kind: GalleryKind, id: number, imageId: string | null): Promise<void> {
  if (kind === "artist") await tx.update(artists).set({ imageId }).where(eq(artists.id, id));
  else await tx.update(albums).set({ imageId }).where(eq(albums.id, id));
}

async function syncMainLockedTx(tx: Tx, kind: GalleryKind, id: number, current: string | null): Promise<string | null> {
  const chosen = pickMain(await candidateRows(tx, kind, id), current);
  const imageId = chosen?.imageId ?? null;
  if (imageId !== current) await setMainTx(tx, kind, id, imageId);
  return imageId;
}

export async function syncMainTx(tx: Tx, kind: GalleryKind, id: number): Promise<string | null> {
  const locked = await lockItem(tx, kind, id);
  if (!locked) return null;
  return syncMainLockedTx(tx, kind, id, locked.imageId);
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
  const viewerVote = viewerId === null ? sql<number>`0` : sql<number>`COALESCE(${catalogueImageVotes.value}, 0)`;
  const query = db
    .select({
      id: catalogueImages.id,
      image: catalogueImages.imageId,
      width: images.width,
      height: images.height,
      resized: sql<boolean>`${images.key} IS NOT NULL`,
      mine: viewerVote,
      main: isMain,
      uploaderId: catalogueImages.uploaderId,
      uploader: users.username,
      createdAt: catalogueImages.createdAt,
      score: catalogueImages.score,
      up: catalogueImages.up,
      down: catalogueImages.down,
    })
    .from(catalogueImages)
    .innerJoin(images, eq(images.id, catalogueImages.imageId))
    .leftJoin(users, eq(users.id, catalogueImages.uploaderId))
    .$dynamic();
  if (viewerId !== null) {
    query.leftJoin(
      catalogueImageVotes,
      and(eq(catalogueImageVotes.entryId, catalogueImages.id), eq(catalogueImageVotes.userId, viewerId))
    );
  }
  const entries = await query
    .where(and(eq(catalogueImages.itemType, kind), eq(catalogueImages.itemId, itemId)))
    .orderBy(desc(isMain), desc(catalogueImages.score), catalogueImages.createdAt, catalogueImages.id);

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
    if (!current) return missing("itemNotFound");
    const [existing] = await tx
      .select({
        id: sql<number | null>`MAX(${catalogueImages.id}) FILTER (WHERE ${catalogueImages.imageId} = ${imageId})`,
        count: sql<number>`COUNT(*)::int`,
      })
      .from(catalogueImages)
      .where(and(eq(catalogueImages.itemType, kind), eq(catalogueImages.itemId, itemId)));
    if (existing?.id != null) return existing.id;
    if ((existing?.count ?? 0) >= MAX_IMAGES) bad("galleryFull");
    const [entry] = await tx
      .insert(catalogueImages)
      .values({ itemType: kind, itemId, imageId, uploaderId, createdAt: at })
      .returning({ id: catalogueImages.id });
    if (uploaderId !== null) {
      await tx.insert(catalogueImageVotes).values({ entryId: entry!.id, userId: uploaderId, value: 1, createdAt: at });
    }
    await syncMainLockedTx(tx, kind, itemId, current.imageId);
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
    const locked = await lockItem(tx, kind, entry.itemId);
    if (!locked) return missing("itemNotFound");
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
    return { kind, itemId: entry.itemId, main: await syncMainLockedTx(tx, kind, entry.itemId, locked.imageId) };
  });
}

export async function dropEntryTx(
  tx: Tx,
  kind: GalleryKind,
  itemId: number,
  entryId: number
): Promise<{ name: string; main: string | null } | null> {
  const locked = await lockItem(tx, kind, itemId);
  if (!locked) return null;
  await tx.delete(catalogueImages).where(eq(catalogueImages.id, entryId));
  return { name: locked.name, main: await syncMainLockedTx(tx, kind, itemId, locked.imageId) };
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
    const staff = allows(viewer, "content.manage");
    if (entry.uploaderId !== viewer.id && !staff) fail(403, "notYourImage");
    const kind: GalleryKind = entry.itemType === "artist" ? "artist" : "album";
    const dropped = (await dropEntryTx(tx, kind, entry.itemId, entryId)) ?? missing("itemNotFound");
    const { name, main } = dropped;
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
