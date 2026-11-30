import { expect, mock, test } from "bun:test";
import { load } from "cheerio";
import { renderToStaticMarkup } from "react-dom/server";
import { MemoryRouter } from "react-router-dom";
import type { OrphanList } from "../../../shared/admin-content";
import * as real from "../../lib";

const result: {
  data: OrphanList | null;
  error: Error | null;
  loading: boolean;
  reload: () => void;
} = { data: null, error: null, loading: false, reload: () => {} };
const paths: string[] = [];

mock.module("../../lib", () => ({
  ...real,
  useApi: (path: string) => {
    paths.push(path);
    return result;
  },
}));

const { Orphans } = await import("./orphans");

const list: OrphanList = {
  total: 3,
  items: [
    { id: 1, name: "Empty Track", artist: "Empty Artist", createdAt: 1_700_000_000, basePlaycount: 0 },
    { id: 2, name: "Imported Track", artist: "Imported Artist", createdAt: 1_700_000_000, basePlaycount: 12 },
  ],
};

function render(path = "/admin/catalogue?tab=orphans") {
  return load(
    renderToStaticMarkup(
      <MemoryRouter initialEntries={[path]}>
        <Orphans />
      </MemoryRouter>
    )
  );
}

test("lists orphaned tracks with counts and imported play counts", () => {
  result.data = list;
  result.error = null;
  paths.length = 0;
  const $ = render();
  expect(paths).toEqual(["/admin/catalogue/orphans?kind=track"]);
  expect($(".bulk-bar").text()).toContain("3 orphaned tracks");
  expect($(".bulk-bar").text()).toContain("showing the newest 2");
  expect($("tbody tr").length).toBe(2);
  expect($("tbody tr").first().text()).toContain("Empty Track");
  expect($("tbody tr").first().text()).toContain("by Empty Artist");
  expect($("tbody tr").first().text()).not.toContain("imported plays");
  expect($("tbody tr").last().text()).toContain("12 imported plays");
  expect($('tbody input[type="checkbox"]').length).toBe(2);
  expect($(".state.empty").length).toBe(0);
});

test("empty orphan list shows the cleanup-empty state and no table", () => {
  result.data = { total: 0, items: [] };
  result.error = null;
  const $ = render("/admin/catalogue?tab=orphans&kind=album&imported=1");
  expect($(".state.empty").text()).toContain("Nothing to clean up");
  expect($("table").length).toBe(0);
  expect($(".bulk-bar").text()).toContain("0 orphaned albums");
  expect($("tbody tr").length).toBe(0);
});

test("album rows use the album wording and include the imported filter", () => {
  result.data = list;
  result.error = null;
  paths.length = 0;
  const $ = render("/admin/catalogue?tab=orphans&kind=album&imported=1");
  expect(paths).toEqual(["/admin/catalogue/orphans?kind=album&imported=1"]);
  expect($(".muted.small").first().text()).toContain("no track points at them");
  expect($(".bulk-bar").text()).toContain("3 orphaned albums");
  expect($("input[type=checkbox]").first().is(":checked")).toBe(true);
});

test("a failed request shows the shared error state", () => {
  result.data = null;
  result.error = Object.assign(new Error("Catalogue unavailable"), { status: 500 });
  const $ = render();
  expect($(".state.error").text()).toContain("Catalogue unavailable");
  expect($("table").length).toBe(0);
});
