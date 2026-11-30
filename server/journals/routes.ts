import { confirmed, need, poster } from "../guards";
import { bad, missing, paging, Router, throttle, type Body, type Ctx } from "../http";
import { publicUser } from "../users/repo";
import { hiddenFrom, requireVisibleUser } from "../users/service";
import { clean } from "../util";
import * as repo from "./repo";
import type { JournalDeleted, JournalList, JournalPost, JournalSaved, JournalSummary } from "../../shared/journals";
import { limit } from "../trust/service";

export const router = new Router();

const EXCERPT = 320;

const summary = (
  j: { id: number; title: string; createdAt: number; updatedAt: number },
  comments: number
): JournalSummary => ({
  id: j.id,
  title: j.title,
  createdAt: j.createdAt,
  updatedAt: j.updatedAt,
  comments,
});

// Cut at a word boundary.
function excerpt(body: string): string {
  if (body.length <= EXCERPT) return body;
  return body.slice(0, EXCERPT).replace(/\s+\S*$/, "") + "…";
}

function textOf(b: Body): repo.JournalText {
  const title = clean(b.title, 120);
  const body = String(b.body || "")
    .trim()
    .slice(0, 20000);
  if (!title) bad("givePostTitle");
  if (body.length < 10) bad("postsNeedLeast10Characters");
  return { title, body };
}

const own = async (c: Ctx): Promise<repo.Journal> =>
  (await repo.findOwnJournal(Number(c.params[0]), need(c).id)) ?? missing("postNotFound");

router.get<JournalList>("/api/user/journal", async (c) => {
  const u = await requireVisibleUser(c.q.get("name"), c.user);
  const pg = paging(c.q, 10, 50);
  const { items: journals, total } = await repo.journalsWithCommentCounts(u.id, pg.limit, pg.offset);
  const items = journals.map((j) => ({ ...summary(j, j.comments), excerpt: excerpt(j.excerpt) }));
  return { items, total, ...pg };
});

router.get<JournalPost>("/api/journal/:id", async (c) => {
  const id = Number(c.params[0]);
  const [found, comments] = await Promise.all([repo.findJournalWithAuthor(id), repo.commentCount(id)]);
  if (!found) return missing("postNotFound");
  const { journal: j, author } = found;
  if (hiddenFrom(author, c.user)) return missing("postNotFound");
  return { ...summary(j, comments), body: j.body, author: publicUser(author) };
});

router.post<JournalSaved>("/api/journal", async (c) => {
  const u = confirmed(poster(c));
  await limit(u, `journal:${u.id}`, 10, 86_400, "tooManyPostsToday");
  return { id: await repo.createJournal(u.id, textOf(c.body)) };
});

router.patch<JournalSaved>("/api/journal/:id", async (c) => {
  const u = confirmed(poster(c));
  await throttle(`journal-edit:${u.id}`, 60, 3600);
  const j = await own(c);
  await repo.updateJournal(j.id, textOf(c.body));
  return { id: j.id };
});

// need() rather than poster(): suspended accounts may still take their own posts down.
router.delete<JournalDeleted>("/api/journal/:id", async (c) => {
  const j = await own(c);
  await repo.dropJournal(j.id);
  return { ok: true };
});
