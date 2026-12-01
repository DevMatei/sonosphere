import { afterAll, beforeEach, expect, mock, test } from "bun:test";

type GuildMember = { user: { id: string; bot?: boolean }; roles: string[] };

const linked = new Map<string, number>();
const counts = new Map<number, number>();
const members: GuildMember[] = [];
const requests: { path: string; roles?: string[]; startedAt: number }[] = [];
const pages: { after: string; writes: number }[] = [];
const failing = new Set<string>();
let writeResponse: ((path: string) => Response | undefined) | undefined;
let active = 0;
let peak = 0;

mock.module("../kv", () => ({
  exclusive: async (_name: string, _ttl: number, job: () => Promise<void>) => job(),
}));
mock.module("../invites/repo", () => ({
  inviteCount: async (userId: number) => counts.get(userId) ?? 0,
  inviteCounts: async () => counts,
}));
mock.module("./repo", () => ({
  roleIds: async () => ({ linked: "linked", tiers: ["t0", "t1", "t2"] }),
  saveRoleIds: async () => {},
  linkedAccounts: async () => linked,
}));
mock.module("./service", () => ({ API: "https://discord.test", GUILD_ID: "guild", TOKEN: "token" }));

const originalFetch = globalThis.fetch;

globalThis.fetch = (async (input: string | URL | Request, init?: RequestInit) => {
  const url = new URL(input instanceof Request ? input.url : String(input));
  if (init?.method === "GET" && url.pathname === "/guilds/guild/roles") {
    return Response.json([
      { id: "linked", name: "Scrobbler" },
      { id: "t0", name: "Inviter" },
      { id: "t1", name: "Recruiter" },
      { id: "t2", name: "Ambassador" },
      { id: "beta", name: "Beta" },
    ]);
  }
  if (init?.method === "GET" && url.pathname === "/guilds/guild/members") {
    const after = url.searchParams.get("after")!;
    const limit = Number(url.searchParams.get("limit"));
    pages.push({ after, writes: requests.length });
    const start = after === "0" ? 0 : members.findIndex((member) => member.user.id === after) + 1;
    return Response.json(members.slice(start, start + limit));
  }
  if (init?.method === "GET" && url.pathname.startsWith("/guilds/guild/members/")) {
    const member = members.find((row) => url.pathname.endsWith(`/${row.user.id}`));
    return member ? Response.json(member) : new Response(null, { status: 404 });
  }
  const roles = init?.body ? (JSON.parse(String(init.body)) as { roles: string[] }).roles : undefined;
  requests.push({ path: url.pathname, roles, startedAt: Date.now() });
  const response = writeResponse?.(url.pathname);
  if (response) return response;
  active++;
  peak = Math.max(peak, active);
  await Bun.sleep(5);
  active--;
  return new Response(null, { status: failing.has(url.pathname.split("/").pop()!) ? 403 : 200 });
}) as typeof fetch;

const { syncMemberRole, syncRoles } = await import("./roles");

beforeEach(() => {
  linked.clear();
  counts.clear();
  members.length = 0;
  requests.length = 0;
  pages.length = 0;
  failing.clear();
  writeResponse = undefined;
  active = 0;
  peak = 0;
});

afterAll(() => {
  globalThis.fetch = originalFetch;
});

test("the targeted sync updates only the linked member", async () => {
  members.push({ user: { id: "member" }, roles: ["custom"] }, { user: { id: "other" }, roles: [] });
  await syncMemberRole("member", 7);
  expect(requests).toEqual([
    { path: "/guilds/guild/members/member", roles: ["custom", "linked"], startedAt: expect.any(Number) },
  ]);
});

test("patches each changed member once and leaves unmanaged roles alone", async () => {
  linked.set("tier0", 1);
  linked.set("tier1", 2);
  counts.set(1, 1);
  counts.set(2, 10);
  members.push(
    { user: { id: "unlinked" }, roles: ["linked", "t1", "keep"] },
    { user: { id: "tier1" }, roles: ["linked", "t2", "keep"] },
    { user: { id: "tier0" }, roles: ["linked", "t0", "keep"] },
    { user: { id: "bot", bot: true }, roles: ["linked"] }
  );

  await syncRoles();

  expect(requests.map((r) => [r.path, r.roles?.slice().sort()])).toEqual([
    ["/guilds/guild/members/unlinked", ["keep"]],
    ["/guilds/guild/members/tier1", ["beta", "keep", "linked", "t1"]],
  ]);
});

test("keeps staff-granted beta when the member is not in an early access tier", async () => {
  linked.set("member", 1);
  counts.set(1, 1);
  members.push({ user: { id: "member" }, roles: ["beta", "linked", "t0"] });

  await syncRoles();

  expect(requests).toEqual([]);
});

test("applies at most four member changes at once", async () => {
  for (let i = 0; i < 10; i++) members.push({ user: { id: `member${i}` }, roles: ["linked"] });

  await syncRoles();

  expect(requests).toHaveLength(10);
  expect(peak).toBeGreaterThan(1);
  expect(peak).toBeLessThanOrEqual(4);
});

test("finishes the other members before reporting a failed change", async () => {
  failing.add("member3");
  for (let i = 0; i < 6; i++) members.push({ user: { id: `member${i}` }, roles: ["linked"] });

  await expect(syncRoles()).rejects.toThrow("403");
  expect(requests).toHaveLength(6);
});

test("reconciles one member page at a time and removes stale roles on later pages despite an earlier failure", async () => {
  for (let id = 1; id <= 1001; id++) members.push({ user: { id: String(id) }, roles: [] });
  members[0]!.roles = ["linked"];
  members[1000]!.roles = ["t0"];
  failing.add("1");

  await expect(syncRoles()).rejects.toThrow("403");

  expect(pages).toEqual([
    { after: "0", writes: 0 },
    { after: "1000", writes: 1 },
  ]);
  expect(requests.map(({ path, roles }) => [path, roles])).toEqual([
    ["/guilds/guild/members/1", []],
    ["/guilds/guild/members/1001", []],
  ]);
});

test.each([
  ["the route returns 429", true],
  ["the route reports zero remaining requests", false],
] as const)("makes other workers wait when %s", async (_reason, limited) => {
  for (let id = 1; id <= 6; id++) members.push({ user: { id: String(id) }, roles: ["linked"] });
  let retryAt = 0;
  writeResponse = (path) => {
    if (!path.endsWith("/1") || retryAt) return;
    retryAt = Date.now() + 40;
    const bucket = { "X-RateLimit-Bucket": "member" };
    if (limited) return Response.json({ retry_after: 0.04 }, { status: 429, headers: bucket });
    return new Response(null, {
      status: 200,
      headers: { ...bucket, "X-RateLimit-Remaining": "0", "X-RateLimit-Reset-After": "0.04" },
    });
  };

  await syncRoles();

  expect(requests).toHaveLength(limited ? 7 : 6);
  expect(requests.filter(({ path }) => path.endsWith("/1"))).toHaveLength(limited ? 2 : 1);
  expect(requests.slice(4).every(({ startedAt }) => startedAt >= retryAt)).toBe(true);
});
