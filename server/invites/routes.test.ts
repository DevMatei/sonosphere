import { beforeEach, expect, mock, test } from "bun:test";
import type { Viewer } from "../http";

const member = {
  id: 7,
  username: "member",
  emailVerifiedAt: 1,
  banned: false,
  suspended: false,
  role: "user",
  isAdmin: false,
} as Viewer;

const state = {
  user: member as Viewer | null,
  actor: member as Viewer | null,
  found: null as (Viewer & { username?: string }) | null,
  leaders: [] as unknown[],
  invited: 3,
  savedTokens: [] as unknown[][],
  consumed: [] as unknown[][],
  madeTokens: [] as number[],
  readTokens: [] as string[],
  readToken: null as { inviterId: number; hash: string } | null,
  activeToken: true,
};

mock.module("../auth/session", () => ({
  viewerOf: async () => ({ user: state.user, actor: state.actor }),
  impersonating: (user: Viewer | null, actor: Viewer | null) => !!user && !!actor && user.id !== actor.id,
  tokenOf: () => "",
  SECURE: "; Secure",
}));
mock.module("../site/roles", () => ({
  isStaff: (u: Viewer | null) => !!u && !u.banned && (u.isAdmin || u.role === "moderator"),
  isAdmin: (u: Viewer | null) => !!u && !u.banned && u.isAdmin,
  configAdminClaims: async () => new Map(),
  configAdminIds: async () => [],
  configAdmins: async () => [],
  syncAdmins: async () => {},
}));
mock.module("../site/audit", () => ({ audit: async () => {}, auditTx: async () => {} }));
mock.module("../mail", () => ({ SITE_URL: "https://sonosphere.test" }));
mock.module("../users/repo", () => ({
  findByName: async (name: string) => {
    state.readTokens.push(`find:${name}`);
    return state.found;
  },
  publicUser: (u: Viewer) => ({ id: u.id, username: u.username }),
}));
mock.module("../kv", () => ({
  attempt: async () => true,
  hits: async () => 0,
  hitWindows: async () => 0,
  rateWindows: async () => [],
}));
mock.module("./repo", () => ({
  leaders: async (limit: number) => {
    state.readTokens.push(`leaders:${limit}`);
    return state.leaders;
  },
  inviteCount: async (userId: number) => {
    state.readTokens.push(`count:${userId}`);
    return state.invited;
  },
  saveToken: async (...args: unknown[]) => {
    state.savedTokens.push(args);
  },
  hasToken: async (hash: string, inviterId: number) => {
    state.readTokens.push(`active:${hash}:${inviterId}`);
    return state.activeToken;
  },
  consumeToken: async (...args: unknown[]) => {
    state.consumed.push(args);
  },
}));
mock.module("./token", () => ({
  INVITE_KEEP: 1000,
  makeInviteToken: (inviterId: number) => {
    state.madeTokens.push(inviterId);
    return { token: "token-value", hash: "token-hash", expiresAt: 123 };
  },
  readInviteToken: (token: string) => {
    state.readTokens.push(`token:${token}`);
    return state.readToken;
  },
}));

const { creditInvite, inviteLink, router } = await import("./routes");

function request(path: string, method = "GET", body?: Record<string, unknown>, cookies?: string) {
  return router.handle(
    new Request(`https://sonosphere.test${path}`, {
      method,
      headers: {
        ...(body ? { "content-type": "application/json" } : {}),
        ...(cookies ? { cookie: cookies } : {}),
      },
      body: body ? JSON.stringify(body) : undefined,
    })
  );
}

beforeEach(() => {
  state.user = member;
  state.actor = member;
  state.found = { ...member, username: "member" } as Viewer;
  state.leaders = [
    { id: 1, username: "one", invited: 4 },
    { id: 2, username: "two", invited: 2 },
  ];
  state.invited = 3;
  state.savedTokens = [];
  state.consumed = [];
  state.madeTokens = [];
  state.readTokens = [];
  state.readToken = null;
  state.activeToken = true;
});

test("builds an invite link from the site address and encoded username", () => {
  expect(inviteLink("Jane Doe")).toBe("https://sonosphere.test/invite/Jane%20Doe");
});

test("the invite board lists leaders and the viewer's own count", async () => {
  const response = await request("/api/invites");

  expect(response.status).toBe(200);
  expect(await response.json()).toEqual({
    items: state.leaders,
    mine: { link: "https://sonosphere.test/invite/member", invited: 3 },
  });
  expect(state.readTokens).toEqual(["leaders:50", "count:7"]);
});

test("the invite board is readable anonymously without an own count", async () => {
  state.user = null;
  state.actor = null;

  const response = await request("/api/invites");

  expect(response.status).toBe(200);
  expect(await response.json()).toEqual({ items: state.leaders, mine: null });
  expect(state.readTokens).toEqual(["leaders:50"]);
});

test("a member reads their own invite count", async () => {
  const response = await request("/api/invites/mine");

  expect(response.status).toBe(200);
  expect(await response.json()).toEqual({ link: "https://sonosphere.test/invite/member", invited: 3 });
});

