import { and, eq, inArray } from "drizzle-orm";
import { db, type Conn, type Tx } from "../db/client";
import {
  albums,
  artists,
  catalogueImages,
  events,
  journals,
  obsessions,
  playlists,
  reports,
  shouts,
  tags,
  tracks,
  users,
  wikis,
} from "../db/schema";
import { reportedMessageTx, reportedMessagesTx, softDeleteTx, type Removed } from "../dm/repo";
import {
  reportedMessageTx as reportedGroupMessageTx,
  reportedMessagesTx as reportedGroupMessagesTx,
  softDeleteTx as softDeleteGroupTx,
  type GroupRemoved,
} from "../dm/groups.repo";
import { dropJournalTx } from "../journals/repo";
import { deleteEventTx } from "../events/repo";
import { deleteShoutTx } from "../shouts/delete";
import { dropEntryTx } from "../images/gallery";
import { parseObject } from "../site/repo";
import { now } from "../util";
import type { PageRef } from "../../shared/admin";
import { storedProfileLinks } from "../../shared/profile-links";

const text = (v: unknown): string | undefined => (typeof v === "string" ? v : undefined);

// What a report recorded about its target when it was filed, for when the target is gone.
// reports filed before snapshots kept the whole text hold only its first 2,000 characters
type Snapshot = {
  text?: string;
  whole: boolean;
  where?: string;
  author?: string;
  duplicateId?: number;
  duplicateName?: string;
};

export function snapshotOf(json: string | null): Snapshot {
  const s = parseObject(json);
  return {
    text: text(s.text),
    whole: s.whole === true,
    where: text(s.where),
    author: text(s.author),
    duplicateId: Number.isSafeInteger(s.duplicateId) ? (s.duplicateId as number) : undefined,
    duplicateName: text(s.duplicateName),
  };
}

const urlPart = (s: string) =>
  encodeURIComponent(s.replace(/[%+]/g, (x) => encodeURIComponent(x))).replace(/%20/g, "+");

async function pageOfTx(conn: Conn, type: string, id: number): Promise<PageRef | null> {
  if (type === "user") {
    const [u] = await conn.select({ username: users.username }).from(users).where(eq(users.id, id));
    return u ? { label: `${u.username}'s profile`, link: `/user/${encodeURIComponent(u.username)}` } : null;
  }
  if (type === "artist") {
    const [a] = await conn.select({ name: artists.name }).from(artists).where(eq(artists.id, id));
    return a ? { label: a.name, link: `/music/${urlPart(a.name)}` } : null;
  }
  if (type === "album") {
    const [a] = await conn
      .select({ title: albums.title, name: artists.name })
      .from(albums)
      .innerJoin(artists, eq(artists.id, albums.artistId))
      .where(eq(albums.id, id));
    return a ? { label: `${a.title} by ${a.name}`, link: `/music/${urlPart(a.name)}/${urlPart(a.title)}` } : null;
  }
  if (type === "track") {
    const [t] = await conn
      .select({ title: tracks.title, name: artists.name })
      .from(tracks)
      .innerJoin(artists, eq(artists.id, tracks.artistId))
      .where(eq(tracks.id, id));
    return t ? { label: `${t.title} by ${t.name}`, link: `/music/${urlPart(t.name)}/_/${urlPart(t.title)}` } : null;
  }
  if (type === "tag") {
    const [g] = await conn.select({ name: tags.name }).from(tags).where(eq(tags.id, id));
    return g ? { label: `the ${g.name} tag`, link: `/tag/${urlPart(g.name)}` } : null;
  }
  if (type === "event") {
    const [e] = await conn.select({ title: events.title }).from(events).where(eq(events.id, id));
    return e ? { label: e.title, link: `/event/${id}` } : null;
  }
  if (type === "playlist") {
    const [p] = await conn.select({ title: playlists.title }).from(playlists).where(eq(playlists.id, id));
    return p ? { label: `“${p.title}”`, link: `/playlist/${id}` } : null;
  }
  if (type === "journal") {
    const [j] = await conn
      .select({ title: journals.title, username: users.username })
      .from(journals)
      .innerJoin(users, eq(users.id, journals.userId))
      .where(eq(journals.id, id));
    return j ? { label: `“${j.title}”`, link: `/user/${encodeURIComponent(j.username)}/journal/${id}` } : null;
  }
  if (type === "image") {
    const [g] = await conn
      .select({ itemType: catalogueImages.itemType, itemId: catalogueImages.itemId, imageId: catalogueImages.imageId })
      .from(catalogueImages)
      .where(eq(catalogueImages.id, id));
    const page = g && (await pageOfTx(conn, g.itemType, g.itemId));
    return page ? { label: `a picture of ${page.label}`, link: `${page.link}/+images/${g.imageId}` } : null;
  }
  return null;
}

