import {
  PLAYLIST_CSV_BYTES,
  PLAYLIST_MAX,
  type PlaylistCsvPreview,
  readPlaylistCsv,
  writePlaylistCsv,
} from "../../shared/playlist-csv";
import type { PlaylistCreated } from "../../shared/playlists";
import { findTracks } from "../catalog/repo";
import { db } from "../db/client";
import { tracks } from "../db/schema";
import { confirmed, poster } from "../guards";
import { bad, fail, missing, Router, throttle } from "../http";
import { hiddenFrom } from "../users/service";
import { clean, norm } from "../util";
import { createFilledPlaylist, findPlaylist, tracksOn } from "./repo";

export const csvRoutes = new Router();

const catalogName = (value: string) => value.length > 0 && value.length <= 255 && !value.includes("\0");

csvRoutes.get("/api/playlist/:id/export", async (c) => {
  const playlist = (await findPlaylist(Number(c.params[0]))) ?? missing("playlistNotFound");
  if (hiddenFrom(playlist, c.user)) missing("playlistNotFound");
  const tracks = await tracksOn(playlist.id, undefined, PLAYLIST_MAX, 0);
  return new Response(writePlaylistCsv(tracks), {
    headers: {
      "Content-Type": "text/csv; charset=utf-8",
      "Content-Disposition": `attachment; filename="playlist-${playlist.id}.csv"`,
      "Cache-Control": "private, no-store",
    },
  });
});

csvRoutes.post<PlaylistCsvPreview>(
  "/api/playlists/import/preview",
  async (c) => {
    const user = confirmed(poster(c));
    const csv = c.body.csv;
    if (typeof csv !== "string") return bad("playlistCsvInvalid");
    if (Buffer.byteLength(csv) > PLAYLIST_CSV_BYTES) fail(400, "playlistCsvTooLarge");
    const parsed = readPlaylistCsv(csv);
    if (parsed.error === "playlistFull") fail(400, "playlistFull", { max: PLAYLIST_MAX });
    if (!parsed.rows) return bad("playlistCsvInvalid");
    await throttle(`playlist-csv:${user.id}`, 30, 3600, "tooManyRequests");
    const found = await findTracks(
      parsed.rows.filter(({ artist, title }) => catalogName(artist) && catalogName(title))
    );
    return {
      rows: parsed.rows.map((row) => ({
        ...row,
        trackId: found.get(JSON.stringify([norm(row.artist), norm(row.title)]))?.id ?? null,
      })),
    };
  },
  { bodyLimit: 6 * PLAYLIST_CSV_BYTES + 32 }
);

csvRoutes.post<PlaylistCreated>("/api/playlists/import", async (c) => {
  const user = confirmed(poster(c));
  const title = (typeof c.body.title === "string" && clean(c.body.title, 100)) || bad("givePlaylistTitle");
  const ids = c.body.trackIds;
  if (!Array.isArray(ids) || !ids.length || ids.some((id) => !Number.isInteger(id) || id < 1 || id > 2147483647)) {
    return bad("playlistCsvNoMatches");
  }
  if (ids.length > PLAYLIST_MAX) fail(400, "playlistFull", { max: PLAYLIST_MAX });
  await throttle(`playlist:${user.id}`, 30, 86_400, "tooManyPlaylistsToday");
  const unique = [...new Set(ids)];
  const existing = await db.select({ id: tracks.id }).from(tracks).where(inArray(tracks.id, unique));
  if (existing.length !== unique.length) return bad("playlistCsvMatchesChanged");
  return { id: await createFilledPlaylist(user.id, title, "", ids) };
});
import { inArray } from "drizzle-orm";
