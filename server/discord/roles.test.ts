import { afterAll, beforeEach, expect, mock, test } from "bun:test";

type GuildMember = { user: { id: string; bot?: boolean }; roles: string[] };

const linked = new Map<string, number>();
const counts = new Map<number, number>();
const members: GuildMember[] = [];
const requests: { path: string; roles?: string[] }[] = [];
const failing = new Set<string>();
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
  if (init?.method === "GET" && url.pathname === "/guilds/guild/members") return Response.json(members);
  if (init?.method === "GET" && url.pathname.startsWith("/guilds/guild/members/")) {
    const member = members.find((row) => url.pathname.endsWith(`/${row.user.id}`));
    return member ? Response.json(member) : new Response(null, { status: 404 });
  }
  const roles = init?.body ? (JSON.parse(String(init.body)) as { roles: string[] }).roles : undefined;
  requests.push({ path: url.pathname, roles });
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
  failing.clear();
  active = 0;
  peak = 0;
});

afterAll(() => {
  globalThis.fetch = originalFetch;
});

test("the targeted sync updates only the linked member", async () => {
  members.push({ user: { id: "member" }, roles: ["custom"] }, { user: { id: "other" }, roles: [] });
  await syncMemberRole("member", 7);
  expect(requests).toEqual([{ path: "/guilds/guild/members/member", roles: ["custom", "linked"] }]);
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
