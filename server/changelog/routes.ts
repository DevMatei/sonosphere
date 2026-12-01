import type {
  Changelog,
  ChangelogCommits,
  ChangelogDeleted,
  ChangelogPost,
  ChangelogSaved,
  ChangelogText,
} from "../../shared/changelog";
import { adminOnly } from "../guards";
import { note } from "../admin/common";
import { bad, fail, missing, paging, Router, throttle, type Body } from "../http";
import { getHistory } from "./history";
import * as repo from "./repo";

export const router = new Router({ jsonOnly: true });

router.get<Changelog>("/api/changelog", async (c) => {
  const pg = paging(c.q, 10, 30);
  const [items, total] = await Promise.all([repo.posts(pg.limit, pg.offset), repo.postCount()]);
  return { items, total, limit: pg.limit };
});

router.get<ChangelogPost>("/api/changelog/:id", async (c) => {
  return (await repo.findPost(postId(c.params[0]!))) ?? missing("changelogPostNotFound");
});

router.get<ChangelogCommits>("/api/admin/changelog/commits", async (c) => {
  adminOnly(c, "changelog.manage");
  let entries;
  try {
    entries = await getHistory();
  } catch (error) {
    console.error("Unable to read changelog history", error);
    return fail(503, "changelogUnavailablePleaseTryAgain");
  }
  return { items: entries.slice(0, 30) };
});

router.get<ChangelogPost>("/api/admin/changelog/:id", async (c) => {
  adminOnly(c, "changelog.manage");
  return (await repo.findPost(postId(c.params[0]!))) ?? missing("changelogPostNotFound");
});

function postId(value: string) {
  const id = Number(value);
  if (!Number.isSafeInteger(id) || id < 1 || id > 2147483647) bad("invalidPost");
  return id;
}

function textOf(body: Body): ChangelogText {
  if (typeof body.title !== "string" || typeof body.body !== "string") return bad("enterTitlePost");
  const title = body.title.trim();
  const text = body.body.trim();
  if (!title || title.length > 120) bad("useTitleBetween1120");
  if (text.length < 10 || text.length > 20000) bad("postsNeedBetween1020");
  return { title, body: text };
}

router.post<ChangelogSaved>("/api/admin/changelog", async (c) => {
  const user = adminOnly(c, "changelog.manage");
  await throttle(`changelog-write:${user.id}`, 60, 3600);
  return (await repo.savePost(c.actor ?? user, textOf(c.body)))!;
});

router.patch<ChangelogSaved>("/api/admin/changelog/:id", async (c) => {
  const user = adminOnly(c, "changelog.manage");
  await throttle(`changelog-write:${user.id}`, 60, 3600);
  return (
    (await repo.savePost(c.actor ?? user, textOf(c.body), postId(c.params[0]!))) ?? missing("changelogPostNotFound")
  );
});

router.post<ChangelogDeleted>("/api/admin/changelog/:id/delete", async (c) => {
  const user = adminOnly(c, "changelog.manage");
  const post = (await repo.findPost(postId(c.params[0]!))) ?? missing("changelogPostNotFound");
  await repo.deletePost(c.actor ?? user, post, note(c));
  return { ok: true };
});
