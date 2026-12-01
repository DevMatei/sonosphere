import { expect, mock, test } from "bun:test";
import { load } from "cheerio";
import { renderToStaticMarkup } from "react-dom/server";
import { MemoryRouter } from "react-router-dom";
import type { Cosmetic, CosmeticsState } from "../../shared/cosmetics";
import * as real from "../lib";

type Result = {
  catalog: Cosmetic[];
  user: { id: number; username: string };
  state: CosmeticsState;
};

const result: {
  data: Result | null;
  error: Error | null;
  loading: boolean;
  reload: () => void;
} = { data: null, error: null, loading: false, reload: () => {} };
const paths: string[] = [];

mock.module("../lib", () => ({
  ...real,
  useApi: (path: string) => {
    paths.push(path);
    return result;
  },
  api: async () => ({ ok: true }),
}));

const { CosmeticsAdmin } = await import("./cosmetics");

const cosmetic = (id: string, name: string, slot: Cosmetic["slot"]): Cosmetic => ({
  id,
  name,
  slot,
  description: name,
  colors: [],
});

const catalog = [
  cosmetic("acc.crown", "Tiny Crown", "accessory"),
  cosmetic("frame.vinyl", "Vinyl Ring", "frame"),
  cosmetic("name.neon", "Neon", "name_fx"),
  cosmetic("page.snow", "Snowfall", "page_fx"),
  cosmetic("scrob.notes", "Music Notes", "scrobble_fx"),
];

function render(name = "listener one") {
  return load(
    renderToStaticMarkup(
      <MemoryRouter>
        <CosmeticsAdmin name={name} />
      </MemoryRouter>
    )
  );
}

test("groups the catalogue by slot and disables apply when nothing changed", () => {
  paths.length = 0;
  result.data = {
    catalog,
    user: { id: 4, username: "listener one" },
    state: { owned: [], equipped: [], showCosmetics: true },
  };
  result.error = null;
  const $ = render();
  expect(paths).toEqual(["/admin/cosmetics?name=listener%20one"]);
  expect($("fieldset").length).toBe(5);
  expect(
    $("legend")
      .map((_, legend) => $(legend).text())
      .get()
  ).toEqual(["Accessories", "Frames", "Username effects", "Page effects", "Scrobble effects"]);
  expect($("fieldset button").length).toBe(5);
  expect($("fieldset").first().text()).toContain("Tiny Crown");
  expect($("fieldset").last().text()).toContain("Music Notes");
  expect($("fieldset button[aria-pressed=true]").length).toBe(0);
  expect(
    $("button")
      .filter((_, b) => $(b).text().includes("Apply"))
      .attr("aria-disabled")
  ).toBe("true");
  expect($('input[maxlength="500"]').length).toBe(1);
});

test("owned and equipped cosmetics start selected without pending changes or an unequip warning", () => {
  result.data = {
    catalog,
    user: { id: 4, username: "listener one" },
    state: {
      owned: [catalog[0]!],
      equipped: [{ id: catalog[0]!.id, slot: "accessory", options: {} }],
      showCosmetics: true,
    },
  };
  result.error = null;
  const $ = render();
  expect($("fieldset button[aria-pressed=true]").text()).toContain("Tiny Crown");
  expect($('[role="status"]').text()).toBe("To grant: 0. To revoke: 0.");
  expect(
    $("button")
      .filter((_, b) => $(b).text().includes("Apply"))
      .attr("aria-disabled")
  ).toBe("true");
});

test("a failed load keeps the section but shows the error state", () => {
  result.data = null;
  result.error = Object.assign(new Error("Cosmetics down"), { status: 500 });
  const $ = render();
  expect($("h2").text()).toBe("Cosmetics");
  expect($(".state.error").text()).toContain("Cosmetics down");
  expect($("fieldset").length).toBe(0);
});
