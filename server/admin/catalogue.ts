import { Router, bad, fail, missing } from "../http";
import type { ErrorKey } from "../i18n";
import { adminOnly } from "../guards";
import { findItem } from "../catalog/repo";
import { queueAll } from "../recommend/repo";
import { audit } from "../site/audit";
import { clean, like, norm } from "../util";
import { idList, note, paging } from "./common";
import * as repo from "./catalogue.repo";
import type {
  AdminTagList,
  CatalogueDetails,
  Tracklist,
  CatalogueDuplicates,
  CatalogueMerged,
  CatalogueSearch,
  DuplicateArtist,
  DuplicateArtistSearch,
  Ok,
  OrphanList,
  OrphansDeleted,
  TagDeleted,
} from "../../shared/admin-content";

export const router = new Router({ jsonOnly: true });

const KINDS: readonly repo.Kind[] = ["artist", "album", "track"];
const kindOf = (k: unknown): repo.Kind => KINDS.find((kind) => kind === k) ?? bad("pickArtistAlbumTrack");
const NOT_FOUND: Record<repo.Kind, ErrorKey> = {
  artist: "artistNotFound",
  album: "albumNotFound",
  track: "trackNotFound",
};
const CLASH: Record<repo.Kind, ErrorKey> = {
  artist: "artistNameClash",
  album: "albumNameClash",
  track: "trackNameClash",
};
const item = async (kind: repo.Kind, id: number): Promise<repo.CatRow> =>
  (await repo.catRow(kind, id)) ?? missing(NOT_FOUND[kind]);

router.get<CatalogueSearch>("/api/admin/catalogue/search", async (c) => {
  adminOnly(c, "catalogue.manage");
  const kind = kindOf(c.q.get("kind") || "artist");
  const term = (c.q.get("q") || "").trim();
  const pg = paging(c.q, 25);
  const pattern = term ? like(norm(term)) : "%";
  return { ...(await repo.search(kind, pattern, pg)), ...pg };
});

router.get<DuplicateArtistSearch>("/api/admin/catalogue/artist-search", async (c) => {
  adminOnly(c, "catalogue.manage");
  const term = norm(clean(c.q.get("q")));
  return { items: term ? await repo.searchDuplicateArtists(term, 25) : [] };
});

// Looser than the normalised name: no accents, punctuation, "the" or "&", so near-identical spellings fall together.
function loose(s: string): string {
  return s
    .normalize("NFKD")
    .replace(/[̀-ͯ]/g, "")
    .toLowerCase()
    .replace(/&/g, " and ")
    .replace(/^the\s+|,\s*the$/g, "")
    .replace(/[^\p{L}\p{N}]+/gu, "");
}

const ARTIST_SCAN_PAGE = 5_000;

async function duplicateGroupIds() {
  const groups = new Map<string, number[]>();
  let after = 0;
  while (true) {
    const page = await repo.artistNames(after, ARTIST_SCAN_PAGE);
    for (const a of page) {
      const k = loose(a.name);
      if (!k) continue;
      const group = groups.get(k);
      if (group) group.push(a.id);
      else groups.set(k, [a.id]);
    }
    if (page.length < ARTIST_SCAN_PAGE) break;
    after = page[page.length - 1]!.id;
  }
  return [...groups.values()].filter((g) => g.length > 1).sort((a, b) => b.length - a.length);
}

let duplicateScan: { expires: number; result: Promise<number[][]> } | undefined;

