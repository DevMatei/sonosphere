import * as Sentry from "@sentry/bun";
import { addDiscography } from "../metadata/repo";
import { Busy, mbDiscography, mbLocal } from "../metadata/sources";
import { publishNotice } from "../notifications/repo";
import type { Feedback } from "../recommend/service";
import { isNetworkError, now } from "../util";
import * as repo from "./repo";
import type { NewRelease } from "../../shared/releases";

const DAY = 86400;
const RECENT_DAYS = 60;
const UPCOMING_DAYS = 180;
// a release is announced this long after it came out at most, since its discography refresh can lag
const ANNOUNCE_DAYS = 14;
const SHOWN = 48;
const STALE = 7 * DAY;
const ACTIVE = 30 * DAY;
// MusicBrainz's own API allows a request a second, our copy of its database much more
const LOCAL_BATCH = 300;
const API_BATCH = 30;
const ANNOUNCED = 500;

/** "YYYY-MM-DD" in UTC, the form MusicBrainz release dates take. */
export const isoDay = (at: number) => new Date(at * 1000).toISOString().slice(0, 10);

export async function newReleases(
  userId: number,
  fb: Feedback
): Promise<{ recent: NewRelease[]; upcoming: NewRelease[] }> {
  const at = now();
  const today = isoDay(at);
  const [recent, upcoming] = await Promise.all([
    repo.releasesFor(userId, isoDay(at - RECENT_DAYS * DAY), today, "desc", SHOWN),
    repo.releasesFor(userId, isoDay(at + DAY), isoDay(at + UPCOMING_DAYS * DAY), "asc", SHOWN),
  ]);
  const shown = (rows: (NewRelease & { artistId: number })[]) =>
    rows.filter((r) => !fb.gone.has(r.artistId) && !fb.albums.has(r.id)).map(({ artistId, ...r }) => r);
  return { recent: shown(recent), upcoming: shown(upcoming) };
}

/** Looks the discographies of listened-to artists up again, oldest first, so new albums reach the catalogue. */
export async function refreshDiscographies(): Promise<number> {
  const at = now();
  const due = await repo.dueArtists(at - STALE, at - ACTIVE, mbLocal() ? LOCAL_BATCH : API_BATCH);
  let added = 0;
  for (const a of due) {
    try {
      added += await addDiscography(a.id, await mbDiscography(a.mbid));
    } catch (e) {
      // MusicBrainz is rate limiting us or out of reach; the rest wait for the next run
      if (e instanceof Busy || isNetworkError(e)) break;
      // anything else would fail the same way next hour, so it waits a week like a success
      console.error(`release radar (artist ${a.id}):`, e);
      Sentry.captureException(e);
    }
    await repo.markDiscography(a.id, now());
  }
  return added;
}

export async function announceReleases(): Promise<number> {
  const at = now();
  const stored = await repo.announce(isoDay(at - ANNOUNCE_DAYS * DAY), isoDay(at), at, ANNOUNCED);
  stored.forEach(publishNotice);
  return stored.length;
}

export async function radar(): Promise<void> {
  await refreshDiscographies();
  await announceReleases();
}
