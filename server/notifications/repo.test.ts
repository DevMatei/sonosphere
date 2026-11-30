import { expect, mock, test } from "bun:test";

mock.module("../db/client", () => ({ db: {} }));
mock.module("../realtime", () => ({ push: () => {} }));
mock.module("./email", () => ({ mailNotice: async () => {} }));
mock.module("../auth/repo", () => ({ unreadCount: async () => 0 }));
mock.module("../users/appearance", () => ({
  appearanceCols: { cosmetics: null },
  cosmeticsFor: async () => new Map(),
  styleCols: {},
  userAppearance: (u: { showCosmetics?: boolean }) => ({
    cosmetics: [],
    showCosmetics: u.showCosmetics ?? true,
    usernameFont: "default",
    profileAccent: null,
    profileAccentEnd: null,
  }),
}));

const { shape } = await import("./repo");

const row = {
  id: 1,
  type: "follow",
  data: '{"body":"hello"}',
  read: false,
  createdAt: 100,
  actorId: 7,
  username: "alice",
  image: null,
  owner: null,
  showCosmetics: true,
  usernameFont: "default",
  profileAccent: null,
  profileAccentEnd: null,
};

test("shape parses data once and merges the owner", () => {
  expect(shape({ ...row, owner: "bob" }).data).toEqual({ body: "hello", owner: "bob" });
});

test("shape tolerates malformed data", () => {
  expect(shape({ ...row, data: "not json" }).data).toEqual({});
  expect(shape({ ...row, data: "null", owner: "bob" }).data).toEqual({ owner: "bob" });
});
