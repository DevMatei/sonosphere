import { expect, test } from "bun:test";
import { load } from "cheerio";
import { renderToStaticMarkup } from "react-dom/server";
import { MemoryRouter } from "react-router-dom";
import { t } from "../i18n";
import Terms from "./terms";

const render = () =>
  load(
    renderToStaticMarkup(
      <MemoryRouter initialEntries={["/terms"]}>
        <Terms />
      </MemoryRouter>
    )
  );

test("renders the terms with their title and effective date", () => {
  const $ = render();
  expect($("h1").text()).toBe(t("common.titleTerms"));
  expect($(".legal").attr("dir")).toBe("ltr");
  expect($(".legal > p.muted").text()).toContain("Effective and last updated November 24, 2026");
});

test("links the privacy policy and the contact address", () => {
  const $ = render();
  expect($("a[href='/privacy']").first().text()).toBe("PRIVACY POLICY");
  expect($("a[href='mailto:legal@sonosphere.fm']").length).toBeGreaterThan(0);
  expect($("h2").first().text()).toBe("1. Definitions");
});
