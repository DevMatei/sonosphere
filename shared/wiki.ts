export type WikiVersion = { content: string; version: number; createdAt: number; author: string | null };

export type WikiRevision = { id: number; version: number; content: string; createdAt: number; author: string | null };
/** `more` says older versions exist: ask again with `before` set to the oldest version shown. */
export type WikiHistory = { versions: (WikiRevision & { truncated?: boolean })[]; locked: boolean; more: boolean };
export type WikiSaved = { wiki: WikiVersion | null };
