import "../../test-i18n";
import { beforeEach, expect, mock, test } from "bun:test";
import { load } from "cheerio";
import { renderToStaticMarkup } from "react-dom/server";
import { MemoryRouter } from "react-router-dom";
import type { Me } from "../../../shared/auth";

const lib = await import("../../lib");

let me: Me | null = null;
let title = "";

mock.module("../../lib", () => ({
  ...lib,
  useApi: () => ({ data: null, error: null, loading: false, reload: () => {}, setData: () => {} }),
  useAuth: () => ({ me, setMe: () => {}, refresh: () => {} }),
  useTitle: (value: string) => {
    title = value;
  },
}));

const { ChartMaker } = await import("./chart-maker");

function render() {
  return load(
    renderToStaticMarkup(
      <MemoryRouter>
        <ChartMaker />
      </MemoryRouter>
    )
  );
}

beforeEach(() => {
  me = null;
  title = "";
});

test("renders every chart control with the default album grid", () => {
  const $ = render();
  expect(title).toBe("Chart Maker");
  expect($("h1").text()).toBe("Chart maker");
  expect($(".cm-bar").text()).toContain("Username");
  expect($(".cm-bar").text()).toContain("Type");
  expect($(".cm-bar").text()).toContain("Period");
  expect($(".cm-bar").text()).toContain("Columns");
  expect($(".cm-bar").text()).toContain("Rows");
  expect($(".cm-bar").text()).toContain("Titles");
  expect(
    $("input[type='number']")
      .map((_, i) => $(i).attr("value"))
      .get()
  ).toEqual(["3", "3"]);
  expect($(".cm-bar input[required]").attr("maxlength")).toBe("64");
  expect($(".cm-grid span").length).toBe(9);
  expect($(".cm-stage").text()).toContain("Your chart will appear here");
  expect($(".daterange").length).toBe(0);
  expect($("button").filter((_, b) => $(b).text() === "Make chart").length).toBe(1);
});

test("keeps download disabled until a chart exists", () => {
  const $ = render();
  const download = $("button").filter((_, b) => $(b).text() === "Download PNG");
  expect(download.length).toBe(1);
  expect(download.attr("aria-disabled")).toBe("true");
});

test("shows the option checkboxes and collapsed filter groups", () => {
  const $ = render();
  const options = $(".cm-side").text();
  expect(options).toContain("Skip items without artwork");
  expect(options).toContain("Rainbow sort by cover colour");
  expect(options).toContain("Skip NSFW artwork");
  expect(options).toContain("Hide singles");
  expect($(".cm-side input[type='checkbox']").length).toBe(4);
  expect($("details.chart-fold").length).toBe(2);
  expect($("details.chart-fold[open]").length).toBe(0);
  expect($(".cm-side").text()).toContain("1999 or 1990s");
  expect($(".cm-side").text()).toContain("indie, rock");
});

test("a signed-in listener still gets a blank editable username", () => {
  me = { id: 1, username: "edi", role: "user" } as Me;
  const $ = render();
  expect($(".cm-bar input[required]").attr("value")).toBe("");
  expect($(".cm-bar input[required]").length).toBe(1);
});
