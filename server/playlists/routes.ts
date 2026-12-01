import { requestLocale, tr } from "../i18n";
import { confirmed, need, poster } from "../guards";
import { bad, missing, oneOf, paging, Router, throttle } from "../http";
import { hiddenFrom, requireVisibleUser } from "../users/service";
import { clean } from "../util";
import * as repo from "./repo";
import { appendTrack, requireOwn, templateTracks, trackToAdd } from "./service";
import {
  type PlaylistCreated,
  type PlaylistOk,
  type PlaylistPage,
  TEMPLATE_IDS,
  type UserPlaylists,
} from "../../shared/playlists";
import { wantCovers } from "../metadata/wanted";

export const router = new Router();

router.get<UserPlaylists>("/api/user/playlists", async (c) => {
  const u = await requireVisibleUser(c.q.get("name"), c.user);
  const pg = paging(c.q, 50, 1000);
  const search = clean(c.q.get("q"), 100);
  const page = await repo.playlistsOf(u.id, pg.limit, pg.offset, search);
  return { items: page.items, total: page.total, limit: pg.limit };
});

router.get<PlaylistPage>("/api/playlist/:id", async (c) => {
  const p = (await repo.findPlaylist(Number(c.params[0]))) ?? missing("playlistNotFound");
  if (hiddenFrom(p, c.user)) missing("playlistNotFound");
  const source = p.copiedFromId ? await repo.findPlaylist(p.copiedFromId) : null;
  const pg = paging(c.q, 100, 500);
  return {
    id: p.id,
    title: p.title,
    description: p.description,
    owner: p.owner,
    createdAt: p.createdAt,
    mine: c.user?.id === p.userId,
    canCopy: !p.banned,
    ...(source && !hiddenFrom(source, c.user)
      ? { copiedFrom: { id: source.id, title: source.title, owner: source.owner } }
      : {}),
    tracks: wantCovers(await repo.tracksOn(p.id, c.user?.id, pg.limit, pg.offset), (r) => r.id),
    total: p.trackCount,
    limit: pg.limit,
  };
});

router.post<PlaylistCreated>("/api/playlist/:id/copy", async (c) => {
  const u = confirmed(poster(c));
  const id = Number(c.params[0]);
  if (!Number.isInteger(id) || id < 1 || id > 2_147_483_647) missing("playlistNotFound");
  return {
    id: await repo.copyPlaylist(id, u.id, async (source) => {
      // A copy is public, so staff-only visibility cannot authorize republication.
      if (source.banned) missing("playlistNotFound");
      await throttle(`playlist:${u.id}`, 30, 86_400, "tooManyPlaylistsToday");
    }),
  };
});

router.post<PlaylistCreated>("/api/playlists", async (c) => {
  const u = confirmed(poster(c));
  const title = clean(c.body.title, 100) || bad("givePlaylistTitle");
  // created with its first track in one go, so a failed add leaves no empty playlist
  const first = c.body.trackId === undefined ? null : await trackToAdd(c.body.trackId);
  await throttle(`playlist:${u.id}`, 30, 86_400, "tooManyPlaylistsToday");
  const description = String(c.body.description || "")
    .trim()
    .slice(0, 500);
  if (first) return { id: await repo.createFilledPlaylist(u.id, title, description, [first]) };
  return { id: await repo.createPlaylist(u.id, title, description) };
});

router.post<PlaylistCreated>("/api/playlists/template", async (c) => {
  const u = confirmed(poster(c));
  const template = oneOf(c.body.template, TEMPLATE_IDS) ?? bad("unknownTemplate");
  const ids = await templateTracks(u.id, template);
  if (!ids.length) bad("notEnoughListeningForTemplate");
  await throttle(`playlist:${u.id}`, 30, 86_400, "tooManyPlaylistsToday");
  const lang = requestLocale(c.req);
  const title = tr(lang, `playlists.${template}Title`);
  const blurb = tr(lang, `playlists.${template}Blurb`);
  return { id: await repo.createFilledPlaylist(u.id, title, blurb, ids) };
});

router.patch<PlaylistOk>("/api/playlist/:id", async (c) => {
  const p = await requireOwn(Number(c.params[0]), confirmed(poster(c)).id);
  const title = clean(c.body.title, 100) || undefined;
  const description = c.body.description == null ? undefined : String(c.body.description).trim().slice(0, 500);
  if (title !== undefined || description !== undefined) {
    await repo.updatePlaylist(p.id, { title, description });
  }
  return { ok: true };
});

router.delete<PlaylistOk>("/api/playlist/:id", async (c) => {
  const p = await requireOwn(Number(c.params[0]), need(c).id);
  await repo.deletePlaylist(p.id);
  return { ok: true };
});

router.post<PlaylistOk>("/api/playlist/:id/tracks", async (c) => {
  const p = await requireOwn(Number(c.params[0]), confirmed(poster(c)).id);
  await appendTrack(p.id, c.body);
  return { ok: true };
});

router.post<PlaylistOk>("/api/playlist/:id/tracks/:entry/move", async (c) => {
  const p = await requireOwn(Number(c.params[0]), confirmed(poster(c)).id);
  const to = Number(c.body.to);
  if (!Number.isSafeInteger(to) || to < 1) bad("invalidNumber");
  if (!(await repo.moveEntry(p.id, Number(c.params[1]), to))) missing("itemNotFound");
  return { ok: true };
});

router.delete<PlaylistOk>("/api/playlist/:id/tracks/:entry", async (c) => {
  const p = await requireOwn(Number(c.params[0]), need(c).id);
  await repo.removeEntry(p.id, Number(c.params[1]));
  return { ok: true };
});
