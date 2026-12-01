import { need } from "../guards";
import { paging, Router } from "../http";
import { unreadCount } from "../auth/repo";
import * as repo from "./repo";
import type { Notifications, NotificationsRead } from "../../shared/notifications";

export const router = new Router();

router.get<Notifications>("/api/notifications", async (c) => {
  const u = need(c);
  const pg = paging(c.q);
  const { items, total } = await repo.latestFor(u.id, pg.limit, pg.offset);
  return { items: items.map(repo.shape), total, ...pg };
});

// Only what the inbox showed is marked, so anything that arrived since or sits on another page stays unread.
router.post<NotificationsRead>("/api/notifications/read", async (c) => {
  const raw: unknown[] = Array.isArray(c.body.ids) ? c.body.ids : [];
  const ids = raw.map(Number).filter(Number.isSafeInteger).slice(0, 200);
  const { id } = need(c);
  await repo.markRead(id, ids);
  return { ok: true, unread: await unreadCount(id) };
});
