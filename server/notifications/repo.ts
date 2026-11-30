import { and, desc, eq, gte, inArray, sql, type SQL } from "drizzle-orm";
import { alias } from "drizzle-orm/pg-core";
import { db } from "../db/client";
import { blocks, notifications, users } from "../db/schema";
import { first, now } from "../util";
import { mailNotice } from "./email";
import { cosmeticsFor, styleCols, userAppearance } from "../users/appearance";
import { unreadCount } from "../auth/repo";
import { push } from "../realtime";
import type { Notification, NotificationEvent } from "../../shared/notifications";
import type { UserAppearance } from "../../shared/username-fonts";

// Replies name the wall's or journal's owner by id, so links follow renames instead of an alias that can lapse.
const owners = alias(users, "owners");
const ownerJoin = (data: SQL | typeof notifications.data | string) => sql`(${data}::jsonb->>'ownerId')::int`;

export async function notify(userId: number, type: string, actorId: number, data: object = {}): Promise<void> {
  if (userId === actorId) return;
  const blocked = await first(
    db
      .select({ one: sql`1` })
      .from(blocks)
      .where(and(eq(blocks.blockerId, userId), eq(blocks.blockedId, actorId)))
      .limit(1)
  );
  if (blocked) return;
  const [added] = await db
    .insert(notifications)
    .values({ userId, type, actorId, data: JSON.stringify(data), createdAt: now() })
    .returning({
      id: notifications.id,
      type: notifications.type,
      data: notifications.data,
      read: notifications.read,
      createdAt: notifications.createdAt,
    });
  const [actor] = await db
    .select({
      actorId: users.id,
      username: users.username,
      ...styleCols,
      image: users.imageId,
      owner: owners.username,
    })
    .from(users)
    .leftJoin(owners, eq(owners.id, ownerJoin(added!.data)))
    .where(eq(users.id, actorId));
  const equipped = await cosmeticsFor([actorId]);
  const event: NotificationEvent = {
    t: "notification",
    notification: shape({ ...added!, ...actor!, cosmetics: equipped.get(actorId) ?? [] }),
    unread: await unreadCount(userId),
  };
  push(userId, event);
  await mailNotice(userId, type, actor!.username, actor!.owner, data as Record<string, unknown>);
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
    })
    .from(notifications)
    .leftJoin(users, eq(users.id, notifications.actorId))
    .leftJoin(owners, eq(owners.id, ownerJoin(notifications.data)))
    .$dynamic();

export async function latestFor(userId: number, limit: number, offset: number): Promise<NotificationRow[]> {
  const list = await rows()
    .where(eq(notifications.userId, userId))
    .orderBy(desc(notifications.createdAt), desc(notifications.id))
    .limit(limit)
    .offset(offset);
  const actors = list.map((row) => row.actorId).filter((id): id is number => id !== null);
  const equipped = await cosmeticsFor(actors);
  return list.map((row) => ({
    ...row,
    cosmetics: row.actorId === null ? [] : (equipped.get(row.actorId) ?? []),
  }));
}

export const countFor = (userId: number): Promise<number> => db.$count(notifications, eq(notifications.userId, userId));

function details(json: string): Record<string, unknown> {
  const v: unknown = JSON.parse(json);
  return typeof v === "object" && v !== null ? (v as Record<string, unknown>) : {};
}

export const shape = (n: NotificationRow): Notification => ({
  id: n.id,
  type: n.type,
  data: n.owner ? { ...details(n.data), owner: n.owner } : details(n.data),
  read: n.read,
  createdAt: n.createdAt,
  actor: { ...userAppearance(n), username: n.username, image: n.image },
});

export async function markRead(userId: number, ids: number[]): Promise<void> {
  if (!ids.length) return;
  await db
    .update(notifications)
    .set({ read: true })
    .where(and(eq(notifications.userId, userId), inArray(notifications.id, ids)));
}
