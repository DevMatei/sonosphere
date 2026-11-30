import { beforeEach, expect, mock, test } from "bun:test";
import { load } from "cheerio";
import { renderToStaticMarkup } from "react-dom/server";
import { MemoryRouter } from "react-router-dom";
import { t } from "../../i18n";
import { AuthContext } from "../../lib";
import type { Me } from "../../../shared/auth";
import type { DmGroupCandidates, DmUser } from "../../../shared/dm";

let payload: DmGroupCandidates | null = null;
let error: Error | null = null;

const actual = await import("../../lib");
mock.module("../../lib", () => ({
  ...actual,
  useApi: <T,>(path: string | null) => ({
    data: (path === "/dm/group/candidates" ? payload : null) as T | null,
    error: path === "/dm/group/candidates" ? error : null,
    loading: false,
    reload: () => {},
    setData: () => {},
  }),
}));

const { Compose } = await import("./compose");

const alice: DmUser = { id: 1, username: "alice", realname: "Alice", image: null };
const bob: DmUser = { id: 2, username: "bob", realname: "Bob", image: null };
const carol: DmUser = { id: 3, username: "carol", realname: "Carol", image: null };
const me = alice as Me;

function render(): ReturnType<typeof load> {
  return load(
    renderToStaticMarkup(
      <AuthContext.Provider value={{ me, setMe: () => {}, refresh: () => {} }}>
        <MemoryRouter initialEntries={["/messages/compose"]}>
          <Compose />
        </MemoryRouter>
      </AuthContext.Provider>
    )
  );
}

beforeEach(() => {
  payload = null;
  error = null;
});

test("lists contacts without offering the viewer", () => {
  payload = { users: [alice, bob, carol], size: 10 };
  const $ = render();
  expect($("input[type=search]").attr("placeholder")).toBe(t("messages.searchPeople"));
  const names = $(".dm-members li")
    .map((_, el) => $(el).text().trim())
    .get();
  expect(names).toEqual(["bob", "carol"]);
  expect($("header.dm-head .dm-who").text()).toBe(t("messages.newMessage"));
  const next = $("header button").filter((_, el) => $(el).text() === t("messages.next"));
  expect(next.attr("aria-disabled")).toBe("true");
});

test("disables people search and explains when the group is full", () => {
  payload = { users: [bob], size: 1 };
  const $ = render();
  expect($("input[type=search]").length).toBe(0);
  expect($(".dm-members").length).toBe(0);
  expect($(".dm-info .muted").text()).toBe(t("messages.groupFull", { count: 1 }));
});

test("renders no rows when there are no contacts", () => {
  payload = { users: [], size: 10 };
  const $ = render();
  expect($(".dm-members li").length).toBe(0);
  expect($("input[type=search]").length).toBe(1);
});

test("surfaces a failed candidates request", () => {
  error = new Error("candidates unavailable");
  const $ = render();
  expect($(".dm-blank").text()).toContain("candidates unavailable");
  expect($(".dm-blank a[href='/messages']").text()).toBe(t("messages.backToMessages"));
  expect($(".dm-head").length).toBe(0);
});
