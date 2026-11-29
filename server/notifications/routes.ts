import { need } from "../guards";
import { paging, Router } from "../http";
import * as repo from "./repo";
import type { Notifications, NotificationsRead } from "../../shared/notifications";

export const router = new Router();

router.get<Notifications>("/api/notifications", async (c) => {
  const u = need(c);
  const pg = paging(c.q);
  const rows = await repo.latestFor(u.id, pg.limit, pg.offset);
  return { items: rows.map(repo.shape), total: await repo.countFor(u.id), ...pg };
});

// Only what the inbox showed is marked, so anything that arrived since or sits on another page stays unread.
router.post<NotificationsRead>("/api/notifications/read", async (c) => {
  const raw: unknown[] = Array.isArray(c.body.ids) ? c.body.ids : [];
  const ids = raw.map(Number).filter(Number.isSafeInteger).slice(0, 200);
  await repo.markRead(need(c).id, ids);
  return { ok: true };
});
