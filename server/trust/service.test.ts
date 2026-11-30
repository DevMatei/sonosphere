import { beforeEach, expect, mock, test } from "bun:test";
import type { User } from "../users/repo";
import type { Signals, Trust } from "./repo";

const T = 1_700_000_000;

const member = {
  id: 7,
  username: "member",
  emailVerifiedAt: 1_690_000_000,
  registeredAt: T - 5 * 86_400,
  isAdmin: false,
  banned: false,
  suspended: false,
  role: "user",
} as User;

const staff = { ...member, id: 1, username: "admin", isAdmin: true, role: "admin" } as User;

const zeroSignals: Signals = {
  listeningDays: 0,
  trustedFollowers: 0,
  acceptedRequests: 0,
  reachedOut: 0,
  loved: 0,
  declined: 0,
  blockedBy: 0,
  reported: 0,
  flagged: 0,
};

const state = {
  trust: null as Trust | null,
  trustCalls: [] as number[],
  signals: { ...zeroSignals } as Signals,
  signalBatches: [] as User[][],
  usersById: new Map<number, User>(),
  lookups: [] as number[],
  now: T,
  throttles: [] as { key: string; max: number; seconds: number; msg?: string }[],
  throttleError: null as Error | null,
  due: [] as User[],
  dueCalls: [] as { before: number; limit: number }[],
  reviews: [] as { userId: number; score: number }[][],
  reviewCalls: [] as { at: number; needed: number }[],
  saved: [] as { userId: number; row: Record<string, unknown> }[],
};

mock.module("../util", () => ({ now: () => state.now }));
mock.module("../http", () => ({
  throttle: async (key: string, max: number, seconds: number, msg?: string) => {
    state.throttles.push({ key, max, seconds, msg });
    if (state.throttleError) throw state.throttleError;
  },
}));
mock.module("../site/roles", () => ({
  isStaff: (u: User) => !u.banned && (u.isAdmin || u.role === "moderator"),
}));
mock.module("../users/repo", () => ({
  findById: async (id: number) => {
    state.lookups.push(id);
    return state.usersById.get(id) ?? null;
  },
}));
mock.module("./repo", () => ({
  LISTENING_DAYS: 10,
  trustOf: async (userId: number) => {
    state.trustCalls.push(userId);
    return state.trust;
  },
  signals: async () => state.signals,
  signalsFor: async (batch: User[]) => {
    state.signalBatches.push(batch);
    return batch.map((u) => ({ userId: u.id, ...state.signals }));
  },
  probationDue: async (before: number, limit: number) => {
    state.dueCalls.push({ before, limit });
    return state.due;
  },
  saveTrust: async (userId: number, row: Record<string, unknown>) => {
    state.saved.push({ userId, row });
  },
  reviewTrust: async (reviews: { userId: number; score: number }[], at: number, needed: number) => {
    state.reviews.push(reviews);
    state.reviewCalls.push({ at, needed });
  },
}));

const service = await import("./service");

beforeEach(() => {
  service.clearProbationCache();
  state.trust = null;
  state.trustCalls = [];
  state.signals = { ...zeroSignals };
  state.signalBatches = [];
  state.usersById = new Map();
  state.lookups = [];
  state.now = T;
  state.throttles = [];
  state.throttleError = null;
  state.due = [];
  state.dueCalls = [];
  state.reviews = [];
  state.reviewCalls = [];
  state.saved = [];
});

test("score lists only the signals that moved the total", () => {
  const signals: Signals = {
    listeningDays: 3,
    trustedFollowers: 2,
    acceptedRequests: 3,
    reachedOut: 2,
    loved: 5,
    declined: 2,
    blockedBy: 1,
    reported: 1,
    flagged: 2,
  };

  expect(service.score(member, signals)).toEqual([
    { label: "Confirmed email", points: 10 },
    { label: "Listened on 3 days since joining", points: 9 },
    { label: "Followed by 2 trusted members", points: 16 },
    { label: "3 message requests accepted by trusted members", points: 24 },
    { label: "Messaged first by 2 trusted members", points: 10 },
    { label: "5 loved tracks", points: 1 },
    { label: "2 message requests declined", points: -10 },
    { label: "Blocked by 1 member", points: -15 },
    { label: "1 report", points: -10 },
    { label: "2 spam flags", points: -20 },
  ]);
  expect(service.total(service.score(member, signals))).toBe(15);
});

test("score caps positive signals and drops zero rows", () => {
  const points = service.score(member, {
    listeningDays: 100,
    trustedFollowers: 100,
    acceptedRequests: 100,
    reachedOut: 100,
    loved: 100,
    declined: 0,
    blockedBy: 0,
    reported: 0,
    flagged: 0,
  });

  expect(points).toEqual([
    { label: "Confirmed email", points: 10 },
    { label: "Listened on 10+ days since joining", points: 30 },
    { label: "Followed by 100 trusted members", points: 40 },
    { label: "100 message requests accepted by trusted members", points: 32 },
    { label: "Messaged first by 100 trusted members", points: 20 },
    { label: "100 loved tracks", points: 10 },
  ]);
  expect(service.total(points)).toBe(142);

  const unverified = service.score({ ...member, emailVerifiedAt: null } as User, zeroSignals);
  expect(unverified).toEqual([]);
  expect(service.total(unverified)).toBe(0);
});