type PageTarget = { type: string; id: number };

export async function pagesOf(targets: PageTarget[], conn: Conn = db): Promise<Map<string, PageRef>> {
  const out = new Map<string, PageRef>();
  const grouped = new Map<string, Set<number>>();
  for (const { type, id } of targets) {
    if (type === "image") continue;
    const ids = grouped.get(type) ?? new Set<number>();
    ids.add(id);
    grouped.set(type, ids);
  }
  const key = (type: string, id: number) => `${type}:${id}`;
  for (const [type, ids] of grouped) {
    const list = [...ids];
    if (type === "user") {
      for (const u of await conn
        .select({ id: users.id, name: users.username })
        .from(users)
        .where(inArray(users.id, list)))
        out.set(key(type, u.id), { label: `${u.name}'s profile`, link: `/user/${encodeURIComponent(u.name)}` });
    } else if (type === "artist") {
      for (const a of await conn
        .select({ id: artists.id, name: artists.name })
        .from(artists)
        .where(inArray(artists.id, list)))
        out.set(key(type, a.id), { label: a.name, link: `/music/${urlPart(a.name)}` });
    } else if (type === "album") {
      for (const a of await conn
        .select({ id: albums.id, title: albums.title, name: artists.name })
        .from(albums)
        .innerJoin(artists, eq(artists.id, albums.artistId))
        .where(inArray(albums.id, list)))
        out.set(key(type, a.id), {
          label: `${a.title} by ${a.name}`,
          link: `/music/${urlPart(a.name)}/${urlPart(a.title)}`,
        });
    } else if (type === "track") {
      for (const t of await conn
        .select({ id: tracks.id, title: tracks.title, name: artists.name })
        .from(tracks)
        .innerJoin(artists, eq(artists.id, tracks.artistId))
        .where(inArray(tracks.id, list)))
        out.set(key(type, t.id), {
          label: `${t.title} by ${t.name}`,
          link: `/music/${urlPart(t.name)}/_/${urlPart(t.title)}`,
        });
    } else if (type === "tag") {
      for (const g of await conn.select({ id: tags.id, name: tags.name }).from(tags).where(inArray(tags.id, list)))
        out.set(key(type, g.id), { label: `the ${g.name} tag`, link: `/tag/${urlPart(g.name)}` });
    } else if (type === "event") {
      for (const e of await conn
        .select({ id: events.id, title: events.title })
        .from(events)
        .where(inArray(events.id, list)))
        out.set(key(type, e.id), { label: e.title, link: `/event/${e.id}` });
    } else if (type === "playlist") {
      for (const p of await conn
        .select({ id: playlists.id, title: playlists.title })
        .from(playlists)
        .where(inArray(playlists.id, list)))
        out.set(key(type, p.id), { label: `“${p.title}”`, link: `/playlist/${p.id}` });
    } else if (type === "journal") {
      for (const j of await conn
        .select({ id: journals.id, title: journals.title, username: users.username })
        .from(journals)
        .innerJoin(users, eq(users.id, journals.userId))
        .where(inArray(journals.id, list)))
        out.set(key(type, j.id), {
          label: `“${j.title}”`,
          link: `/user/${encodeURIComponent(j.username)}/journal/${j.id}`,
        });
    }
  }
  await Promise.all(
    targets
      .filter(({ type }) => type === "image")
      .map(async ({ type, id }) => {
        const page = await pageOfTx(conn, type, id);
        if (page) out.set(key(type, id), page);
      })
  );
  return out;
}

export const pageOf = (type: string, id: number): Promise<PageRef | null> => pageOfTx(db, type, id);

// `participants` and `threadId` are set for a direct message.
type ReportTarget = {
  authorId: number | null;
  author: string | null;
  text: string;
  where: string;
  link: string | null;
  participants?: number[];
  threadId?: number;
};

export async function reportTargetTx(conn: Conn, type: string, id: number): Promise<ReportTarget | null> {
  if (type === "dm" || type === "group") {
    return type === "dm" ? reportedMessageTx(conn, id) : reportedGroupMessageTx(conn, id);
  }
  const [content] = await reportContents(conn, type, [id]);
  if (!content) return null;
  const { authorId, text, page, context } = content;
  const ref = page ? await pageOfTx(conn, page.type, page.id) : null;
  const [user] =
    authorId === null ? [] : await conn.select({ username: users.username }).from(users).where(eq(users.id, authorId));
  const author = user?.username ?? null;
  return { authorId, author, text, ...context(ref ?? undefined, author) };
}

