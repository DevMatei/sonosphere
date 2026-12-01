import { findItem } from "../catalog/repo";
import { allows } from "../../shared/access";
import { pageOf } from "../moderation/repo";
import type { Item } from "../catalog/service";
import { bad, fail, missing, type Viewer } from "../http";
import { notify } from "../notifications/repo";
import { audit } from "../site/audit";
import { setting } from "../site/settings";
import { blockedEither } from "../users/repo";
import * as repo from "./repo";

export type ShoutTarget = Item | { type: "image"; row: { id: number } };

export function ownerOf(it: repo.ShoutWall): number | null {
  if (it.type === "user") return it.row.id;
  if (it.type === "journal") return it.row.userId;
  return null;
}

export const wallOpen = (it: repo.ShoutWall): boolean => it.type !== "user" || it.row.shoutsEnabled;

async function bodyOf(text: unknown): Promise<string> {
  const body = String(text || "").trim();
  const max = await setting("maxShoutLength");
  if (!body) bad("writeSomethingFirst");
  if (body.length > max) bad("postTooLong", { max });
  return body;
}

export async function post(
  author: Viewer,
  it: ShoutTarget,
  text: unknown,
  parentId: number | null = null
): Promise<number> {
  const body = await bodyOf(text);
  const owner = ownerOf(it);
  if (owner && owner !== author.id && (await blockedEither(owner, author.id))) fail(403, "cantPostHere");
  if (!wallOpen(it)) fail(403, "userTurnedOffTheirWall");
  const parent = parentId === null ? null : ((await repo.findShout(parentId)) ?? missing("postNotFound"));
  if (parent && (parent.targetType !== it.type || parent.targetId !== it.row.id)) bad("replySameWallPost");
  if (parent && (await blockedEither(parent.authorId, author.id))) fail(403, "cantReplyPost");
  const id = await repo.addShout(author.id, it.type, it.row.id, body, parentId);
  const notices: Promise<void>[] = [];
  const content = { body: body.slice(0, 140), shoutId: id };
  if (it.type === "user") notices.push(notify(it.row.id, "shout", author.id, { ...content, ownerId: it.row.id }, true));
  if (it.type === "journal") {
    notices.push(
      notify(
        it.row.userId,
        "comment",
        author.id,
        {
          ...content,
          journalId: it.row.id,
          title: it.row.title,
          ownerId: it.row.userId,
        },
        true
      )
    );
  }
  if (parent && parent.authorId !== owner) {
    if (it.type === "user")
      notices.push(
        notify(
          parent.authorId,
          "shout",
          author.id,
          {
            ...content,
            ownerId: it.row.id,
            reply: true,
          },
          true
        )
      );
    if (it.type === "journal")
      notices.push(
        notify(
          parent.authorId,
          "comment",
          author.id,
          {
            ...content,
            journalId: it.row.id,
            title: it.row.title,
            ownerId: it.row.userId,
            reply: true,
          },
          true
        )
      );
    if (it.type !== "user" && it.type !== "journal") {
      notices.push(
        pageOf(it.type, it.row.id).then(async (page) => {
          if (!page) return;
          await notify(
            parent.authorId,
            "shout",
            author.id,
            {
              ...content,
              reply: true,
              title: page.label,
              link: it.type === "artist" ? `${page.link}/+shoutbox` : page.link,
            },
            true
          );
        })
      );
    }
  }
  await Promise.all(notices);
  return id;
}

// Only the author may change what they wrote.
export async function edit(by: Viewer, s: repo.ShoutRow, text: unknown): Promise<void> {
  if (s.authorId !== by.id || s.deleted) fail(403, "cantEditPost");
  await repo.editShout(s.id, await bodyOf(text));
}

// The author or the owner of the profile or journal may delete a post; staff may delete any, and that is audited.
export async function remove(by: Viewer, s: repo.ShoutRow): Promise<void> {
  const mine =
    s.authorId === by.id ||
    (s.targetType === "user" && s.targetId === by.id) ||
    (s.targetType === "journal" && (await findItem("journal", s.targetId))?.userId === by.id);
  if (!mine && !allows(by, "content.manage")) fail(403, "cantDeletePost");
  await repo.deleteShout(s.id);
  if (mine) return;
  const page = await pageOf(s.targetType, s.targetId);
  await audit(by, {
    action: "shout.delete",
    targetType: "shout",
    targetId: s.id,
    label: `Shout on ${page?.label ?? "a page"}`,
    subjectId: s.authorId,
    data: { text: s.body.slice(0, 500) },
  });
}