router.get<CatalogueDuplicates>("/api/admin/catalogue/duplicates", async (c) => {
  adminOnly(c, "catalogue.manage");
  const limit = Number(c.q.get("limit") ?? 100);
  if (!Number.isInteger(limit) || limit < 1 || limit > 2500) return bad("invalidNumber");
  if (c.q.get("fresh") === "1" && duplicateScan?.expires !== Infinity) duplicateScan = undefined;
  if (!duplicateScan || duplicateScan.expires <= Date.now()) {
    const scan = { expires: Infinity, result: duplicateGroupIds() };
    duplicateScan = scan;
    void scan.result.then(
      () => {
        scan.expires = Date.now() + 60_000;
      },
      () => {
        scan.expires = 0;
      }
    );
  }
  const dupes = (await duplicateScan.result).slice(0, limit);
  if (!dupes.length) return { groups: [] };
  const counts = new Map((await repo.artistsWithCounts(dupes.flat())).map((a) => [a.id, a]));
  return {
    groups: dupes
      .map((ids) => ids.map((id) => counts.get(id)).filter((a): a is DuplicateArtist => a !== undefined))
      .filter((group) => group.length > 1)
      .map((group) => group.sort((a, b) => b.scrobbles - a.scrobbles || b.tracks - a.tracks)),
  };
});

router.post("/api/admin/catalogue/artist-merge-state", async (c) => {
  adminOnly(c, "catalogue.manage");
  const ids = c.body.ids;
  if (
    !Array.isArray(ids) ||
    !ids.length ||
    ids.length > 500 ||
    ids.some((id) => !Number.isInteger(id) || id < 1 || id > 2147483647)
  )
    return bad("artistNotFound");
  return repo.artistMergeState(ids);
});

router.get("/api/admin/catalogue/artist-move", async (c) => {
  adminOnly(c, "catalogue.manage");
  const source = Number(c.q.get("source"));
  if (!Number.isInteger(source) || source < 1 || source > 2147483647) bad("artistNotFound");
  return { target: await repo.artistMove(source) };
});

router.post<CatalogueMerged>("/api/admin/catalogue/merge", async (c) => {
  const me = adminOnly(c, "catalogue.manage");
  const detail = await mergeItems(me, kindOf(c.body.kind), Number(c.body.source), Number(c.body.target), note(c));
  return { ok: true, ...detail };
});

export async function mergeItems(me: repo.Actor, kind: repo.Kind, src: number, dst: number, why: string) {
  if (src === dst) bad("pickTwoDifferentItems");
  const s = await item(kind, src);
  const d = await item(kind, dst);
  const { detail, artists } = await repo.merge(kind, src, dst, me, (detail) => ({
    action: "catalogue.merge",
    targetType: kind,
    targetId: dst,
    label: `${repo.describe(s)} → ${repo.describe(d)}`,
    note: why,
    data: { source: src, ...detail },
  }));
  if (kind === "artist") duplicateScan = undefined;
  await queueAll("artist", artists);
  return detail;
}

type Revert = { reverts?: number };

async function rename(me: repo.Actor, kind: repo.Kind, r: repo.CatRow, name: string, why: string, extra: Revert = {}) {
  const n = norm(name);
  const clash = await repo.nameClash(kind, r, n);
  if (clash !== null) {
    fail(409, CLASH[kind], { artist: r.artist ?? "", name, id: clash });
  }
  await repo.rename(kind, r.id, name, n);
  await audit(me, {
    action: "catalogue.rename",
    targetType: kind,
    targetId: r.id,
    label: `${repo.describe(r)} → ${name}`,
    note: why,
    data: { from: r.label, to: name, ...extra },
  });
}

router.post<Ok>("/api/admin/catalogue/rename", async (c) => {
  const me = adminOnly(c, "catalogue.manage");
  const kind = kindOf(c.body.kind);
  const r = await item(kind, Number(c.body.id));
  const name = clean(c.body.name);
  if (!name) bad("enterName");
  await rename(me, kind, r, name, note(c));
  return { ok: true };
});

const FIELDS: Record<repo.Kind, (keyof CatalogueDetails)[]> = {
  artist: ["mbid", "spotifyId"],
  album: ["releaseDate", "releaseType", "mbid"],
  track: ["duration"],
};
const MBID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
const SPOTIFY_ID = /^[0-9A-Za-z]{22}$/;
const DATE = /^\d{4}(-\d{2}-\d{2})?$/;
const RELEASE_TYPES = ["album", "single", "ep", "broadcast", "other"];
const MAX_DURATION = 24 * 3600;

const validDate = (d: string) => DATE.test(d) && (d.length === 4 || !Number.isNaN(Date.parse(d)));