export const reportTarget = (type: string, id: number): Promise<ReportTarget | null> => reportTargetTx(db, type, id);

type ReportContext = Pick<ReportTarget, "where" | "link">;
type ReportContent = Pick<ReportTarget, "authorId" | "text"> & {
  id: number;
  page?: PageTarget;
  context: (page: PageRef | undefined, author: string | null) => ReportContext;
};

async function reportContents(conn: Conn, type: string, ids: number[]): Promise<ReportContent[]> {
  switch (type) {
    case "shout": {
      const rows = await conn.select().from(shouts).where(inArray(shouts.id, ids));
      return rows
        .filter((s) => !s.deleted)
        .map((s) => ({
          id: s.id,
          authorId: s.authorId,
          text: s.body,
          page: { type: s.targetType, id: s.targetId },
          context: (page) => ({
            where: page ? `Shout on ${page.label}` : "Shout",
            link: page
              ? page.link + (s.targetType === "user" ? "/shoutbox" : s.targetType === "artist" ? "/+shoutbox" : "")
              : null,
          }),
        }));
    }
    case "wiki": {
      const rows = await conn.select().from(wikis).where(inArray(wikis.id, ids));
      return rows.map((w) => ({
        id: w.id,
        authorId: w.authorId,
        text: w.content,
        page: { type: w.itemType, id: w.itemId },
        context: (page) => ({
          where: `Wiki for ${page?.label ?? "a deleted page"}, version ${w.version}`,
          link: page ? `${page.link}/+wiki` : null,
        }),
      }));
    }
    case "journal": {
      const rows = await conn.select().from(journals).where(inArray(journals.id, ids));
      return rows.map((j) => ({
        id: j.id,
        authorId: j.userId,
        text: `${j.title}\n\n${j.body}`,
        context: (_page, author) => ({
          where: "Journal post",
          link: author ? `/user/${encodeURIComponent(author)}/journal/${j.id}` : null,
        }),
      }));
    }
    case "event": {
      const rows = await conn
        .select({ id: events.id, creatorId: events.creatorId, title: events.title, description: events.description })
        .from(events)
        .where(inArray(events.id, ids));
      return rows.map(({ id, creatorId, title, description }) => ({
        id,
        authorId: creatorId,
        text: `${title}\n\n${description}`,
        context: () => ({ where: "Event", link: `/event/${id}` }),
      }));
    }
    case "playlist": {
      const rows = await conn.select().from(playlists).where(inArray(playlists.id, ids));
      return rows.map((p) => ({
        id: p.id,
        authorId: p.userId,
        text: `${p.title}\n\n${p.description}`,
        context: () => ({ where: "Playlist", link: `/playlist/${p.id}` }),
      }));
    }
    case "obsession": {
      const rows = await conn
        .select({
          id: obsessions.id,
          userId: obsessions.userId,
          comment: obsessions.comment,
          title: tracks.title,
          artist: artists.name,
        })
        .from(obsessions)
        .innerJoin(tracks, eq(tracks.id, obsessions.trackId))
        .innerJoin(artists, eq(artists.id, tracks.artistId))
        .where(inArray(obsessions.id, ids));
      return rows.map((o) => ({
        id: o.id,
        authorId: o.userId,
        text: `${o.title} by ${o.artist}\n\n${o.comment}`,
        context: (_page, author) => ({
          where: "Earworm",
          link: author ? `/user/${encodeURIComponent(author)}/earworms` : null,
        }),
      }));
    }
    case "image": {
      const rows = await conn
        .select({
          id: catalogueImages.id,
          uploaderId: catalogueImages.uploaderId,
          imageId: catalogueImages.imageId,
          itemType: catalogueImages.itemType,
          itemId: catalogueImages.itemId,
        })
        .from(catalogueImages)
        .where(inArray(catalogueImages.id, ids));
      return rows.map((g) => ({
        id: g.id,
        authorId: g.uploaderId,
        // The image id lets staff see the picture after it is removed.
        text: g.imageId,
        page: { type: g.itemType, id: g.itemId },
        context: (page) => ({
          where: page ? `Image for ${page.label}` : "Image",
          link: page ? `${page.link}/+images/${g.imageId}` : null,
        }),
      }));
    }
    case "artist": {
      const rows = await conn
        .select({ id: artists.id, name: artists.name })
        .from(artists)
        .where(inArray(artists.id, ids));
      return rows.map((a) => ({
        id: a.id,
        authorId: null,
        text: a.name,
        context: () => ({ where: a.name, link: `/music/${urlPart(a.name)}` }),
      }));
    }
    case "user": {
      const rows = await conn
        .select({ id: users.id, realname: users.realname, about: users.about, profileLinks: users.profileLinks })
        .from(users)
        .where(inArray(users.id, ids));
      return rows.map((u) => {
        const links = storedProfileLinks(u.profileLinks).map((l) => (l.label ? `${l.label}: ${l.url}` : l.url));
        return {
          id: u.id,
          authorId: u.id,
          text: [u.realname, u.about, ...links].filter(Boolean).join("\n") || "(empty profile)",
          context: (_page, author) => ({
            where: "Profile",
            link: author ? `/user/${encodeURIComponent(author)}` : null,
          }),
        };
      });
    }
    default:
      return [];
  }
}

