import { bad, ipOf, limit, Router, throttle } from "../http";
import { confirmed, poster } from "../guards";
import { clean } from "../util";
import { refused, videosFor } from "./service";
import type { Ok } from "../../shared/auth";
import type { VideoLookup } from "../../shared/video";

export const router = new Router();

router.get<VideoLookup>("/api/video", async (c) => {
  const artist = clean(c.q.get("artist") || "");
  const track = clean(c.q.get("track") || "");
  if (!artist || !track) bad("artistAndTrackRequiredLower");
  const mode = c.q.get("mode");
  // only lookups that reach YouTube count, since they spend its quota
  const fetches = c.user ? `video:${c.user.id}` : `video-ip:${ipOf(c.req)}`;
  return videosFor(artist, track, mode === "cache" || mode === "prefetch" ? mode : "play", () =>
    limit(fetches, c.user ? 120 : 30, 3600)
  );
});

const VIDEO_ID = /^[\w-]{11}$/;

// The player reports videos that would not play, so a cached match does not stay broken.
router.post<Ok>("/api/video/refused", async (c) => {
  const u = confirmed(poster(c));
  const artist = clean(c.body.artist);
  const track = clean(c.body.track);
  const raw: unknown[] = Array.isArray(c.body.ids) ? c.body.ids : [];
  const ids = raw.filter((id): id is string => typeof id === "string" && VIDEO_ID.test(id)).slice(0, 10);
  if (!artist || !track || !ids.length) bad("artistAndTrackRequiredLower");
  await throttle(`video-refused:${u.id}`, 60, 3600);
  await refused(artist, track, ids);
  return { ok: true };
});
