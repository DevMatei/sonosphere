import { expect, test } from "bun:test";
import { load } from "cheerio";
import { renderToStaticMarkup } from "react-dom/server";
import { MemoryRouter } from "react-router-dom";
import { t } from "../i18n";
import Guidelines from "./guidelines";

const render = () =>
  load(
    renderToStaticMarkup(
      <MemoryRouter initialEntries={["/guidelines"]}>
        <Guidelines />
      </MemoryRouter>
    )
  );

test("renders the guidelines with sections and the terms link", () => {
  const $ = render();
  expect($("h1").text()).toBe(t("common.titleGuidelines"));
  expect($("h2").first().text()).toBe("1. Safety");
  expect($("a[href='/terms']").length).toBeGreaterThan(0);
  expect($(".legal").text()).toContain("Scrobbles must reflect music you actually listened to");
});

test("links the privacy policy, API docs and appeal address", () => {
  const $ = render();
  expect($("a[href='/privacy']").length).toBe(1);
  expect($("a[href='/developers']").length).toBe(1);
  expect($("a[href='mailto:legal@sonosphere.fm']").length).toBe(1);
});
