import { expect, mock, test } from "bun:test";
import { load } from "cheerio";
import { renderToStaticMarkup } from "react-dom/server";
import type { ReactNode } from "react";
import { MemoryRouter } from "react-router-dom";
import type { LabelDirectory } from "../../shared/user-labels";
import type { ApiError } from "../lib";

const state = {
  directory: null as LabelDirectory | null,
  error: null as ApiError | null,
};

mock.module("../lib", () => ({
  useAuth: () => ({ me: null, setMe: () => {}, refresh: () => {} }),
  useApi: (path: string | null) =>
    path === "/admin/user-labels"
      ? { data: state.directory, error: state.error, loading: false, reload: () => {}, setData: () => {} }
      : { data: null, error: null, loading: false, reload: () => {}, setData: () => {} },
  useParam: () => ["", () => {}],
  api: async () => ({}),
  useTitle: () => {},
  ago: () => "",
  date: () => "",
  dateTime: () => "",
  num: (n: number) => String(n),
  qs: () => "",
  imageUrl: () => "",
  periods: () => [],
  userUrl: () => "",
  artistUrl: () => "",
  albumUrl: () => "",
  trackUrl: () => "",
  tagUrl: () => "",
  invalidateAll: () => {},
}));

const { ManageLabelDefinitions, ManageUserLabels } = await import("./user-labels");

const directory: LabelDirectory = {
  labels: [
    { id: 1, text: "Pioneer", icon: "star", color: "#ff0000" },
    { id: 2, text: "Helper", icon: "shield", color: "#00ff00" },
    { id: 3, text: "Third", icon: "heart", color: "#0000ff" },
  ],
  users: { alice: [1, 2] },
};

function render(node: ReactNode) {
  return load(renderToStaticMarkup(<MemoryRouter>{node}</MemoryRouter>));
}

test("lists tag definitions and links to their site settings", () => {
  state.directory = directory;
  state.error = null;
  const $ = render(<ManageLabelDefinitions />);
  expect($.text()).toContain("Create a tag");
  expect($.text()).toContain("Available tags");
  expect($.text()).toContain("Pioneer");
  expect($.text()).toContain("Helper");
  expect($.text()).toContain("Third");
  expect($("button").filter((_, b) => $(b).text() === "Edit").length).toBe(3);
  expect($("button").filter((_, b) => $(b).text() === "Delete everywhere").length).toBe(3);
});

test("definitions show the empty message and request errors", () => {
  state.directory = { labels: [], users: {} };
  state.error = null;
  expect(render(<ManageLabelDefinitions />).text()).toContain("No tags have been created.");

  state.directory = null;
  state.error = Object.assign(new Error("Tags unavailable"), { status: 500 });
  const $ = render(<ManageLabelDefinitions />);
  expect($("p[role='alert']").first().text()).toBe("Tags unavailable");
  expect($.text()).toContain("No tags have been created.");
});

test("assigned tags list move controls disabled at the edges", () => {
  state.directory = directory;
  state.error = null;
  const $ = render(<ManageUserLabels name="alice" />);
  expect($.text()).toContain("Pioneer");
  expect($.text()).toContain("Helper");
  const up = $("button[aria-label='Move Pioneer up']");
  const down = $("button[aria-label='Move Helper down']");
  expect(up.attr("aria-disabled")).toBe("true");
  expect(down.attr("aria-disabled")).toBe("true");
  expect($("button[aria-label='Move Pioneer down']").attr("aria-disabled")).toBeUndefined();
  expect($("button[aria-label='Move Helper up']").attr("aria-disabled")).toBeUndefined();
  expect($("button").filter((_, b) => $(b).text() === "Remove").length).toBe(2);
  expect($.text()).toContain("Choose a tag");
});

test("a user without tags gets an empty state and no remove controls", () => {
  state.directory = directory;
  state.error = null;
  const $ = render(<ManageUserLabels name="bob" />);
  expect($.text()).toContain("No tags assigned.");
  expect($("button").filter((_, b) => $(b).text() === "Remove").length).toBe(0);
});

test("label assignment errors surface as alerts", () => {
  state.directory = null;
  state.error = Object.assign(new Error("Label directory unavailable"), { status: 503 });
  const $ = render(<ManageUserLabels name="alice" />);
  expect($("p[role='alert']").text()).toBe("Label directory unavailable");
  expect($.text()).toContain("No tags assigned.");
});