test("an anonymous visitor cannot read their own invite count", async () => {
  state.user = null;
  state.actor = null;

  expect((await request("/api/invites/mine")).status).toBe(401);
});

test("an anonymous visitor receives a one-time invite cookie", async () => {
  state.user = null;
  state.actor = null;

  const response = await request("/api/invites/member");

  expect(response.status).toBe(200);
  expect(await response.json()).toEqual({ inviter: { id: 7, username: "member" } });
  expect(state.madeTokens).toEqual([7]);
  expect(state.savedTokens).toEqual([["token-hash", 7, 123]]);
  expect(response.headers.get("set-cookie")).toBe(
    "invite=token-value; Path=/api; HttpOnly; SameSite=Lax; Max-Age=1000; Secure"
  );
});

test("revisiting the same invite reuses the active cookie without extending it", async () => {
  state.user = null;
  state.actor = null;

  const first = await request("/api/invites/member");
  const existing = first.headers.get("set-cookie")!.split(";")[0]!;
  state.readToken = { inviterId: 7, hash: "token-hash" };
  const second = await request("/api/invites/member", "GET", undefined, existing);

  expect(second.status).toBe(200);
  expect(second.headers.get("set-cookie")).toBeNull();
  expect(state.readTokens).toContain("active:token-hash:7");
  expect(state.madeTokens).toEqual([7]);
  expect(state.savedTokens).toEqual([["token-hash", 7, 123]]);
});

test.each([
  { reason: "unreadable or expired", token: null, checked: false },
  { reason: "for another inviter", token: { inviterId: 5, hash: "old-hash" }, checked: false },
  { reason: "missing from active tokens", token: { inviterId: 7, hash: "old-hash" }, checked: true },
])("replaces a cookie that is $reason", async ({ token, checked }) => {
  state.user = null;
  state.actor = null;
  state.readToken = token;
  state.activeToken = false;

  const response = await request("/api/invites/member", "GET", undefined, "invite=old-token");

  expect(response.status).toBe(200);
  expect(response.headers.get("set-cookie")).toStartWith("invite=token-value;");
  expect(state.readTokens.includes("active:old-hash:7")).toBe(checked);
  expect(state.savedTokens).toEqual([["token-hash", 7, 123]]);
});

test("a signed-in visitor can view an inviter without receiving a cookie", async () => {
  const response = await request("/api/invites/member");

  expect(response.status).toBe(200);
  expect(state.madeTokens).toEqual([]);
  expect(state.savedTokens).toEqual([]);
  expect(response.headers.get("set-cookie")).toBeNull();
});

test("a missing or banned inviter is not found", async () => {
  state.user = null;
  state.actor = null;

  state.found = null;
  expect((await request("/api/invites/missing")).status).toBe(404);

  state.found = { ...member, banned: true } as Viewer;
  expect((await request("/api/invites/member")).status).toBe(404);
  expect(state.madeTokens).toEqual([]);
});

test("an invite lookup decodes the username before searching", async () => {
  state.user = null;
  state.actor = null;

  await request("/api/invites/Jane%20Doe");

  expect(state.readTokens).toContain("find:Jane Doe");
});

test("a verified signup consumes the invite cookie and clears it", async () => {
  state.readToken = { inviterId: 5, hash: "invite-hash" };
  const headers = new Headers();

  await creditInvite(
    {
      req: new Request("https://sonosphere.test/signup", { headers: { cookie: "theme=dark; invite=token-value" } }),
      headers,
    },
    9
  );

  expect(state.readTokens).toContain("token:token-value");
  expect(state.consumed).toHaveLength(1);
  expect(state.consumed[0]!.slice(0, 3)).toEqual(["invite-hash", 5, 9]);
  expect(headers.get("set-cookie")).toBe("invite=; Path=/api; HttpOnly; SameSite=Lax; Max-Age=0; Secure");
});

test("an encoded invite cookie is decoded before it is read", async () => {
  state.readToken = { inviterId: 5, hash: "invite-hash" };
  const headers = new Headers();

  await creditInvite(
    { req: new Request("https://sonosphere.test/signup", { headers: { cookie: "invite=token%3Dvalue" } }), headers },
    9
  );

  expect(state.readTokens).toContain("token:token=value");
  expect(state.consumed).toHaveLength(1);
});

test("a malformed or unknown invite cookie credits nobody", async () => {
  const headers = new Headers();

  await creditInvite(
    { req: new Request("https://sonosphere.test/signup", { headers: { cookie: "invite=%E0%A4%A" } }), headers },
    9
  );
  expect(state.consumed).toEqual([]);

  state.readToken = null;
  await creditInvite(
    { req: new Request("https://sonosphere.test/signup", { headers: { cookie: "invite=unknown" } }), headers },
    9
  );
  expect(state.consumed).toEqual([]);
});

test("signing up without an invite cookie does nothing", async () => {
  const headers = new Headers();

  await creditInvite({ req: new Request("https://sonosphere.test/signup"), headers }, 9);

  expect(state.consumed).toEqual([]);
  expect(state.readTokens).toEqual([]);
  expect(headers.get("set-cookie")).toBeNull();
});
