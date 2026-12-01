import { DM_SEARCH_MAX, type DmSearchHit, type DmSearchPage } from "../../shared/dm";
import { fail } from "../http";

const PAGE_SIZE = 25;
export const MESSAGE_END = 2 ** 31;

export function messageCursor(value: string | null, fallback: number): number {
  if (value === null) return fallback;
  const id = Number(value);
  if (!Number.isInteger(id) || id <= 0 || id >= MESSAGE_END) return fail(400, "invalidMessageSearch");
  return id;
}

export async function searchPage(
  query: string,
  find: (pattern: string, limit: number) => PromiseLike<DmSearchHit[]>
): Promise<DmSearchPage> {
  const term = query.trim().normalize("NFC");
  if (!term || term.length > DM_SEARCH_MAX || term.includes("\0")) return fail(400, "invalidMessageSearch");
  const hits = await find(`%${term.replace(/[\\%_]/g, "\\$&")}%`, PAGE_SIZE + 1);
  return { hits: hits.slice(0, PAGE_SIZE), more: hits.length > PAGE_SIZE };
}

export async function messageContext<M extends { id: number; deletedAt: number | null; event?: string | null }>(
  anchor: number,
  find: (after: number, before: number | undefined, limit: number, ascending?: boolean) => PromiseLike<M[]>,
  cleared: number,
  visible?: (rows: M[]) => Promise<M[]>
) {
  if (anchor <= cleared) return fail(404, "messageNotFound");
  const [earlier, later] = await Promise.all([
    find(cleared, anchor, PAGE_SIZE + 1),
    find(anchor - 1, undefined, PAGE_SIZE + 1, true),
  ]);
  const selected = later[0];
  if (selected?.id !== anchor || selected.deletedAt !== null || selected.event) return fail(404, "messageNotFound");
  const rows = [...earlier.slice(0, PAGE_SIZE).reverse(), ...later];
  const messages = visible ? await visible(rows) : rows;
  if (!messages.some((m) => m.id === anchor)) return fail(404, "messageNotFound");
  return { messages, more: earlier.length > PAGE_SIZE };
}