function fieldValue(key: keyof CatalogueDetails, v: unknown): string | number | null {
  if (key === "duration") {
    const n = Number(v);
    return Number.isInteger(n) && n >= 0 && n <= MAX_DURATION ? n : bad("enterLengthSecondsMinutesSeconds");
  }
  const s = clean(v) || null;
  if (s === null) return null;
  if (key === "mbid") return MBID.test(s.toLowerCase()) ? s.toLowerCase() : bad("invalidMbidFormat");
  if (key === "spotifyId") return SPOTIFY_ID.test(s) ? s : bad("invalidSpotifyId");
  if (key === "releaseDate") return validDate(s) ? s : bad("enterReleaseDateYyyyYyyy");
  return RELEASE_TYPES.includes(s) ? s : bad("pickReleaseType");
}

type Changes = Record<string, { from: unknown; to: unknown }>;

async function editDetails(
  me: repo.Actor,
  kind: repo.Kind,
  r: repo.CatRow,
  set: CatalogueDetails,
  why: string,
  extra: Revert = {}
) {
  const before = await repo.details(kind, r.id);
  const fields: Changes = {};
  for (const [k, to] of Object.entries(set)) {
    const from = before[k as keyof CatalogueDetails];
    if (from !== to) fields[k] = { from, to };
  }
  if (!Object.keys(fields).length) bad("nothingChanged");
  await repo.setDetails(kind, r.id, set, me, {
    action: "catalogue.edit",
    targetType: kind,
    targetId: r.id,
    label: repo.describe(r),
    note: why,
    data: { fields, ...extra },
  });
}

router.get<CatalogueDetails>("/api/admin/catalogue/details", async (c) => {
  adminOnly(c, "catalogue.manage");
  const kind = kindOf(c.q.get("kind"));
  const r = await item(kind, Number(c.q.get("id")));
  return repo.details(kind, r.id);
});

router.post<Ok>("/api/admin/catalogue/details", async (c) => {
  const me = adminOnly(c, "catalogue.manage");
  const kind = kindOf(c.body.kind);
  const r = await item(kind, Number(c.body.id));
  const set: Record<string, unknown> = {};
  for (const k of FIELDS[kind]) if (c.body[k] !== undefined) set[k] = fieldValue(k, c.body[k]);
  await editDetails(me, kind, r, set, note(c));
  return { ok: true };
});

const changedSince = () => fail(409, "changedAgainSince");
const sameIds = (a: unknown, b: number[]) => Array.isArray(a) && a.join() === b.join();

router.post<Ok>("/api/admin/catalogue/revert", async (c) => {
  const me = adminOnly(c, "catalogue.manage");
  const e = (await repo.auditEntry(Number(c.body.id))) ?? missing("logEntryNotFound");
  const kind = kindOf(e.targetType);
  const r = await item(kind, e.targetId ?? 0);
  const why = note(c);
  const extra = { reverts: e.id };
  if (e.action === "catalogue.rename") {
    if (r.label !== e.data.to) changedSince();
    await rename(me, kind, r, String(e.data.from), why, extra);
  } else if (e.action === "catalogue.edit") {
    const present = await repo.details(kind, r.id);
    const set: Record<string, unknown> = {};
    for (const [k, ch] of Object.entries(e.data.fields as Changes)) {
      if (present[k as keyof CatalogueDetails] !== ch.to) changedSince();
      set[k] = ch.from;
    }
    await editDetails(me, kind, r, set, why, extra);
  } else if (e.action === "catalogue.tracklist") {
    const from = e.data.from as number[];
    const current = (await repo.tracklist(r.id)).map((t) => t.id);
    if (!sameIds(e.data.to, current)) changedSince();
    if ((await repo.existingTracks(from)) !== from.length) fail(409, "tracksChangedSince");
    await repo.setTracklist(r, from, me, (after) => ({
      action: "catalogue.tracklist",
      targetType: "album",
      targetId: r.id,
      label: `${repo.describe(r)} (${current.length} → ${after.length} tracks)`,
      note: why,
      data: { from: current, to: after, ...extra },
    }));
  } else bad("changeCantUndone");
  return { ok: true };
});

