import { bad, fail, type Viewer } from "../http";
import { allows } from "../../shared/access";
import type { WikiVersion } from "../../shared/wiki";
import * as repo from "./repo";

export async function edit(
  author: Viewer,
  type: string,
  id: number,
  text: unknown,
  base: unknown
): Promise<WikiVersion> {
  const content = String(text || "")
    .trim()
    .slice(0, 20000);
  if (content.length < 10) bad("wikiTextNeedsLeast10");
  if (!Number.isInteger(base) || (base as number) < 0) bad("wikiBaseVersionRequired");
  if (!allows(author, "content.manage") && (await repo.wikiLock(type, id))) fail(403, "wikiLockedByModerator");
  const staff = allows(author, "content.manage");
  const result = await repo.addWikiVersion(type, id, content, author.id, base as number, staff);
  if (result === "locked") return fail(403, "wikiLockedByModerator");
  if (result === "conflict") return fail(409, "wikiChangedWhileEditing");
  return result;
}
