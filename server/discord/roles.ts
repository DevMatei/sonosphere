// Members of the Sonosphere Discord get a role for linking their account, and one for how many people they invited.
import { exclusive } from "../kv";
import { inviteCounts } from "../invites/repo";
import * as repo from "./repo";
import { API, GUILD_ID, TOKEN } from "./service";
import { INVITE_TIERS, LINKED_ROLE, tierFor } from "../../shared/invites";

type Member = { user: { id: string; bot?: boolean }; roles: string[] };

async function call(method: string, path: string, body?: unknown): Promise<Response> {
  for (;;) {
    const res = await fetch(`${API}${path}`, {
      method,
      headers: { Authorization: `Bot ${TOKEN}`, ...(body !== undefined && { "Content-Type": "application/json" }) },
      body: body === undefined ? undefined : JSON.stringify(body),
      signal: AbortSignal.timeout(10_000),
    });
    if (res.status !== 429) {
      if (!res.ok) throw new Error(`Discord ${method} ${path.split("?")[0]} answered ${res.status}`);
      return res;
    }
    const { retry_after } = (await res.json()) as { retry_after: number };
    await Bun.sleep(Math.ceil(retry_after * 1000));
  }
}

// Roles are kept by id, so staff can rename or recolour them in Discord; a deleted one is made again.
async function ensureRoles(): Promise<repo.RoleIds & { beta?: string }> {
  const roles = (await (await call("GET", `/guilds/${GUILD_ID}/roles`)).json()) as { id: string; name: string }[];
  const existing = new Set(roles.map((r) => r.id));
  const stored = await repo.roleIds();
  const make = async (id: string | undefined, { role: name, color }: { role: string; color: string }) => {
    if (id && existing.has(id)) return id;
    const res = await call("POST", `/guilds/${GUILD_ID}/roles`, {
      name,
      color: parseInt(color.slice(1), 16),
      mentionable: false,
    });
    return ((await res.json()) as { id: string }).id;
  };
  // New roles land at the bottom, so making the top tier first leaves the tiers stacked above the linked role.
  const tiers: string[] = [];
  for (let i = INVITE_TIERS.length - 1; i >= 0; i--) {
    tiers[i] = await make(stored?.tiers[i], INVITE_TIERS[i]!);
  }
  const ids = { linked: await make(stored?.linked, LINKED_ROLE), tiers };
  if (JSON.stringify(ids) !== JSON.stringify(stored)) await repo.saveRoleIds(ids);
  return { ...ids, beta: roles.find((r) => r.name.toLowerCase() === "beta")?.id };
}

async function members(): Promise<Member[]> {
  const all: Member[] = [];
  let after = "0";
  for (;;) {
    const page = (await (
      await call("GET", `/guilds/${GUILD_ID}/members?limit=1000&after=${after}`)
    ).json()) as Member[];
    all.push(...page);
    if (page.length < 1000) return all;
    after = page[page.length - 1]!.user.id;
  }
}

const CONCURRENCY = 4;

async function inParallel(n: number, jobs: (() => Promise<unknown>)[]) {
  let next = 0;
  let failure: unknown;
  const worker = async () => {
    while (next < jobs.length) {
      try {
        await jobs[next++]!();
      } catch (e) {
        failure ??= e;
      }
    }
  };
  await Promise.all(Array.from({ length: Math.min(n, jobs.length) }, worker));
  if (failure) throw failure;
}

export async function syncRoles() {
  if (!TOKEN) return;
  await exclusive("discord-roles", 5 * 60_000, async () => {
    const ids = await ensureRoles();
    const managed = new Set([ids.linked, ...ids.tiers]);
    const [linked, counts, everyone] = await Promise.all([repo.linkedAccounts(), inviteCounts(), members()]);
    const jobs: (() => Promise<unknown>)[] = [];
    for (const m of everyone) {
      if (m.user.bot) continue;
      const userId = linked.get(m.user.id);
      const tier = userId ? tierFor(counts.get(userId) ?? 0) : -1;
      const desired = new Set<string>();
      if (userId) {
        desired.add(ids.linked);
        if (tier >= 0) desired.add(ids.tiers[tier]!);
      }
      // Staff hand out beta by hand too, so the sync only ever adds it.
      if (ids.beta && INVITE_TIERS[tier]?.earlyAccess) desired.add(ids.beta);
      const next = new Set(m.roles);
      for (const role of managed) {
        if (desired.has(role)) next.add(role);
        else next.delete(role);
      }
      for (const role of desired) next.add(role);
      if (next.size === m.roles.length && m.roles.every((role) => next.has(role))) continue;
      const roleIds = [...next];
      jobs.push(() => call("PATCH", `/guilds/${GUILD_ID}/members/${m.user.id}`, { roles: roleIds }));
    }
    await inParallel(CONCURRENCY, jobs);
  });
}
