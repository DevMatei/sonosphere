// sonosp.here/<username>, sonosp.here/discord, sonosp.here/u/<base-36 user id> and sonosp.here/<a|r|t>/<base-36 id>; Caddy sends that
// host's paths here.
import { and, eq, inArray, sql } from "drizzle-orm";
import { db } from "../db/client";
import { albums, artists, catalogueMoves, tracks, users } from "../db/schema";
import { Router } from "../http";
import { SITE_URL } from "../mail";
import { first } from "../util";
import { albumUrl, artistUrl, SHORT_KINDS, SHORT_PAGES, trackUrl, userUrl } from "../../shared/paths";

export const router = new Router();

const go = (path: string, cacheControl = "no-store") =>
  new Response(null, { status: 302, headers: { Location: `${SITE_URL}${path}`, "Cache-Control": cacheControl } });

type Kind = (typeof SHORT_KINDS)[keyof typeof SHORT_KINDS];

const moveTarget = (kind: Kind, id: number) =>
  db
    .select({ to: catalogueMoves.toId })
    .from(catalogueMoves)
    .where(and(eq(catalogueMoves.kind, kind), eq(catalogueMoves.fromId, id)));

/** Where a merged-away artist, album or track went, or the same id. */
export async function currentId(kind: Kind, id: number) {
  const moved = await first(moveTarget(kind, id));
  return moved?.to ?? id;
}

export async function currentIds(kind: Kind, ids: number[]) {
  const resolved = new Map(ids.map((id) => [id, id]));
  if (!resolved.size) return resolved;
  const moves = await db
    .select({ from: catalogueMoves.fromId, to: catalogueMoves.toId })
    .from(catalogueMoves)
    .where(and(eq(catalogueMoves.kind, kind), inArray(catalogueMoves.fromId, [...resolved.keys()])));
  for (const { from, to } of moves) resolved.set(from, to);
  return resolved;
}

async function pathOf(kind: Kind, id: number) {
  const resolvedId = sql<number>`coalesce(${moveTarget(kind, id)}, ${id})`;
  if (kind === "artist") {
    const a = await first(db.select({ name: artists.name }).from(artists).where(eq(artists.id, resolvedId)));
    return a && artistUrl(a.name);
  }
  const t = kind === "album" ? albums : tracks;
  const row = await first(
    db
      .select({ title: t.title, artist: artists.name })
      .from(t)
      .innerJoin(artists, eq(artists.id, t.artistId))
      .where(eq(t.id, resolvedId))
  );
  if (!row) return null;
  return kind === "album" ? albumUrl(row.artist, row.title) : trackUrl(row.artist, row.title);
}

router.get("/api/short/:name", (c) => {
  const name = c.params[0]!;
  const page = Object.hasOwn(SHORT_PAGES, name.toLowerCase()) && SHORT_PAGES[name.toLowerCase()];
  return page ? Response.redirect(page, 302) : go(userUrl(name));
});

router.get("/api/short/u/:code", async (c) => {
  const code = c.params[0]!;
  const id = /^[0-9a-z]{1,6}$/.test(code) ? parseInt(code, 36) : 0;
  const u =
    id && id <= 2 ** 31 - 1
      ? await first(
          db
            .select({ username: users.username })
            .from(users)
            .where(and(eq(users.id, id), eq(users.banned, false)))
        )
      : null;
  return go(u ? userUrl(u.username) : `/u/${code}`);
});

// an unknown link lands on the site's not-found page
router.get("/api/short/:kind/:code", async (c) => {
  const [letter, code] = c.params as [string, string];
  const id = /^[0-9a-z]{1,6}$/.test(code) ? parseInt(code, 36) : 0;
  const fallback = `/${letter}/${code}`;
  if (!Object.hasOwn(SHORT_KINDS, letter) || !id || id > 2 ** 31 - 1) return go(fallback);
  const kind = SHORT_KINDS[letter as keyof typeof SHORT_KINDS];
  const path = await pathOf(kind, id);
  return path ? go(path, "public, max-age=60") : go(fallback);
});
