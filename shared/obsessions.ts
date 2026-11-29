import type { Paging } from "./users";
export type Obsession = {
  id: number;
  comment: string;
  createdAt: number;
  trackId: number;
  title: string;
  duration: number;
  artist: string;
  album: string | null;
  image: string | null;
  loved: number;
};
export type Obsessions = { items: Obsession[]; total: number } & Paging;
export type ObsessionCreated = { id: number };
export type ObsessionRemoved = { ok: true };
