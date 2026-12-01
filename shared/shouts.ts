import type { ItemType, Paged } from "./catalog";
import type { PublicUser } from "./users";

export type ShoutTarget = ItemType | "image";
export const SHOUT_REPLY_LIMIT = 10;

export type Shout = {
  id: number;
  body: string;
  createdAt: number;
  editedAt: number | null;
  author: PublicUser;
  parentId: number | null;
  deleted: boolean;
  replyCount: number;
};
export type ShoutList = Paged<Shout> & { enabled: boolean; canModerate: boolean };
export type ShoutPath = { id: number; page: number }[];
export type ShoutPosted = { id: number };
export type ShoutDeleted = { ok: true };
export type ShoutEdited = { ok: true };
