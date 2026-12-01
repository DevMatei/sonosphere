import { Router, bad, fail, missing } from "../http";
import { staff } from "../guards";
import { audit } from "../site/audit";
import { addWikiVersion, wikiLock } from "../wiki/repo";
import { note, paging } from "./common";
import { pageOf, pagesOf, reportTarget } from "../moderation/repo";
import * as repo from "./content.repo";
import type {
  ContentList,
  JournalItem,
  Ok,
  PageRef,
  ShoutItem,
  WikiHistory,
  WikiItem,
  WikiLocked,
  WikiLockList,
  WikiReverted,
  WikiRevisionText,
} from "../../shared/admin-content";

export const router = new Router({ jsonOnly: true });

const EXCERPT_LENGTH = 280;
const excerpt = (s: string, n = EXCERPT_LENGTH) => (s.length > n ? s.slice(0, n).replace(/\s+\S*$/, "") + "…" : s);

router.get<ContentList>("/api/admin/content", async (c) => {
  staff(c, "content.read");
  const kind = c.q.get("kind") || "shouts";
  const pg = paging(c.q, 25);
  const filter: repo.ContentFilter = {
    author: (c.q.get("user") || "").trim(),
    term: (c.q.get("q") || "").trim(),
    locked: c.q.get("locked") === "1",
  };
  if (kind === "shouts") {
    const { rows, total } = await repo.shoutRows(filter, pg);
    const pages = await pagesOf(rows.map((s) => ({ type: s.targetType, id: s.targetId })));
    const items: ShoutItem[] = rows.map((s) => ({
      id: s.id,
      body: s.body,
      author: s.author,
      createdAt: s.createdAt,
      page: pages.get(`${s.targetType}:${s.targetId}`) ?? null,
      targetType: s.targetType,
      reports: s.reports,
    }));
    return { items, total, ...pg };
  }
  if (kind === "journals") {
    const { rows, total } = await repo.journalRows(filter, pg);
    const pages = await pagesOf(rows.map((j) => ({ type: "journal", id: j.id })));
    const items: JournalItem[] = rows.map((j) => ({
      id: j.id,
      title: j.title,
      excerpt: excerpt(j.body),
      author: j.author,
      createdAt: j.createdAt,
      updatedAt: j.updatedAt,
      link: pages.get(`journal:${j.id}`)?.link,
      comments: j.comments,
      reports: j.reports,
    }));
    return { items, total, ...pg };
  }
  if (kind === "wikis") {
    const { rows, total } = await repo.wikiRows(filter, pg, EXCERPT_LENGTH);
    const pages = await pagesOf(rows.map((w) => ({ type: w.itemType, id: w.itemId })));
    const items: WikiItem[] = rows.map((w) => ({
      id: w.id,
      itemType: w.itemType,
      itemId: w.itemId,
      version: w.version,
      latest: w.latest,
      excerpt: excerpt(w.content),
      author: w.author,
      createdAt: w.createdAt,
      page: pages.get(`${w.itemType}:${w.itemId}`) ?? null,
      locked: w.locked,
      reports: w.reports,
    }));
    return { items, total, ...pg };
  }
  return bad("unknownContentKind");
});

router.post<Ok>("/api/admin/content/delete", async (c) => {
  const me = staff(c, "content.manage");
  const kind = String(c.body.kind);
  const id = Number(c.body.id);
  const why = note(c);
  if (!["shout", "journal", "wiki"].includes(kind)) bad("unknownContentKind");
  const t = (await reportTarget(kind, id)) ?? missing("contentNotFound");
  await repo.removeContent(kind, id, me, why, (closedReports) => ({
    action: `${kind}.delete`,
    targetType: kind,
    targetId: id,
    label: t.author ? `${t.where} by ${t.author}` : t.where,
    subjectId: t.authorId,
    note: why,
    data: { text: t.text.slice(0, 500), closedReports },
  }));
  return { ok: true };
});

async function wikiPage(type: string, id: number): Promise<PageRef> {
  if (!repo.isWikiType(type)) return bad("invalidWikiType");
  if (!(await repo.wikiItemExists(type, id))) return missing("pageNotFound");
  return (await pageOf(type, id)) ?? missing("pageNotFound");
}

router.get<WikiHistory>("/api/admin/wiki", async (c) => {
  staff(c, "content.read");
  const type = c.q.get("type") || "";
  const id = Number(c.q.get("id"));
  const page = await wikiPage(type, id);
  const lock = await wikiLock(type, id);
  return {
    type,
    id,
    page,
    lock: lock ? { by: lock.lockedBy, reason: lock.reason, at: lock.createdAt } : null,
    versions: await repo.wikiVersions(type, id),
  };
});

router.get<WikiRevisionText>("/api/admin/wiki/revision/:id", async (c) => {
  staff(c, "content.read");
  const content = await repo.wikiRevisionContent(Number(c.params[0]));
  if (content === null) return missing("revisionNotFound");
  return { content };
});

router.post<WikiReverted>("/api/admin/wiki/revert", async (c) => {
  const me = staff(c, "content.manage");
  const w = (await repo.wikiRevision(Number(c.body.revision))) ?? missing("revisionNotFound");
  const page = await wikiPage(w.itemType, w.itemId);
  const top = await repo.topVersion(w.itemType, w.itemId);
  if (top === w.version) bad("thatsAlreadyCurrentVersion");
  if (typeof (await addWikiVersion(w.itemType, w.itemId, w.content, me.id, top, true)) === "string")
    fail(409, "wikiChangedWhileEditing");
  await audit(me, {
    action: "wiki.revert",
    targetType: w.itemType,
    targetId: w.itemId,
    label: `Wiki for ${page.label}`,
    note: note(c),
    data: { toVersion: w.version, newVersion: top + 1 },
  });
  return { version: top + 1 };
});

router.post<WikiLocked>("/api/admin/wiki/lock", async (c) => {
  const me = staff(c, "content.manage");
  const type = String(c.body.type);
  const id = Number(c.body.id);
  const page = await wikiPage(type, id);
  const locked = c.body.locked !== false;
  if (locked) await repo.lockWiki(type, id, me.id, note(c));
  else await repo.unlockWiki(type, id);
  await audit(me, {
    action: locked ? "wiki.lock" : "wiki.unlock",
    targetType: type,
    targetId: id,
    label: `Wiki for ${page.label}`,
    note: note(c),
  });
  return { locked };
});

router.get<WikiLockList>("/api/admin/wiki/locks", async (c) => {
  staff(c, "content.read");
  const rows = await repo.lockRows();
  const pages = await pagesOf(rows.map((l) => ({ type: l.type, id: l.id })));
  const items: WikiLockList["items"] = rows.map((l) => ({
    type: l.type,
    id: l.id,
    page: pages.get(`${l.type}:${l.id}`) ?? null,
    by: l.by,
    reason: l.reason,
    at: l.at,
  }));
  return { items };
});