type TargetRef = { targetType: string; targetId: number };
export const reportTargetKey = ({ targetType, targetId }: TargetRef) => `${targetType}:${targetId}`;

export async function reportTargets(targets: Iterable<TargetRef>, conn: Conn = db) {
  const grouped = new Map<string, Set<number>>();
  for (const { targetType, targetId } of targets) {
    let ids = grouped.get(targetType);
    if (!ids) grouped.set(targetType, (ids = new Set()));
    ids.add(targetId);
  }
  const live = new Map<string, ReportTarget>();
  const contents = (
    await Promise.all(
      [...grouped].map(async ([targetType, keys]) => {
        const ids = [...keys];
        if (targetType === "dm" || targetType === "group") {
          const messages = await (targetType === "dm"
            ? reportedMessagesTx(conn, ids)
            : reportedGroupMessagesTx(conn, ids));
          for (const [targetId, message] of messages) live.set(reportTargetKey({ targetType, targetId }), message);
          return [];
        }
        return (await reportContents(conn, targetType, ids)).map((row) => ({ ...row, targetType }));
      })
    )
  ).flat();
  const ids = [
    ...new Set([...contents, ...live.values()].flatMap(({ authorId }) => (authorId === null ? [] : [authorId]))),
  ];
  const [people, pages] = await Promise.all([
    ids.length ? conn.select().from(users).where(inArray(users.id, ids)) : [],
    pagesOf(
      contents.flatMap(({ page }) => (page ? [page] : [])),
      conn
    ),
  ]);
  const authors = new Map(people.map((u) => [u.id, u]));
  for (const { id, targetType, authorId, text, page, context } of contents) {
    const author = authorId === null ? null : (authors.get(authorId)?.username ?? null);
    const ref = page ? pages.get(`${page.type}:${page.id}`) : undefined;
    live.set(reportTargetKey({ targetType, targetId: id }), { authorId, author, text, ...context(ref, author) });
  }
  return { live, authors };
}

// For a direct message it hides rather than deletes, and returns who to tell: pass that to
// `announceRemoved` from server/dm/service.ts after commit.
export async function removeContentTx(
  tx: Tx,
  type: string,
  id: number,
  by: number
): Promise<Removed | GroupRemoved | null> {
  if (type === "shout") await deleteShoutTx(tx, id);
  else if (type === "wiki") await tx.delete(wikis).where(eq(wikis.id, id));
  else if (type === "journal") await dropJournalTx(tx, id);
  else if (type === "event") await deleteEventTx(tx, id);
  else if (type === "playlist") await tx.delete(playlists).where(eq(playlists.id, id));
  else if (type === "obsession") await tx.delete(obsessions).where(eq(obsessions.id, id));
  else if (type === "image") await dropImageTx(tx, id);
  else if (type === "dm") return softDeleteTx(tx, id, by, now());
  else if (type === "group") return softDeleteGroupTx(tx, id, by, now());
  return null;
}

async function dropImageTx(tx: Tx, entryId: number): Promise<void> {
  const [entry] = await tx
    .select({ itemType: catalogueImages.itemType, itemId: catalogueImages.itemId })
    .from(catalogueImages)
    .where(eq(catalogueImages.id, entryId));
  if (entry?.itemType === "artist" || entry?.itemType === "album") {
    await dropEntryTx(tx, entry.itemType, entry.itemId, entryId);
  }
}

// Returns how many reports were open.
export async function closeReportsTx(
  conn: Conn,
  type: string,
  id: number,
  outcome: string,
  by: number,
  why = ""
): Promise<number> {
  const result = await conn
    .update(reports)
    .set({ status: "closed", outcome, resolvedBy: by, resolvedAt: now(), resolutionNote: why })
    .where(and(eq(reports.status, "open"), eq(reports.targetType, type), eq(reports.targetId, id)));
  return result.count;
}