const MAX_TRACKS = 300;

// an existing track's id, or the title of a new one
function entryOf(v: unknown): repo.TracklistEntry {
  if (typeof v === "number" && Number.isInteger(v)) return v;
  const title = typeof v === "string" ? clean(v) : "";
  return title || bad("newTrackNeedsTitle");
}

router.get<Tracklist>("/api/admin/catalogue/tracklist", async (c) => {
  adminOnly(c, "catalogue.manage");
  const a = await item("album", Number(c.q.get("id")));
  return { tracks: await repo.tracklist(a.id) };
});

router.post<Ok>("/api/admin/catalogue/tracklist", async (c) => {
  const me = adminOnly(c, "catalogue.manage");
  const a = await item("album", Number(c.body.id));
  const raw: unknown[] = Array.isArray(c.body.tracks) ? c.body.tracks : [];
  if (raw.length > MAX_TRACKS) bad("albumTooManyTracks", { max: MAX_TRACKS });
  const entries = raw.map(entryOf);
  const ids = entries.filter((e) => typeof e === "number");
  if ((await repo.existingTracks(ids)) !== new Set(ids).size) bad("trackNoLongerExistsReload");
  const before = await repo.tracklist(a.id);
  const why = note(c);
  await repo.setTracklist(a, entries, me, (after) => ({
    action: "catalogue.tracklist",
    targetType: "album",
    targetId: a.id,
    label: `${repo.describe(a)} (${before.length} → ${after.length} tracks)`,
    note: why,
    data: { from: before.map((t) => t.id), to: after },
  }));
  return { ok: true };
});

router.post<Ok>("/api/admin/catalogue/album-delete", async (c) => {
  const me = adminOnly(c, "catalogue.manage");
  const a = await item("album", Number(c.body.id));
  const why = note(c);
  await repo.deleteAlbum(a.id, me, (scrobbles) => ({
    action: "catalogue.delete",
    targetType: "album",
    targetId: a.id,
    label: repo.describe(a),
    note: why,
    data: { scrobbles },
  }));
  return { ok: true };
});

router.get<OrphanList>("/api/admin/catalogue/orphans", async (c) => {
  adminOnly(c, "catalogue.manage");
  const kind = kindOf(c.q.get("kind") || "track");
  const imported = c.q.get("imported") === "1";
  return repo.orphansPage(kind, imported, 500);
});

router.post<OrphansDeleted>("/api/admin/catalogue/orphans/delete", async (c) => {
  const me = adminOnly(c, "catalogue.manage");
  const kind = kindOf(c.body.kind);
  const ids = idList(c.body.ids, 500);
  const why = note(c);
  if (!ids.length) bad("pickLeastOneItem");
  const deleted = await repo.deleteOrphans(kind, ids, me, (gone, names) => ({
    action: "catalogue.orphans",
    targetType: kind,
    label: `${gone.length} orphaned ${kind}${gone.length === 1 ? "" : "s"}`,
    note: why,
    data: { ids: gone, names: names.slice(0, 50) },
  }));
  return { deleted, skipped: ids.length - deleted };
});

router.get<AdminTagList>("/api/admin/tags", async (c) => {
  adminOnly(c, "catalogue.manage");
  const term = (c.q.get("q") || "").trim();
  const pg = paging(c.q, 50);
  const pattern = term ? like(norm(term)) : null;
  return {
    items: await repo.tagRows(pattern, c.q.get("sort") === "name", pg),
    total: await repo.tagCount(pattern),
    ...pg,
  };
});

router.post<TagDeleted>("/api/admin/tags/delete", async (c) => {
  const me = adminOnly(c, "catalogue.manage");
  const g = (await findItem("tag", Number(c.body.id))) ?? missing("tagNotFound");
  const why = note(c);
  const uses = await repo.deleteTag(g.id, me, (uses) => ({
    action: "tag.delete",
    targetType: "tag",
    targetId: g.id,
    label: g.name,
    note: why,
    data: { uses },
  }));
  return { ok: true, uses };
});
