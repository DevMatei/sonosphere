import { requireItem } from "../catalog/service";
import { confirmed, poster } from "../guards";
import { int, missing, Router, type Ctx } from "../http";
import type { WikiHistory, WikiRevision, WikiSaved } from "../../shared/wiki";
import * as repo from "./repo";
import { edit, restore } from "./service";
import { limit } from "../trust/service";

const WITH_WIKI = ["artist", "album", "track", "tag"] as const;
const HISTORY_PAGE = 50;

export const router = new Router();

router.get<WikiHistory>("/api/wiki", async (c) => {
  const it = await requireItem(c.q.get("type"), c.q.get("id"), WITH_WIKI);
  const before = int(c.q.get("before")) ?? undefined;
  const page = await repo.wikiHistory(it.type, it.row.id, HISTORY_PAGE + 1, before);
  const locked = !!(await repo.wikiLock(it.type, it.row.id));
  return { versions: page.slice(0, HISTORY_PAGE), locked, more: page.length > HISTORY_PAGE };
});

router.get<WikiRevision>("/api/wiki/revision", async (c) => {
  const it = await requireItem(c.q.get("type"), c.q.get("id"), WITH_WIKI);
  const version = int(c.q.get("version"));
  if (version === null || version < 1 || version > 2147483647) return missing("itemNotFound");
  return (await repo.wikiRevision(it.type, it.row.id, version)) ?? missing("itemNotFound");
});

async function wikiEditor(c: Ctx) {
  const u = confirmed(poster(c));
  await limit(u, `wiki:${u.id}`, 30, 3600, "tooManyWikiEdits");
  return u;
}

router.post<WikiSaved>("/api/wiki", async (c) => {
  const u = await wikiEditor(c);
  const it = await requireItem(c.body.type, c.body.id, WITH_WIKI);
  return { wiki: await edit(u, it.type, it.row.id, c.body.content, c.body.base) };
});

router.post<WikiSaved>("/api/wiki/restore", async (c) => {
  const u = await wikiEditor(c);
  const it = await requireItem(c.body.type, c.body.id, WITH_WIKI);
  return { wiki: await restore(u, it.type, it.row.id, c.body.version, c.body.base) };
});
