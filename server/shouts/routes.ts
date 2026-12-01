import { requireItem } from "../catalog/service";
import { ITEM_TYPES } from "../catalog/repo";
import { confirmed, need, poster } from "../guards";
import { bad, missing, oneOf, paging, Router } from "../http";
import { entryExists } from "../images/gallery";
import type { ShoutDeleted, ShoutEdited, ShoutList, ShoutPath, ShoutPosted } from "../../shared/shouts";
import * as repo from "./repo";
import { edit, ownerOf, post, remove, wallOpen, type ShoutTarget } from "./service";
import { limit } from "../trust/service";
import { blockedEither } from "../users/repo";
import { allows } from "../../shared/access";

export const router = new Router();

async function requireImageWall(id: unknown): Promise<Extract<ShoutTarget, { type: "image" }>> {
  const n = Number(id);
  if (!Number.isSafeInteger(n) || n <= 0) return missing("imageNotFound");
  return (await entryExists(n)) ? { type: "image", row: { id: n } } : missing("imageNotFound");
}

async function requireWall(type: unknown, id: unknown): Promise<repo.ShoutWall> {
  if (type === "image") return requireImageWall(id);
  const kind = oneOf(type, ITEM_TYPES) ?? bad("invalidItemType");
  const n = Number(id);
  if (!Number.isSafeInteger(n)) return missing("itemNotFound");
  return (await repo.findWall(kind, n)) ?? missing("itemNotFound");
}

router.get<ShoutList>("/api/shouts", async (c) => {
  const it = await requireWall(c.q.get("type"), c.q.get("id"));
  const pg = paging(c.q, 20, 50);
  const viewerId = c.user?.id ?? 0;
  const rawParent = c.q.get("parentId");
  const parentId = rawParent === null ? null : Number(rawParent);
  if (parentId !== null) {
    const parent = Number.isSafeInteger(parentId) ? await repo.findShout(parentId) : null;
    if (!parent || parent.targetType !== it.type || parent.targetId !== it.row.id) return missing("postNotFound");
    if (await blockedEither(parent.authorId, viewerId)) return missing("postNotFound");
  }
  return {
    ...(await repo.listShouts(it.type, it.row.id, viewerId, pg.limit, pg.offset, parentId)),
    ...pg,
    enabled: wallOpen(it),
    canModerate: !!c.user && (allows(c.user, "content.manage") || ownerOf(it) === c.user.id),
  };
});

router.get<ShoutPath>("/api/shouts/path", async (c) => {
  const it = await requireWall(c.q.get("type"), c.q.get("id"));
  const shoutId = Number(c.q.get("shoutId"));
  if (!Number.isInteger(shoutId) || shoutId <= 0 || shoutId > 2_147_483_647) return [];
  const { limit } = paging(c.q, 20, 50);
  return repo.shoutPath(it.type, it.row.id, c.user?.id ?? 0, shoutId, limit);
});

router.post<ShoutPosted>("/api/shouts", async (c) => {
  const u = confirmed(poster(c));
  await limit(u, `shout:${u.id}`, 10, 300, "slowDownPosting");
  await limit(u, `shout-h:${u.id}`, 60, 3600, "tooManyPostsThisHour");
  const it = c.body.type === "image" ? await requireImageWall(c.body.id) : await requireItem(c.body.type, c.body.id);
  const parentId = c.body.parentId === undefined ? null : Number(c.body.parentId);
  if (parentId !== null && (!Number.isSafeInteger(parentId) || parentId <= 0)) return bad("chooseValidPostReply");
  return { id: await post(u, it, c.body.body, parentId) };
});

router.patch<ShoutEdited>("/api/shouts/:id", async (c) => {
  const u = confirmed(poster(c));
  await limit(u, `shout:${u.id}`, 10, 300, "slowDownPosting");
  const id = Number(c.params[0]);
  const s = (Number.isSafeInteger(id) ? await repo.findShout(id) : null) ?? missing("postNotFound");
  await edit(u, s, c.body.body);
  return { ok: true };
});

router.delete<ShoutDeleted>("/api/shouts/:id", async (c) => {
  const u = need(c);
  const id = Number(c.params[0]);
  const s = (Number.isSafeInteger(id) ? await repo.findShout(id) : null) ?? missing("postNotFound");
  await remove(u, s);
  return { ok: true };
});
