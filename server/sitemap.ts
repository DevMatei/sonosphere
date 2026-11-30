import { and, asc, eq, gt, lte, sql, type SQL } from "drizzle-orm";
import { albumUrl, artistUrl, tagUrl, trackUrl, userUrl } from "../shared/paths";
import { db } from "./db/client";
import { albums, artists, events, journals, playlists, tags, tracks, users } from "./db/schema";
import { absolute, escape, landing } from "./seo";

const size = 5000;
const visible = and(eq(users.suspended, false), eq(users.banned, false));
const publicUser = and(eq(users.hideRecent, false), eq(users.privateListening, false), visible);
const sources = {
  artists: {
    table: artists,
    paths: (where: SQL) =>
      db
        .select({ name: artists.name })
        .from(artists)
        .where(where)
        .orderBy(asc(artists.id))
        .then((rows) => rows.map((row) => artistUrl(row.name))),
  },
  albums: {
    table: albums,
    paths: (where: SQL) =>
      db
        .select({ artist: artists.name, title: albums.title })
        .from(albums)
        .innerJoin(artists, eq(albums.artistId, artists.id))
        .where(where)
        .orderBy(asc(albums.id))
        .then((rows) => rows.map((row) => albumUrl(row.artist, row.title))),
  },
  tracks: {
    table: tracks,
    paths: (where: SQL) =>
      db
        .select({ artist: artists.name, title: tracks.title })
        .from(tracks)
        .innerJoin(artists, eq(tracks.artistId, artists.id))
        .where(where)
        .orderBy(asc(tracks.id))
        .then((rows) => rows.map((row) => trackUrl(row.artist, row.title))),
  },
  tags: {
    table: tags,
    paths: (where: SQL) =>
      db
        .select({ name: tags.name })
        .from(tags)
        .where(where)
        .orderBy(asc(tags.id))
        .then((rows) => rows.map((row) => tagUrl(row.name))),
  },
  events: {
    table: events,
    paths: (where: SQL) =>
      db
        .select({ id: events.id })
        .from(events)
        .where(where)
        .orderBy(asc(events.id))
        .then((rows) => rows.map((row) => `/event/${row.id}`)),
  },
  playlists: {
    table: playlists,
    paths: (where: SQL) =>
      db
        .select({ id: playlists.id })
        .from(playlists)
        .innerJoin(users, eq(playlists.userId, users.id))
        .where(and(where, publicUser))
        .orderBy(asc(playlists.id))
        .then((rows) => rows.map((row) => `/playlist/${row.id}`)),
  },
  listeners: {
    table: users,
    paths: (where: SQL) =>
      db
        .select({ name: users.username })
        .from(users)
        .where(and(where, publicUser))
        .orderBy(asc(users.id))
        .then((rows) => rows.map((row) => userUrl(row.name))),
  },
  journals: {
    table: journals,
    paths: (where: SQL) =>
      db
        .select({ id: journals.id, name: users.username })
        .from(journals)
        .innerJoin(users, eq(journals.userId, users.id))
        .where(and(where, visible))
        .orderBy(asc(journals.id))
        .then((rows) => rows.map((row) => `${userUrl(row.name)}/journal/${row.id}`)),
  },
};

const kinds = Object.keys(sources) as (keyof typeof sources)[];

const xml = (root: "urlset" | "sitemapindex", entry: "url" | "sitemap", paths: string[]) =>
  `<?xml version="1.0" encoding="UTF-8"?>\n<${root} xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">\n${[...new Set(paths)].map((path) => `<${entry}><loc>${escape(absolute(path))}</loc></${entry}>`).join("\n")}\n</${root}>`;

const xmlResponse = (body: string) =>
  new Response(body, {
    headers: { "Content-Type": "application/xml; charset=utf-8", "Cache-Control": "public, max-age=900" },
  });

const cacheTtl = 15 * 60 * 1000;
const pageCache = new Map<string, { expiresAt: number; body: Promise<string> }>();

const cachedPage = (key: string, build: () => Promise<string>) => {
  const hit = pageCache.get(key);
  if (hit && Date.now() < hit.expiresAt) return hit.body;
  const body = build().catch((error) => {
    pageCache.delete(key);
    throw error;
  });
  pageCache.set(key, { expiresAt: Date.now() + cacheTtl, body });
  return body;
};

const filename = (kind: string, page: number) => `/sitemaps/${kind}-${page}.xml`;
const sitemapFile = /^\/sitemaps\/([a-z]+)-(\d{1,6})\.xml$/;
const pagesSitemap = xml("urlset", "url", Object.keys(landing));
const robots = `User-agent: *\nAllow: /\nSitemap: ${absolute("/sitemap.xml")}\n`;

async function indexPaths() {
  const buckets = kinds.map((kind, index) => {
    const { table } = sources[kind];
    const cte = sql.raw(`buckets_${index}`);
    // Seek to the first ID past each bucket, skipping gaps without scanning the bucket's rows.
    return {
      cte,
      definition: sql`
        ${cte}(page) AS (
          (SELECT (${table.id} - 1) / ${size}::int FROM ${table}
           WHERE ${table.id} > 0 ORDER BY ${table.id} LIMIT 1)
          UNION ALL
          SELECT next.page FROM ${cte}
          CROSS JOIN LATERAL (
            SELECT (${table.id} - 1) / ${size}::int AS page FROM ${table}
            WHERE ${table.id} > (${cte}.page + 1)::bigint * ${size}::int
            ORDER BY ${table.id} LIMIT 1
          ) AS next
        )
      `,
    };
  });
  const rows = await db.execute<{ kind: number; page: number }>(sql`
    WITH RECURSIVE ${sql.join(
      buckets.map(({ definition }) => definition),
      sql`, `
    )}
    ${sql.join(
      buckets.map(({ cte }, index) => sql`SELECT ${index}::int AS kind, page FROM ${cte}`),
      sql` UNION ALL `
    )}
    ORDER BY kind, page
  `);
  return ["/sitemaps/pages.xml", ...rows.map(({ kind, page }) => filename(kinds[kind]!, page))];
}

let index: Promise<string> | undefined;
let indexExpiresAt = 0;

export const crawlerRoutes = {
  "/robots.txt": () =>
    new Response(robots, {
      headers: { "Content-Type": "text/plain; charset=utf-8", "Cache-Control": "public, max-age=3600" },
    }),
  "/sitemap.xml": async () => {
    if (!index || Date.now() >= indexExpiresAt) {
      indexExpiresAt = Infinity;
      index = indexPaths()
        .then((paths) => {
          indexExpiresAt = Date.now() + 3 * 60 * 60 * 1000;
          return xml("sitemapindex", "sitemap", paths);
        })
        .catch((error) => {
          index = undefined;
          throw error;
        });
    }
    return xmlResponse(await index);
  },
  "/sitemaps/pages.xml": () => xmlResponse(pagesSitemap),
  "/sitemaps/*": async (req: Request) => {
    const [, kind, page] = sitemapFile.exec(new URL(req.url).pathname) ?? [];
    if (!kind || !Object.hasOwn(sources, kind)) return new Response("Not found", { status: 404 });
    const { table, paths } = sources[kind as keyof typeof sources];
    const first = Number(page) * size;
    if (first >= 2147483647) return new Response("Not found", { status: 404 });
    const body = await cachedPage(`${kind}-${page}`, async () => {
      const urls = await paths(and(gt(table.id, first), lte(table.id, Math.min(first + size, 2147483647)))!);
      return xml("urlset", "url", urls);
    });
    return xmlResponse(body);
  },
};
