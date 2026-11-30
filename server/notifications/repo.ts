import { and, desc, eq, gte, inArray, sql } from "drizzle-orm";
import { alias } from "drizzle-orm/pg-core";
import { db } from "../db/client";
import { blocks, notifications, users } from "../db/schema";
import { first, now } from "../util";
import { mailNotice } from "./email";
import { cosmeticsFor, appearanceCols, styleCols, userAppearance } from "../users/appearance";
import { unreadCount } from "../auth/repo";
import { push } from "../realtime";
import type { Notification, NotificationEvent } from "../../shared/notifications";
import type { UserAppearance } from "../../shared/username-fonts";

// Replies name the wall's or journal's owner by id, so links follow renames instead of an alias that can lapse.
const owners = alias(users, "owners");

export async function notify(
  userId: number,
  type: string,
  actorId: number,
  { ownerId = null, ...data }: Record<string, unknown> & { ownerId?: number | null } = {},
  checked = false
): Promise<void> {
  if (userId === actorId) return;
  if (!checked) {
    const blocked = await first(
      db
        .select({ one: sql`1` })
        .from(blocks)
        .where(and(eq(blocks.blockerId, userId), eq(blocks.blockedId, actorId)))
        .limit(1)
    );
    if (blocked) return;
  }
  const added = db.$with("added").as(
    db
      .insert(notifications)
      .values({ userId, type, actorId, ownerId, data: JSON.stringify(data), createdAt: now() })
      .returning({
        id: notifications.id,
        type: notifications.type,
        data: notifications.data,
        read: notifications.read,
        createdAt: notifications.createdAt,
        actorId: notifications.actorId,
        ownerId: notifications.ownerId,
      })
  );
  const [notice] = await db
    .with(added)
    .select({
      id: added.id,
      type: added.type,
      data: added.data,
      read: added.read,
      createdAt: added.createdAt,
      actorId: users.id,
      username: users.username,
      ...styleCols,
      image: users.imageId,
      cosmetics: appearanceCols.cosmetics,
      owner: owners.username,
    })
    .from(added)
    .leftJoin(users, eq(users.id, added.actorId))
    .leftJoin(owners, eq(owners.id, added.ownerId));
  if (!notice) throw new Error("The notification was not stored");
  const event: NotificationEvent = {
    t: "notification",
    notification: shape(notice),
    unread: await unreadCount(userId),
  };
  push(userId, event);
  await mailNotice(userId, type, notice.username, notice.owner, data);
}

export const notifiedSince = async (userId: number, type: string, actorId: number, since: number): Promise<boolean> =>
  !!(await first(
    db
      .select({ one: sql`1` })
      .from(notifications)
      .where(
        and(
          eq(notifications.userId, userId),
          eq(notifications.type, type),
          eq(notifications.actorId, actorId),
          gte(notifications.createdAt, since)
        )
      )
      .limit(1)
  ));

type NotificationRow = Omit<UserAppearance, "usernameFont"> & { usernameFont: string | null } & {
  id: number;
  actorId: number | null;
  type: string;
  data: string;
  read: boolean;
  createdAt: number;
  username: string | null;
  image: string | null;
  owner: string | null;
};

const rows = () =>
  db
    .select({
      id: notifications.id,
      type: notifications.type,
      data: notifications.data,
      read: notifications.read,
      createdAt: notifications.createdAt,
      actorId: users.id,
      username: users.username,
      ...styleCols,
      image: users.imageId,
      owner: owners.username,
      total: sql<number>`count(*) over ()`,
    })
    .from(notifications)
    .leftJoin(users, eq(users.id, notifications.actorId))
    .leftJoin(owners, eq(owners.id, notifications.ownerId))
    .$dynamic();

export async function latestFor(
  userId: number,
  limit: number,
  offset: number
): Promise<{ items: NotificationRow[]; total: number }> {
  const list = await rows()
    .where(eq(notifications.userId, userId))
    .orderBy(desc(notifications.createdAt), desc(notifications.id))
    .limit(limit)
    .offset(offset);
  const actors = [...new Set(list.map((row) => row.actorId).filter((id): id is number => id !== null))];
  const equipped = await cosmeticsFor(actors);
  const items = list.map(({ total: _, ...row }) => ({
    ...row,
    cosmetics: row.actorId === null ? [] : (equipped.get(row.actorId) ?? []),
  }));
  return { items, total: list[0]?.total ?? (offset === 0 ? 0 : await countFor(userId)) };
}

export const countFor = (userId: number): Promise<number> => db.$count(notifications, eq(notifications.userId, userId));

function details(json: string): Record<string, unknown> {
  try {
    const v: unknown = JSON.parse(json);
    return typeof v === "object" && v !== null ? (v as Record<string, unknown>) : {};
  } catch {
    return {};
  }
}

export const shape = (n: NotificationRow): Notification => {
  const data = details(n.data);
  return {
    id: n.id,
    type: n.type,
    data: n.owner ? { ...data, owner: n.owner } : data,
    read: n.read,
    createdAt: n.createdAt,
    actor: { ...userAppearance(n), username: n.username, image: n.image },
  };
};

export async function markRead(userId: number, ids: number[]): Promise<void> {
  if (!ids.length) return;
  await db
    .update(notifications)
    .set({ read: true })
    .where(and(eq(notifications.userId, userId), inArray(notifications.id, ids)));
}
