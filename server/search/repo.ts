import { withLoved as withTrackLove } from "../listening/loved";
import { and, desc, eq, inArray, or, sql, type SQL } from "drizzle-orm";
import { trackImage } from "../catalog/art";
import { db } from "../db/client";
import { matches } from "../db/dialect";
import { albums, artists, tags, tracks, users } from "../db/schema";
import { playcounts, publicCols } from "../users/repo";
import { withCosmetics } from "../users/appearance";
import { like } from "../util";
import type { FoundAlbum, FoundArtist, FoundTrack, FoundUser } from "../../shared/search";
import type { TagCount } from "../../shared/tags";

// `term` is already normalised.
type Query = { term: string; limit: number; offset: number };

export type CatalogKind = "artists" | "albums" | "tracks";
export type CatalogTrack = Omit<FoundTrack, "loved">;
export type CatalogRows = {
  artists: FoundArtist[];
  albums: FoundAlbum[];
  tracks: CatalogTrack[];
};

const empty = (): CatalogRows => ({ artists: [], albums: [], tracks: [] });

function searchPattern(term: string): string {
  const escaped = like(term);
  return Array.from(term).length < 3 ? escaped.slice(1) : escaped;
}

// rows found by the search index, in its order
const inOrder = <T extends { id: number }>(ids: number[], rows: T[]) => {
  const at = new Map(rows.map((r) => [r.id, r]));
  return ids.flatMap((id) => at.get(id) ?? []);
};

type Row = {
  kind: CatalogKind;
  id: number;
  title: string;
  artist: string | null;
  album: string | null;
  image: string | null;
  listeners: number;
  duration: number | null;
  playcount: number | null;
};

function catalogBranch(kind: CatalogKind, term: string, where: SQL, tail: SQL): SQL {
  if (kind === "artists")
    return sql`(SELECT 'artists' AS kind, ${artists.id} AS id, ${artists.name} AS title,
      NULL::text AS artist, NULL::text AS album, ${artists.imageId} AS image,
      (${artists.localListeners} + ${artists.baseListeners})::bigint AS listeners,
      NULL::integer AS duration, NULL::bigint AS playcount,
      (${artists.nameNorm} = ${term})::int AS exact, similarity(${artists.nameNorm}, ${term})::float8 AS sim
      FROM ${artists} WHERE ${where} ${tail})`;
  if (kind === "albums")
    return sql`(SELECT 'albums' AS kind, ${albums.id} AS id, ${albums.title} AS title,
      ${artists.name} AS artist, NULL::text AS album, ${albums.imageId} AS image,
      (${albums.baseListeners} + ${albums.localListeners})::bigint AS listeners,
      NULL::integer AS duration, NULL::bigint AS playcount,
      (${albums.titleNorm} = ${term})::int AS exact, 0::float8 AS sim
      FROM ${albums} JOIN ${artists} ON ${artists.id} = ${albums.artistId}
      WHERE ${where} ${tail})`;
  return sql`(SELECT 'tracks' AS kind, ${tracks.id} AS id, ${tracks.title} AS title,
    ${artists.name} AS artist, ${albums.title} AS album, ${trackImage()} AS image,
    (${tracks.baseListeners} + ${tracks.localListeners})::bigint AS listeners,
    ${tracks.duration} AS duration, (${tracks.basePlaycount} + ${tracks.localPlaycount})::bigint AS playcount,
    (${tracks.titleNorm} = ${term})::int AS exact, 0::float8 AS sim
    FROM ${tracks} JOIN ${artists} ON ${artists.id} = ${tracks.artistId}
    LEFT JOIN ${albums} ON ${albums.id} = ${tracks.albumId} WHERE ${where} ${tail})`;
}

function matching(kind: CatalogKind, pattern: string): SQL {
  if (kind === "artists") return matches(artists.nameNorm, pattern);
  if (kind === "albums") return matches(albums.titleNorm, pattern);
  return matches(tracks.titleNorm, pattern);
}

function idColumn(kind: CatalogKind) {
  if (kind === "artists") return artists.id;
  if (kind === "albums") return albums.id;
  return tracks.id;
}

function toCatalog(rows: readonly Row[]): CatalogRows {
  const out = empty();
  for (const row of rows) {
    if (row.kind === "artists")
      out.artists.push({ id: row.id, name: row.title, image: row.image, listeners: row.listeners });
    else if (row.kind === "albums")
      out.albums.push({
        id: row.id,
        title: row.title,
        image: row.image,
        artist: row.artist ?? "",
        listeners: row.listeners,
      });
    else
      out.tracks.push({
        id: row.id,
        title: row.title,
        duration: row.duration ?? 0,
        artist: row.artist ?? "",
        album: row.album,
        image: row.image,
        listeners: row.listeners,
        playcount: row.playcount ?? 0,
      });
  }
  return out;
}

