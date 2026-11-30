import { beforeEach, expect, mock, test } from "bun:test";

const state = {
  settingsFails: false,
  settings: {
    registrationsOpen: true,
    announcement: "",
    announcementTone: "info" as "info" | "warning",
    announcementId: 0,
    maxShoutLength: 1000,
  },
};

mock.module("../auth/session", () => ({
  viewerOf: async () => ({ user: null, actor: null }),
  impersonating: () => false,
  tokenOf: () => "",
}));
mock.module("./roles", () => ({
  isStaff: () => false,
  isAdmin: () => false,
  configAdminIds: async () => [],
}));
mock.module("./audit", () => ({ audit: async () => {} }));
mock.module("../kv", () => ({
  attempt: async () => true,
  hits: async () => 0,
  hitWindows: async () => 0,
  rateWindows: async () => [],
}));
mock.module("./settings", () => ({
  settings: async () => {
    if (state.settingsFails) throw new Error("settings unavailable");
    return state.settings;
  },
}));

const { router } = await import("./routes");

const request = () => router.handle(new Request("https://sonosphere.test/api/site"));

beforeEach(() => {
  state.settingsFails = false;
  state.settings = {
    registrationsOpen: true,
    announcement: "",
    announcementTone: "info",
    announcementId: 0,
    maxShoutLength: 1000,
  };
});

test("the public site info exposes registration and shout settings", async () => {
  state.settings = {
    registrationsOpen: false,
    announcement: "",
    announcementTone: "warning",
    announcementId: 4,
    maxShoutLength: 250,
  };

  const response = await request();

  expect(response.status).toBe(200);
  expect(await response.json()).toEqual({
    registrationsOpen: false,
    maxShoutLength: 250,
    announcement: null,
  });
});

test("an announcement keeps its id and tone", async () => {
  state.settings = {
    registrationsOpen: true,
    announcement: "Back at 22:00",
    announcementTone: "warning",
    announcementId: 8,
    maxShoutLength: 1000,
  };

  expect(await (await request()).json()).toEqual({
    registrationsOpen: true,
    maxShoutLength: 1000,
    announcement: { id: 8, text: "Back at 22:00", tone: "warning" },
  });
});

test("a settings failure is reported as a server error", async () => {
  state.settingsFails = true;
  const logged = console.error;
  console.error = () => {};
  try {
    const response = await request();
    expect(response.status).toBe(500);
    expect(await response.json()).toEqual({ error: "Something went wrong" });
  } finally {
    console.error = logged;
  }
});