test("score covers singular labels and floor rounding", () => {
  const points = service.score({ ...member, emailVerifiedAt: null } as User, {
    ...zeroSignals,
    listeningDays: 1,
    trustedFollowers: 1,
    acceptedRequests: 1,
    reachedOut: 1,
    loved: 4,
    declined: 1,
    blockedBy: 1,
    reported: 1,
    flagged: 1,
  });

  expect(points).toEqual([
    { label: "Listened on 1 day since joining", points: 3 },
    { label: "Followed by 1 trusted member", points: 8 },
    { label: "1 message request accepted by trusted members", points: 8 },
    { label: "Messaged first by 1 trusted member", points: 5 },
    { label: "1 message request declined", points: -5 },
    { label: "Blocked by 1 member", points: -15 },
    { label: "1 report", points: -10 },
    { label: "1 spam flag", points: -10 },
  ]);
});

test("onProbation never applies to staff", async () => {
  expect(await service.onProbation(staff)).toBe(false);
  expect(state.trustCalls).toEqual([]);
});

test("onProbation follows held and cleared state", async () => {
  expect(await service.onProbation(member)).toBe(true);

  state.trust = { userId: 7, held: true, clearedAt: 900 } as Trust;
  service.clearProbationCache();
  expect(await service.onProbation(member)).toBe(true);

  state.trust = { userId: 7, held: false, clearedAt: 900 } as Trust;
  service.clearProbationCache();
  expect(await service.onProbation(member)).toBe(false);
  expect(state.trustCalls).toEqual([7, 7, 7]);
});

test("onProbation caches briefly and rereads after the TTL", async () => {
  expect(await service.onProbation(member)).toBe(true);
  expect(await service.onProbation(member)).toBe(true);
  expect(state.trustCalls).toEqual([7]);

  state.trust = { userId: 7, held: false, clearedAt: 900 } as Trust;
  state.now += service.PROBATION.PROBATION_TTL;
  expect(await service.onProbation(member)).toBe(false);
  expect(state.trustCalls).toEqual([7, 7]);
});

test("limit divides the allowance while on probation, with a minimum of one", async () => {
  await service.limit(member, "dm", 6, 60, "goingABitFast");
  await service.limit(member, "dm", 2, 60);
  await service.limit(member, "dm", 120, 3600);

  expect(state.throttles).toEqual([
    { key: "dm", max: 2, seconds: 60, msg: "goingABitFast" },
    { key: "dm", max: 1, seconds: 60, msg: undefined },
    { key: "dm", max: 40, seconds: 3600, msg: undefined },
  ]);
});

test("limit leaves the full allowance for trusted accounts", async () => {
  state.trust = { userId: 7, held: false, clearedAt: 900 } as Trust;

  await service.limit(member, "dm", 6, 60);

  expect(state.throttles).toEqual([{ key: "dm", max: 6, seconds: 60, msg: undefined }]);
});

test("limit forwards throttle failures", async () => {
  state.trust = { userId: 7, held: false, clearedAt: 900 } as Trust;
  state.throttleError = new Error("slow down");

  await expect(service.limit(member, "dm", 6, 60)).rejects.toThrow("slow down");
});

test("standing explains the whole trust calculation", async () => {
  state.trust = {
    userId: 7,
    score: 12,
    checkedAt: 900,
    clearedAt: 950,
    clearedBy: 1,
  } as Trust;
  state.signals = { ...zeroSignals, listeningDays: 2 };
  state.usersById.set(1, staff);

  expect(await service.standing(member)).toEqual({
    staff: false,
    probation: false,
    held: false,
    score: 16,
    needed: 40,
    eligibleAt: member.registeredAt + 3 * 86_400,
    checkedAt: 900,
    clearedAt: 950,
    clearedBy: "admin",
    points: [
      { label: "Confirmed email", points: 10 },
      { label: "Listened on 2 days since joining", points: 6 },
    ],
  });
  expect(state.lookups).toEqual([1]);
  expect(state.trustCalls).toEqual([7]);
});

test("standing handles a grant without a clearing member and staff", async () => {
  state.trust = { userId: 7, held: false, clearedAt: null, checkedAt: null, clearedBy: null } as Trust;

  const result = await service.standing(staff);

  expect(result).toMatchObject({
    staff: true,
    probation: false,
    held: false,
    score: 10,
    checkedAt: null,
    clearedAt: null,
    clearedBy: null,
  });
  expect(state.lookups).toEqual([]);
});

test("setProbation holds an account or clears it for the acting staff member", async () => {
  await service.setProbation(member, true, staff);
  await service.setProbation(member, false, staff);

  expect(state.saved).toEqual([
    { userId: 7, row: { clearedAt: null, clearedBy: null, held: true } },
    { userId: 7, row: { clearedAt: T, clearedBy: 1, held: false } },
  ]);
});

test("reviewProbation batches due accounts and records their scores", async () => {
  state.due = Array.from({ length: 26 }, (_, index) => ({ ...member, id: index + 1 }) as User);
  state.signals = { ...zeroSignals, listeningDays: 1 };

  await service.reviewProbation();

  expect(state.dueCalls).toEqual([{ before: T - 3 * 86_400, limit: 50 }]);
  expect(state.signalBatches.map((batch) => batch.length)).toEqual([25, 1]);
  expect(state.reviewCalls).toEqual([{ at: T, needed: 40 }]);
  expect(state.reviews[0]).toHaveLength(26);
  expect(state.reviews[0]![0]).toEqual({ userId: 1, score: 13 });
  expect(state.reviews[0]![25]).toEqual({ userId: 26, score: 13 });
});

test("reviewProbation still reports an empty review", async () => {
  await service.reviewProbation();

  expect(state.signalBatches).toEqual([]);
  expect(state.reviews).toEqual([[]]);
  expect(state.reviewCalls).toEqual([{ at: T, needed: 40 }]);
});
