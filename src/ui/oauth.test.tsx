import "../test-i18n";
import { expect, test } from "bun:test";
import { load } from "cheerio";
import { renderToStaticMarkup } from "react-dom/server";
import { OAuthButtons, OAuthMark, oauthError, oauthStart } from "./oauth";

test("builds a start URL that carries the intent and an optional next page", () => {
  expect(oauthStart("discord", "login")).toBe("/api/auth/oauth/discord/start?intent=login");
  expect(oauthStart("google", "link", "/")).toBe("/api/auth/oauth/google/start?intent=link");
  expect(oauthStart("twitch", "login", "/settings?tab=account")).toBe(
    "/api/auth/oauth/twitch/start?intent=login&next=%2Fsettings%3Ftab%3Daccount"
  );
});

test("maps OAuth error codes to messages and ignores unknown ones", () => {
  const off = load(renderToStaticMarkup(<>{oauthError("off")}</>));
  expect(off.text()).toContain("isn't available");
  const email = load(renderToStaticMarkup(<>{oauthError("email")}</>));
  expect(email.text()).toMatch(/email/i);
  expect(email("svg").length).toBe(1);
  expect(oauthError(null)).toBeNull();
  expect(oauthError("something-new")).toBeNull();
});

test("oauth buttons link each provider through the start route", () => {
  const $ = load(
    renderToStaticMarkup(
      <OAuthButtons
        providers={[
          { id: "discord", label: "Discord" },
          { id: "google", label: "Google" },
        ]}
        next="/welcome"
      />
    )
  );
  expect(
    $("a")
      .map((_, a) => $(a).attr("href"))
      .get()
  ).toEqual([
    "/api/auth/oauth/discord/start?intent=login&next=%2Fwelcome",
    "/api/auth/oauth/google/start?intent=login&next=%2Fwelcome",
  ]);
  expect($("a").first().text()).toContain("Continue with Discord");
  expect($(".oauth-or").text()).toBe("or");
  expect($("a svg").length).toBe(2);
});

test("no providers render nothing, and unknown marks stay empty", () => {
  expect(renderToStaticMarkup(<OAuthButtons providers={[]} next="/" />)).toBe("");
  expect(renderToStaticMarkup(<OAuthMark id="mystery" />)).toBe("");
  expect(renderToStaticMarkup(<OAuthMark id="twitch" />)).toContain("<svg");
});
