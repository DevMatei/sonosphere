import { expect, test } from "bun:test";
import { load } from "cheerio";
import { renderToStaticMarkup } from "react-dom/server";
import { MemoryRouter } from "react-router-dom";
import { t } from "../../i18n";
import Connect from "./connect";

test("points both scrobbling routes at the applications settings", () => {
  const $ = load(
    renderToStaticMarkup(
      <MemoryRouter>
        <Connect onNext={() => {}} />
      </MemoryRouter>
    )
  );
  expect($(".ob-title").text()).toBe(t("onboarding.connectTitle"));
  expect($("a.ob-card").length).toBe(2);
  expect(
    $("a.ob-card")
      .map((_, el) => $(el).attr("href"))
      .get()
  ).toEqual(["/settings/applications", "/settings/applications"]);
  expect($(".ob-card-text b").first().text()).toBe("Spotify");
  expect($(".ob-card-text b").last().text()).toBe(t("onboarding.anyScrobblerTitle"));
  expect($("button.ob-card").length).toBe(0);
});

test("finishes the tour from the primary action", () => {
  const $ = load(
    renderToStaticMarkup(
      <MemoryRouter>
        <Connect onNext={() => {}} />
      </MemoryRouter>
    )
  );
  expect($(".ob-go").text()).toContain(t("onboarding.finish"));
  expect($(".ob-go svg").length).toBe(1);
});
