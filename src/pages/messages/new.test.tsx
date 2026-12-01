import { beforeEach, expect, mock, test } from "bun:test";
import { load } from "cheerio";
import { renderToStaticMarkup } from "react-dom/server";
import { MemoryRouter } from "react-router-dom";
import { t } from "../../i18n";
import { AuthContext } from "../../lib";
import type { Me } from "../../../shared/auth";
import type { DmWith } from "../../../shared/dm";

let data: DmWith | null = null;
let error: Error | null = null;

const actual = await import("../../lib");
mock.module("../../lib", () => ({
  ...actual,
  useApi: <T,>(path: string | null) => ({
    data: (path?.startsWith("/dm/with") ? data : null) as T | null,
    error: path?.startsWith("/dm/with") ? error : null,
    loading: false,
    reload: () => {},
    setData: () => {},
  }),
}));
mock.module("../../ui/turnstile", () => ({
  useTurnstile: () => ({ view: <span id="robot-check" />, check: async () => "token" }),
}));

const { NewConversation } = await import("./new");

const bob = { id: 2, username: "bob", realname: "Bob", image: null };
const withBob = (overrides: Partial<DmWith> = {}): DmWith => ({
  user: bob,
  threadId: null,
  can: true,
  why: "",
  blocked: false,
  request: false,
  human: false,
  ...overrides,
});

const me = { id: 1, username: "alice" } as Me;

function render(): ReturnType<typeof load> {
  return load(
    renderToStaticMarkup(
      <AuthContext.Provider value={{ me, setMe: () => {}, refresh: () => {} }}>
        <MemoryRouter initialEntries={["/messages/to/bob"]}>
          <NewConversation name="bob" />
        </MemoryRouter>
      </AuthContext.Provider>
    )
  );
}

beforeEach(() => {
  data = null;
  error = null;
});

test("shows a composer addressed to the recipient", () => {
  data = withBob();
  const $ = render();
  expect($(".dm-start").text()).toBe(t("messages.sayHello", { name: "bob" }));
  expect($(".dm-composer textarea").attr("placeholder")).toBe(t("messages.messageTo", { name: "bob" }));
  expect($("#robot-check").length).toBe(0);
});

test("explains a request before the recipient accepts", () => {
  data = withBob({ request: true });
  const $ = render();
  expect($(".dm-start").text()).toBe(t("messages.requestIntro", { name: "bob" }));
});

test("adds the robot check for a first message", () => {
  data = withBob({ human: true });
  const $ = render();
  expect($("#robot-check").length).toBe(1);
  expect($(".dm-composer textarea").length).toBe(1);
});

test("offers to unblock a user instead of composing", () => {
  data = withBob({ blocked: true, can: false, why: "You blocked this user." });
  const $ = render();
  expect($(".dm-start").length).toBe(0);
  expect($(".dm-closed").text()).toContain(t("messages.blockedLine", { name: "bob" }));
  expect($("button").filter((_, el) => $(el).text() === t("messages.unblock")).length).toBe(1);
  expect($(".dm-composer").length).toBe(0);
});

test("shows the server's reason when messaging is closed", () => {
  data = withBob({ can: false, why: "This user does not accept messages." });
  const $ = render();
  expect($(".dm-start").text()).toBe("This user does not accept messages.");
  expect($(".dm-composer").length).toBe(0);
});

test("opens the existing thread instead of composing a new one", () => {
  data = withBob({ threadId: 77 });
  const $ = render();
  expect($.text()).toBe("");
});

test("surfaces a failed conversation lookup with a way back", () => {
  error = Object.assign(new Error("no such user"), { status: 404 });
  const $ = render();
  expect($(".dm-blank").text()).toContain("no such user");
  expect($(".dm-blank a[href='/messages']").text()).toBe(t("messages.backToMessages"));
});
