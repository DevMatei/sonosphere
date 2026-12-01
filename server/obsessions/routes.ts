import { requireItem, requireTrack } from "../catalog/service";
import { confirmed, need, poster } from "../guards";
import { missing, paging, Router, throttle, type Body } from "../http";
import { requireVisibleUser } from "../users/service";
import * as repo from "./repo";
import type { ObsessionCreated, ObsessionRemoved, Obsessions } from "../../shared/obsessions";
import { wantCovers } from "../metadata/wanted";

export const router = new Router();

const text = (v: unknown): string | null => (typeof v === "string" ? v : null);

async function trackId(b: Body): Promise<number> {
  if (b.trackId) return (await requireItem("track", b.trackId, ["track"])).row.id;
  return (await requireTrack(text(b.artist), text(b.track))).id;
}

router.get<Obsessions>("/api/user/obsessions", async (c) => {
  const u = await requireVisibleUser(c.q.get("name"), c.user);
  const pg = paging(c.q);
  const [items, total] = await Promise.all([
    repo.obsessionsOf(u.id, c.user?.id, pg.limit, pg.offset),
    repo.obsessionCount(u.id),
  ]);
  return { items: wantCovers(items, (r) => r.trackId), total, ...pg };
});

const commentOf = (b: Body) =>
  String(b.comment || "")
    .trim()
    .slice(0, 300);

router.post<ObsessionCreated>("/api/obsessions", async (c) => {
  const u = confirmed(poster(c));
  await throttle(`obsession:${u.id}`, 30, 3600);
  const id = await trackId(c.body);
  return { id: await repo.addObsession(u.id, id, commentOf(c.body)) };
});

router.patch<ObsessionRemoved>("/api/obsessions/:id", async (c) => {
  const u = confirmed(poster(c));
  await throttle(`obsession:${u.id}`, 30, 3600);
  const id = Number(c.params[0]);
  if (!Number.isSafeInteger(id) || !(await repo.editObsession(id, u.id, commentOf(c.body)))) missing("itemNotFound");
  return { ok: true };
});

router.delete<ObsessionRemoved>("/api/obsessions/:id", async (c) => {
  const id = Number(c.params[0]);
  await repo.removeObsession(id, need(c).id);
  return { ok: true };
});
