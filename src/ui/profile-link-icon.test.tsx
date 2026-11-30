import { expect, test } from "bun:test";
import { load } from "cheerio";
import { renderToStaticMarkup } from "react-dom/server";
import { ProfileLinkIcon } from "./profile-link-icon";

test("known hosts get their brand mark", () => {
  const github = load(renderToStaticMarkup(<ProfileLinkIcon url="https://github.com/someone" />));
  expect(github("svg").attr("class")).toBe("ico shrink-0");
  expect(github("svg").attr("viewBox")).toBe("0 0 24 24");
  expect(github("svg path").length).toBe(1);

  const subdomain = load(renderToStaticMarkup(<ProfileLinkIcon url="https://open.spotify.com/user/x" />));
  expect(subdomain("svg path").attr("d")).toContain("M12 0C5.4 0");
});

test("sonosphere links use the site mark", () => {
  const $ = load(renderToStaticMarkup(<ProfileLinkIcon url="https://sonosphere.fm/user/owner" />));
  expect($("svg").attr("class")).toBe("ico shrink-0");
  expect($("circle").length).toBe(1);
  expect($("ellipse").length).toBe(1);
});

test("unknown and invalid links fall back to a plain link icon", () => {
  const unknown = load(renderToStaticMarkup(<ProfileLinkIcon url="https://example.com/me" />));
  expect(unknown("svg").attr("class")).toBe("ico shrink-0");
  expect(unknown("svg").attr("viewBox")).toBeTruthy();
  expect(unknown("svg path").length).toBeGreaterThan(0);
  const invalid = load(renderToStaticMarkup(<ProfileLinkIcon url="not a url" />));
  expect(invalid("svg").length).toBe(1);
});
