import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { eq } from "drizzle-orm";
import postgres from "postgres";
import type { DmGroupPage, DmGroupSent, DmSent, DmThreadPage } from "../shared/dm";
import type { Notifications } from "../shared/notifications";
import type { ItemTags } from "../shared/tags";
import { artists, auditLog, eventAttendance, reports, sessions, users } from "./db/schema";
import type { Router } from "./http";
import { digest, now } from "./util";

const testUrl = process.env.SONOSPHERE_SOCIAL_TEST_URL;
let database: typeof import("./db/client") | undefined;
let router: Router;

type Person = { id: number; username: string; token: string };
type Role = "user" | "moderator" | "admin";

async function startSession(userId: number) {
  const token = crypto.randomUUID().replaceAll("-", "");
  await database!.db.insert(sessions).values({ userId, token: digest(token), createdAt: now() });
  return token;
}

async function person(role: Role = "user"): Promise<Person> {
  const { db } = database!;
  const username = `test${crypto.randomUUID().slice(0, 8)}`;
  const timestamp = now();
  const [user] = await db
    .insert(users)
    .values({
      username,
      usernameNorm: username,
      email: `${username}@example.test`,
      passwordHash: "unused",
      registeredAt: timestamp - 30 * 86_400,
      emailVerifiedAt: timestamp,
      emailNotify: "off",
      dmPolicy: "requests",
      isAdmin: role !== "user",
      role,
    })
    .returning({ id: users.id });
  if (role !== "user")
    await database!.pg`INSERT INTO access_user_roles (user_id, role_id)
    SELECT ${user.id}, id FROM access_roles WHERE system = ${role}`;
  return { ...user, username, token: await startSession(user.id) };
}

async function request<T = unknown>(
  path: string,
  viewer: Person | null,
  { method = "GET", body, status = 200 }: { method?: string; body?: object; status?: number } = {}
): Promise<T> {
  const headers = new Headers();
  if (body) headers.set("Content-Type", "application/json");
  if (viewer) headers.set("Cookie", `sid=${viewer.token}`);
  const response = await router.handle(
    new Request(`http://localhost/api${path}`, {
      method,
      headers,
      body: body && JSON.stringify(body),
    })
  );
  const result = await response.json();
  expect(response.status, `${method} ${path}: ${JSON.stringify(result)}`).toBe(status);
  return result as T;
}

const post = <T = unknown>(path: string, viewer: Person, body: object = {}, status = 200) =>
  request<T>(path, viewer, { method: "POST", body, status });

const send = (from: Person, to: Person, body: string) => post<DmSent>("/dm/send", from, { to: to.username, body });

async function connect(from: Person, to: Person) {
  const { thread } = await send(from, to, "Hello from the integration suite");
  await post(`/dm/thread/${thread.id}/accept`, to);
}

