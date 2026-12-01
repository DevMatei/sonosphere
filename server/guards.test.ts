import { expect, mock, test } from "bun:test";
import type { Ctx, HttpError as HttpErrorType, Viewer } from "./http";

mock.module("./db/client", () => ({
  db: {},
  pg: {},
  databaseUrl: "postgres://unused",
  preflight: false,
  transact: async () => {
    throw new Error("unexpected transaction");
  },
  retrySql: async () => {
    throw new Error("unexpected query");
  },
  transactRetry: async () => {
    throw new Error("unexpected transaction");
  },
}));

const { adminOnly, confirmed, need, owner, permitted, poster, staff } = await import("./guards");
const { HttpError } = await import("./http");

const viewer = (overrides: Partial<Viewer> = {}): Viewer =>
  ({
    id: 7,
    username: "listener",
    isAdmin: false,
    role: "user",
    banned: false,
    suspended: false,
    emailVerifiedAt: 1,
    ...overrides,
  }) as Viewer;

const ctx = (user: Viewer | null, actor: Viewer | null = user): Ctx => ({
  req: new Request("https://sonosphere.test/api/test"),
  url: new URL("https://sonosphere.test/api/test"),
  q: new URLSearchParams(),
  user,
  actor,
  body: {},
  params: [],
  headers: new Headers(),
});

function guardError(fn: () => unknown): HttpErrorType {
  try {
    fn();
  } catch (error) {
    if (error instanceof HttpError) return error;
    throw error;
  }
  throw new Error("expected the guard to reject");
}

test("the guards return the active viewer on their happy paths", () => {
  const member = viewer();
  const moderator = viewer({ id: 2, username: "mod", isAdmin: true, role: "moderator" });
  const admin = viewer({ id: 1, username: "admin", isAdmin: true, role: "admin" });

  expect(need(ctx(member))).toBe(member);
  expect(poster(ctx(member))).toBe(member);
  expect(owner(ctx(member))).toBe(member);
  expect(staff(ctx(moderator))).toBe(moderator);
  expect(adminOnly(ctx(admin))).toBe(admin);
  expect(confirmed(member)).toBe(member);
});

test("every guard rejects an anonymous request with needLogin", () => {
  const anonymous = ctx(null, null);
  for (const guard of [need, poster, owner, staff, adminOnly]) {
    const error = guardError(() => guard(anonymous));
    expect(error.status).toBe(401);
    expect(error.key).toBe("needLogin");
  }
});

test("poster rejects suspended accounts while need still lets them listen", () => {
  const suspended = viewer({ suspended: true });
  expect(need(ctx(suspended))).toBe(suspended);

  const error = guardError(() => poster(ctx(suspended)));
  expect(error.status).toBe(403);
  expect(error.key).toBe("accountSuspendedFromPosting");
});

test("owner rejects an impersonated viewer with notWhileImpersonating", () => {
  const actor = viewer({ id: 1, username: "admin", isAdmin: true, role: "admin" });
  const target = viewer({ id: 8, username: "target" });
  const error = guardError(() => owner(ctx(target, actor)));
  expect(error.status).toBe(403);
  expect(error.key).toBe("notWhileImpersonating");

  const sameId = viewer({ id: actor.id });
  expect(owner(ctx(sameId, actor))).toBe(sameId);
});

test("staff rejects regular members with staffOnly and accepts moderators", () => {
  const member = viewer();
  const error = guardError(() => staff(ctx(member)));
  expect(error.status).toBe(403);
  expect(error.key).toBe("staffOnly");

  const moderator = viewer({ isAdmin: true, role: "moderator" });
  expect(staff(ctx(moderator))).toBe(moderator);
});

test("a banned admin is not staff", () => {
  const banned = viewer({ isAdmin: true, role: "admin", banned: true });
  const error = guardError(() => staff(ctx(banned)));
  expect(error.status).toBe(403);
  expect(error.key).toBe("staffOnly");
});

test("adminOnly uses staffOnly for non-staff and adminsOnly for moderators", () => {
  const memberError = guardError(() => adminOnly(ctx(viewer())));
  expect(memberError.status).toBe(403);
  expect(memberError.key).toBe("staffOnly");

  const moderatorError = guardError(() => adminOnly(ctx(viewer({ isAdmin: true, role: "moderator" }))));
  expect(moderatorError.status).toBe(403);
  expect(moderatorError.key).toBe("adminsOnly");
});

test("confirmed requires a verified email unless the account is staff", () => {
  const unverified = viewer({ emailVerifiedAt: null });
  const error = guardError(() => confirmed(unverified));
  expect(error.status).toBe(403);
  expect(error.key).toBe("confirmEmailFirst");

  const verified = viewer({ emailVerifiedAt: 1 });
  expect(confirmed(verified)).toBe(verified);

  const staffUnverified = viewer({ emailVerifiedAt: null, isAdmin: true, role: "admin" });
  expect(confirmed(staffUnverified)).toBe(staffUnverified);
});

test("permissions use the effective viewer and reject banned owners", () => {
  const user = viewer({ access: { owner: false, roles: [], permissions: ["users.suspend"] } });
  expect(permitted(ctx(user), "users.suspend")).toBe(user);
  expect(guardError(() => permitted(ctx(user), "users.ban")).status).toBe(403);
  const banned = viewer({ banned: true, access: { owner: true, roles: [], permissions: [] } });
  expect(guardError(() => permitted(ctx(banned), "users.ban")).status).toBe(403);
});
