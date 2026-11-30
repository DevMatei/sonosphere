import { expect, test } from "bun:test";
import { load } from "cheerio";
import { renderToStaticMarkup } from "react-dom/server";
import { MemoryRouter } from "react-router-dom";
import { t } from "../../i18n";
import { userUrl } from "../../lib";
import Done from "./done";

function render(username: string | undefined, importing: boolean) {
  return load(
    renderToStaticMarkup(
      <MemoryRouter>
        <Done username={username} importing={importing} />
      </MemoryRouter>
    )
  );
}

test("links to the finished profile after an import", () => {
  const $ = render("listener", true);
  expect($(".ob-title").text()).toBe(t("onboarding.doneTitle"));
  expect($(".ob-lede").text()).toBe(t("onboarding.doneImporting"));
  expect($("a.ob-go").attr("href")).toBe(userUrl("listener"));
  expect($("a.ob-go").text()).toContain(t("onboarding.goProfile"));
  expect($("a.ob-go svg").length).toBe(1);
  expect($("a[href='/charts']").text()).toBe(t("onboarding.exploreCharts"));
});

test("uses the fresh-start copy and falls back to home without a username", () => {
  const $ = render(undefined, false);
  expect($(".ob-lede").text()).toBe(t("onboarding.doneFresh"));
  expect($("a.ob-go").attr("href")).toBe("/");
  expect($("a.ob-go").text()).toContain(t("onboarding.goProfile"));
});
