import { beforeEach, expect, mock, test } from "bun:test";
import { load } from "cheerio";
import { renderToStaticMarkup } from "react-dom/server";
import { MemoryRouter } from "react-router-dom";
import { t } from "../../i18n";
import { AuthContext } from "../../lib";
import type { Me } from "../../../shared/auth";
import type { DmGroupPage } from "../../../shared/dm";

let payload: DmGroupPage | null = null;
let error: Error | null = null;

const actual = await import("../../lib");
mock.module("../../lib", () => ({
  ...actual,
  useApi: <T,>(path: string | null) => ({
    data: (path?.startsWith("/dm/group/") ? payload : null) as T | null,
    error: path?.startsWith("/dm/group/") ? error : null,
    loading: false,
    reload: () => {},
    setData: () => {},
  }),
}));

const { GroupConversation } = await import("./group");

const now = Math.floor(Date.now() / 1000);
const alice = { id: 1, username: "alice", realname: "Alice", image: null };
const bob = { id: 2, username: "bob", realname: "Bob", image: null };
const carol = { id: 3, username: "carol", realname: "Carol", image: null };

const page = (overrides: Partial<DmGroupPage> = {}, group: Partial<DmGroupPage["group"]> = {}): DmGroupPage => ({
  group: {
    id: 5,
    title: "Listening club",
    owner: 1,
    members: [alice, bob, carol],
    last: null,
    at: now,
    unread: 0,
    muted: false,
    ...group,
  },
  messages: [
    { id: 1, from: 2, body: "hello group", at: now - 600, deleted: false, reactions: [], name: "bob", event: null },
    { id: 2, from: 1, body: "welcome", at: now - 300, deleted: false, reactions: [], name: "alice", event: null },
  ],
  more: false,
  can: true,
  why: "",
  max: 2000,
  unsendFor: 300,
  size: 10,
  ...overrides,
});

const me = { id: 1, username: "alice", dm: { unread: 0, requests: 0 } } as Me;

function render(): ReturnType<typeof load> {
  return load(
    renderToStaticMarkup(
      <AuthContext.Provider value={{ me, setMe: () => {}, refresh: () => {} }}>
        <MemoryRouter initialEntries={["/messages/g/5"]}>
          <GroupConversation id={5} />
        </MemoryRouter>
      </AuthContext.Provider>
    )
  );
}

beforeEach(() => {
  payload = null;
  error = null;
});

test("renders group messages, sender names and the composer", () => {
  payload = page();
  const $ = render();
  expect($("header.dm-head").text()).toContain("Listening club");
  expect($("header.dm-head").text()).toContain(t("messages.people", { count: 3 }));
  expect($(".dm-msgs .theirs").length).toBe(1);
  expect($(".dm-msgs .mine").length).toBe(1);
  expect($(".dm-msgs .theirs").text()).toContain("bob");
  expect($(".dm-msgs .theirs").text()).toContain("hello group");
  expect($(".dm-msgs .mine").text()).toContain("welcome");
  expect($(".dm-msgs .mine .dm-sender").length).toBe(0);
  expect($(".dm-start").text()).toBe(t("messages.startOfGroup", { title: "Listening club" }));
  expect($(".dm-composer textarea").attr("placeholder")).toBe(t("messages.messageTo", { name: "Listening club" }));
});

test("names an untitled group after its other members", () => {
  payload = page({}, { title: "" });
  const $ = render();
  expect($("header.dm-head").text()).toContain("bob, carol");
  expect($(".dm-start").text()).toBe(t("messages.startOfThisGroup"));
  expect($(".dm-composer textarea").attr("placeholder")).toBe(t("messages.messageTo", { name: "bob, carol" }));
});

test("shows membership events as their own lines", () => {
  payload = page({
    messages: [
      {
        id: 3,
        from: 2,
        body: "bob added carol",
        at: now,
        deleted: false,
        reactions: [],
        name: "bob",
        event: "add",
      },
    ],
  });
  const $ = render();
  expect($(".dm-event").text()).toContain("bob added carol");
  expect($(".dm-bubble").length).toBe(0);
});

test("explains when the group is read-only", () => {
  payload = page({ can: false, why: "This group is closed." });
  const $ = render();
  expect($(".dm-closed").text()).toBe("This group is closed.");
  expect($(".dm-composer").length).toBe(0);
});

test("shows an older-messages control when more history exists", () => {
  payload = page({ more: true });
  const $ = render();
  expect($(".dm-older").text()).toBe(t("messages.showEarlier"));
  expect($(".dm-start").length).toBe(0);
});

test("surfaces a failed group request with a way back", () => {
  error = Object.assign(new Error("group unavailable"), { status: 404 });
  const $ = render();
  expect($(".dm-blank").text()).toContain("group unavailable");
  expect($(".dm-blank a[href='/messages']").text()).toBe(t("messages.backToMessages"));
  expect($(".dm-head").length).toBe(0);
});