describe.skipIf(!testUrl)("social API with PostgreSQL", () => {
  beforeAll(async () => {
    const url = new URL(testUrl!);
    if (
      url.protocol !== "postgres:" ||
      url.hostname !== "127.0.0.1" ||
      url.pathname !== "/sonosphere_social_test" ||
      url.search
    ) {
      throw new Error("Use an empty local PostgreSQL database named sonosphere_social_test");
    }
    const connection = postgres(url.href, { max: 1 });
    try {
      const [{ tables }] = await connection`select count(*)::int as tables from information_schema.tables
        where table_schema not in ('pg_catalog', 'information_schema')`;
      if (tables) throw new Error("The social integration suite requires an empty database");
    } finally {
      await connection.end();
    }

    process.env.DATABASE_URL = url.href;
    process.env.NODE_ENV = "production";
    process.env.TURNSTILE_SITE_KEY = "";
    process.env.VALKEY_URL = "";
    process.env.MIGRATIONS = "";
    database = await import("./db/client");
    const { Router } = await import("./http");
    const routes = await Promise.all([
      import("./users/routes"),
      import("./blocks/routes"),
      import("./notifications/routes"),
      import("./dm/routes"),
      import("./journals/routes"),
      import("./events/routes"),
      import("./tags/routes"),
      import("./reports/routes"),
      import("./admin/users"),
    ]);
    router = new Router().include(...routes.map((route) => route.router));
  }, 30_000);

  afterAll(async () => {
    await database?.pg.end();
  });

  test("parallel follows create one notification, and read updates only touch selected notifications owned by the caller", async () => {
    const [follower, recipient, outsider] = await Promise.all([person(), person(), person()]);
    const body = { username: recipient.username };
    await Promise.all([post("/follow", follower, body), post("/follow", follower, body)]);
    await post("/follow", outsider, { username: follower.username });
    const inbox = (viewer: Person) => request<Notifications>("/notifications", viewer);
    const { items } = await inbox(recipient);
    expect(items).toHaveLength(1);
    expect(items[0]).toMatchObject({ type: "follow", actor: { username: follower.username }, read: false });

    await post("/follow", outsider, body);
    const foreign = (await inbox(follower)).items[0];
    await Promise.all([
      post("/notifications/read", recipient, { ids: [items[0].id, foreign.id] }),
      post("/notifications/read", outsider, { ids: [items[0].id] }),
    ]);
    const updated = await inbox(recipient);
    expect(updated.items.find((item) => item.id === items[0].id)?.read).toBe(true);
    expect(updated.items.find((item) => item.actor.username === outsider.username)?.read).toBe(false);
    expect((await inbox(follower)).items[0].read).toBe(false);

    await post("/follow", follower, { ...body, follow: false });
    await post("/block", recipient, { username: follower.username });
    await post("/follow", follower, body, 403);
    expect((await inbox(recipient)).total).toBe(2);
  });

  test("direct message requests require recipient acceptance; outsiders cannot read or report messages", async () => {
    const [sender, recipient, outsider] = await Promise.all([person(), person(), person()]);
    const { thread, message } = await send(sender, recipient, "A private first message");
    const path = `/dm/thread/${thread.id}`;
    const report = { type: "dm", id: message.id, reason: "spam" };
    expect(thread.status).toBe("request");
    await request(path, outsider, { status: 404 });
    await post("/reports", outsider, report, 404);
    await post("/reports", sender, report, 400);
    const attempted = await post<Pick<DmSent, "thread">>(`${path}/accept`, sender);
    expect(attempted.thread.status).toBe("request");
    await post(`${path}/accept`, recipient);
    await Promise.all([post("/reports", recipient, report), post("/reports", recipient, report)]);

    const reply = await post<DmSent>("/dm/send", recipient, { thread: thread.id, body: "A reply" });
    await Promise.all([
      post(`${path}/read`, sender, { upTo: reply.message.id }),
      post(`${path}/read`, sender, { upTo: message.id }),
    ]);
    const page = await request<DmThreadPage>(path, recipient);
    expect(page.thread).toMatchObject({ status: "active", seen: reply.message.id });
    expect(page.messages.map((item) => item.body)).toEqual([message.body, reply.message.body]);
    await request(`/dm/message/${message.id}`, sender, { method: "DELETE" });

    const filed = await database!.db.select().from(reports).where(eq(reports.targetId, message.id));
    expect(filed).toHaveLength(1);
    expect(filed[0]).toMatchObject({ reporterId: recipient.id, status: "open" });
    expect(JSON.parse(filed[0].snapshot).text).toStartWith(message.body);
  });

  test("group history is membership scoped and hides messages between blocked members", async () => {
    const [owner, member, other, outsider] = await Promise.all([person(), person(), person(), person()]);
    await connect(owner, member);
    await connect(owner, other);
    const { group } = await post<DmGroupSent>("/dm/group", owner, {
      title: "Listening group",
      users: [member.id, other.id],
    });
    const path = `/dm/group/${group.id}`;
    const { message } = await post<DmGroupSent>(`${path}/send`, owner, { body: "Members only" });
    const history = (viewer: Person) => request<DmGroupPage>(path, viewer);
    expect((await history(member)).messages.map((item) => item.id)).toContain(message.id);
    await request(path, outsider, { status: 404 });
    await post(`${path}/title`, member, { title: "Unauthorized rename" }, 403);

    await post("/block", member, { username: owner.username });
    expect((await history(member)).messages.map((item) => item.id)).not.toContain(message.id);
    expect((await history(other)).messages.map((item) => item.id)).toContain(message.id);
    await request(`${path}/members/${member.id}`, owner, { method: "DELETE" });
    await request(path, member, { status: 404 });
    await post(`${path}/send`, member, { body: "After removal" }, 404);
  });

  test("journal visibility and edit permissions track moderation and account bans", async () => {
    const [author, visitor, moderator, admin] = await Promise.all([
      person(),
      person(),
      person("moderator"),
      person("admin"),
    ]);
    const entry = { title: "Listening notes", body: "A public journal entry." };
    const { id } = await post<{ id: number }>("/journal", author, entry);
    const path = `/journal/${id}`;
    const userPath = `/admin/users/${author.username}`;
    expect(await request(path, null)).toMatchObject(entry);
    await request(path, visitor, { method: "PATCH", body: { ...entry, title: "Changed" }, status: 404 });

    await post(`${userPath}/suspend`, visitor, {}, 403);
    await post(`${userPath}/suspend`, moderator, { note: "Moderation test" });
    await post("/journal", author, entry, 403);
    await post(`${userPath}/ban`, moderator, {}, 403);
    await post(`${userPath}/ban`, admin, { note: "Admin test" });
    await request(path, null, { status: 404 });
    await request(`/user/journal?name=${author.username}`, visitor, { status: 404 });
    expect(await request(path, moderator)).toMatchObject(entry);

    await post(`${userPath}/ban`, admin, { banned: false });
    await request(path, author, { method: "DELETE", status: 401 });
    author.token = await startSession(author.id);
    await request(path, author, { method: "DELETE" });
    await request(path, visitor, { status: 404 });
    const audit = await database!.db.select().from(auditLog).where(eq(auditLog.subjectId, author.id));
    expect(audit.map(({ actorId, action, note }) => ({ actorId, action, note }))).toEqual(
      expect.arrayContaining([
        { actorId: moderator.id, action: "user.suspend", note: "Moderation test" },
        { actorId: admin.id, action: "user.ban", note: "Admin test" },
        { actorId: admin.id, action: "user.unban", note: "" },
      ])
    );
    expect(audit).toHaveLength(3);
  });

  test("parallel RSVP changes leave one registration per attendee and only the creator may edit or delete", async () => {
    const [creator, attendee] = await Promise.all([person(), person()]);
    const event = {
      title: "Listening party",
      artists: ["Test Ensemble"],
      venue: "Test Hall",
      city: "Paris",
      country: "France",
      timezone: "Europe/Paris",
      when: "2035-04-05T19:00",
    };
    const { id } = await post<{ id: number }>("/events", creator, event);
    const path = `/event/${id}`;
    await request(path, attendee, { method: "PATCH", body: event, status: 403 });
    await request(path, attendee, { method: "DELETE", status: 403 });
    await Promise.all([
      post(`${path}/attend`, attendee, { status: "interested" }),
      post(`${path}/attend`, attendee, { status: "going" }),
    ]);
    const entries = await database!.db.select().from(eventAttendance).where(eq(eventAttendance.eventId, id));
    expect(entries).toHaveLength(2);
    expect(entries.find((entry) => entry.userId === creator.id)?.status).toBe("going");
    expect(entries.find((entry) => entry.userId === attendee.id)?.status).toMatch(/^(interested|going)$/);
    await post(`${path}/attend`, attendee, { status: "going" });
    await request(`${path}/attend`, attendee, { method: "POST", body: { status: "unknown" }, status: 400 });
    await request(`${path}/attend`, attendee, { method: "POST", body: {}, status: 400 });
    expect(await request(path, null)).toMatchObject({
      attendees: {
        going: expect.arrayContaining([expect.objectContaining({ username: attendee.username })]),
        interested: [],
      },
    });
    await post(`${path}/attend`, attendee, { status: null });
    expect(await request(path, null)).toMatchObject({
      attendees: { going: [{ username: creator.username }], interested: [] },
    });
    await request(path, creator, { method: "DELETE" });
    await request(path, null, { status: 404 });
  });

  test("parallel normalized tag additions deduplicate per user and removals preserve other users' tags", async () => {
    const [first, second] = await Promise.all([person(), person()]);
    const [{ id }] = await database!.db
      .insert(artists)
      .values({
        name: "Tag Test Artist",
        nameNorm: "tag test artist",
        createdAt: now(),
      })
      .returning({ id: artists.id });
    const item = { type: "artist", id };
    await Promise.all([
      post("/tags", first, { ...item, tags: ["Ambient", "ambient"] }),
      post("/tags", first, { ...item, tags: ["AMBIENT"] }),
    ]);
    expect(await post<ItemTags>("/tags", second, { ...item, tags: ["ambient"] })).toEqual({
      tags: [{ name: "ambient", count: 2 }],
      myTags: ["ambient"],
    });
    expect(await post<ItemTags>("/tags/remove", first, { ...item, tag: "Ambient" })).toEqual({
      tags: [{ name: "ambient", count: 1 }],
      myTags: [],
    });
  });
});
