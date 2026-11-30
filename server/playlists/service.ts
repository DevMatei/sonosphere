import { resolveTrackTx, withArtistEvidence } from "../catalog/repo";
import { requireItem } from "../catalog/service";
import { bad, missing, type Body } from "../http";
import * as listening from "../listening/repo";
import { names } from "../listening/service";
import { lovedTracksOf } from "../users/repo";
import { now } from "../util";
import * as repo from "./repo";
import type { TemplateId } from "../../shared/playlists";

export const requireOwn = async (id: number, userId: number): Promise<repo.Playlist> =>
  (await repo.findOwnPlaylist(id, userId)) ?? missing("playlistNotFound");

export async function trackToAdd(trackId: unknown): Promise<number> {
  if (!trackId) bad("artistTrackRequired");
  return (await requireItem("track", trackId, ["track"])).row.id;
}

export async function appendTrack(playlistId: number, body: Body): Promise<void> {
  if (body.trackId) {
    const trackId = await trackToAdd(body.trackId);
    return repo.appendTrack(playlistId, async () => trackId);
  }
  const trackNames = (await names(body)) ?? bad("artistTrackRequired");
  await withArtistEvidence((evidence) =>
    repo.appendTrack(playlistId, async (tx) => (await resolveTrackTx(tx, trackNames, evidence)).trackId)
  );
}

const DAY = 86400;

async function topIds(userId: number, from: number, to: number, limit: number) {
  return (await listening.topTracks({ userId, from, to }, limit)).items.map((t) => t.id);
}

export async function templateTracks(userId: number, template: TemplateId): Promise<number[]> {
  const t = now();
  switch (template) {
    case "repeat":
      return topIds(userId, t - 7 * DAY, t, 25);
    case "month":
      return topIds(userId, t - 30 * DAY, t, 30);
    case "favourites":
      return (await listening.topTracks({ userId }, 50)).items.map((x) => x.id);
    case "forgotten":
      return listening.tracksOnlyPlayed(userId, "before", t - 90 * DAY, 30);
    case "fresh":
      return listening.tracksOnlyPlayed(userId, "after", t - 30 * DAY, 30);
    case "yearAgo":
      return topIds(userId, t - 380 * DAY, t - 350 * DAY, 30);
    case "loved":
      return (await lovedTracksOf(userId, undefined, 50, 0)).map((x) => x.id);
  }
}