/** Every wanted kind searched in one round trip; each branch keeps its own ranking and paging. */
export async function searchCatalogRows(kinds: readonly CatalogKind[], q: Query): Promise<CatalogRows> {
  if (!kinds.length) return empty();
  const pattern = searchPattern(q.term);
  const tail = sql`ORDER BY exact DESC, sim DESC, listeners DESC, id LIMIT ${q.limit} OFFSET ${q.offset}`;
  const branches = kinds.map(
    (kind, i) =>
      sql`SELECT * FROM ${catalogBranch(kind, q.term, matching(kind, pattern), tail)} AS ${sql.identifier(`branch_${i}`)}`
  );
  const rows = await db.execute<Row>(sql`SELECT * FROM (${sql.join(branches, sql` UNION ALL `)}) AS hits
    ORDER BY kind, exact DESC, sim DESC, listeners DESC, id`);
  return toCatalog(rows);
}

/** Every wanted kind's rows for the ids the search index picked, in one round trip. */
export async function catalogRowsByIds(ids: Partial<Record<CatalogKind, number[]>>): Promise<CatalogRows> {
  const branches: SQL[] = [];
  for (const kind of ["artists", "albums", "tracks"] as const) {
    const list = ids[kind];
    if (!list?.length) continue;
    branches.push(catalogBranch(kind, "", inArray(idColumn(kind), list), sql``));
  }
  if (!branches.length) return empty();
  const rows = await db.execute<Row>(sql`${sql.join(branches, sql` UNION ALL `)}`);
  const found = toCatalog(rows);
  return {
    artists: inOrder(ids.artists ?? [], found.artists),
    albums: inOrder(ids.albums ?? [], found.albums),
    tracks: inOrder(ids.tracks ?? [], found.tracks),
  };
}

export const withLoved = (page: CatalogTrack[], viewerId?: number): Promise<FoundTrack[]> =>
  withTrackLove(page, viewerId, "id");

export function searchTags({ term, limit, offset }: Query): Promise<TagCount[]> {
  return db
    .select({ name: tags.name, count: tags.useCount })
    .from(tags)
    .where(matches(tags.nameNorm, searchPattern(term)))
    .orderBy(desc(tags.useCount), tags.id)
    .limit(limit)
    .offset(offset);
}

const SEARCH_PLAYCOUNT_TTL = 30_000;
const SEARCH_PLAYCOUNT_LIMIT = 2048;
const searchPlaycounts = new Map<number, { count: number; expires: number }>();

export async function searchUsers({ term, limit, offset }: Query): Promise<{ users: FoundUser[]; more: boolean }> {
  const realname = sql`lower(${users.realname})`;
  const pattern = searchPattern(term);
  const named = or(matches(users.usernameNorm, pattern), matches(realname, pattern));
  const exact = or(eq(users.usernameNorm, term), eq(realname, term));
  const rows = await db
    .select({ ...publicCols, privateListening: users.privateListening })
    .from(users)
    .where(and(named, eq(users.banned, false)))
    .orderBy(desc(sql`coalesce(${exact}, false)`), users.id)
    .limit(limit + 1)
    .offset(offset);

  const page = rows.slice(0, limit);
  const counts = new Map<number, number>();
  const missing: number[] = [];
  const at = Date.now();
  for (const row of page) {
    if (row.privateListening) continue;
    const cached = searchPlaycounts.get(row.id);
    if (cached && cached.expires > at) counts.set(row.id, cached.count);
    else missing.push(row.id);
  }
  if (missing.length) {
    const fresh = await playcounts(missing);
    for (const id of missing) {
      const count = fresh.get(id) ?? 0;
      counts.set(id, count);
      searchPlaycounts.delete(id);
      searchPlaycounts.set(id, { count, expires: at + SEARCH_PLAYCOUNT_TTL });
    }
    while (searchPlaycounts.size > SEARCH_PLAYCOUNT_LIMIT) {
      searchPlaycounts.delete(searchPlaycounts.keys().next().value!);
    }
  }
  const found = await withCosmetics(
    page.map(({ privateListening, ...row }) => ({ ...row, playcount: counts.get(row.id) ?? 0 }))
  );
  return { users: found, more: rows.length > limit };
}
