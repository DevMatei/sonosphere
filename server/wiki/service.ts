import { bad, fail, missing, type Viewer } from "../http";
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
  return save(author, type, id, content, base);
}

export async function restore(author: Viewer, type: string, id: number, version: unknown, base: unknown) {
  if (typeof version !== "number" || !Number.isInteger(version) || version < 1 || version > 2147483647) {
    return bad("wikiRestoreVersionRequired");
  }
  return save(author, type, id, { version }, base);
}

async function save(author: Viewer, type: string, id: number, source: string | { version: number }, base: unknown) {
  if (typeof base !== "number" || !Number.isInteger(base) || base < 0) return bad("wikiBaseVersionRequired");
  const staff = allows(author, "content.manage");
  if (!staff && (await repo.wikiLock(type, id))) return fail(403, "wikiLockedByModerator");
  const result = await repo.addWikiVersion(type, id, source, author.id, base, staff);
  if (result === "locked") return fail(403, "wikiLockedByModerator");
  if (result === "conflict") return fail(409, "wikiChangedWhileEditing");
  if (result === "missing") return missing("itemNotFound");
  return result;
}
