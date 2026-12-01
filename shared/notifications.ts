import type { Paging } from "./users";
import { EVENT_CHANGE } from "./event-notifications";

export const INBOX_FILTERS = ["all", "unread", "messages", "activity"] as const;
export type InboxFilter = (typeof INBOX_FILTERS)[number];
export const isInboxFilter = (value: unknown): value is InboxFilter => INBOX_FILTERS.some((filter) => filter === value);
export type Notification = {
  id: number;
  type: string;
  data: Record<string, unknown>;
  read: boolean;
  createdAt: number;
  actor: UserAppearance & { username: string | null; image: string | null };
};
export type Notifications = { items: Notification[]; total: number } & Paging;
export type NotificationEvent = { t: "notification"; notification: Notification; unread: number };
export const EMAIL_KINDS = [
  ["follow", "Someone follows you"],
  ["shout", "Someone writes on your wall"],
  ["comment", "Someone comments on your journal"],
  ["message", "Someone sends you a message"],
  [EVENT_CHANGE, "An event you’re following changes"],
] as const;
export type EmailKind = (typeof EMAIL_KINDS)[number][0];
export const EMAIL_MODES = [
  ["instant", "As it happens"],
  ["daily", "Daily digest"],
  ["weekly", "Weekly digest"],
  ["off", "Never"],
] as const;
export type NotificationsRead = { ok: true; unread: number };
import type { UserAppearance } from "./username-fonts";
