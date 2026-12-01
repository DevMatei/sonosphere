import { expect, test } from "bun:test";
import { installBrowserStubs, renderPage, resetTitles, setAuth, titles } from "./test-utils";

installBrowserStubs();
const { Onboarding } = await import("./onboarding");

test("renders the onboarding shell on the first step", () => {
  resetTitles();
  setAuth({ username: "alice" });
  const $ = renderPage(<Onboarding />);
  expect(titles.at(-1)).toBe("common.titleWelcome");
  expect($(".ob").attr("data-step")).toBe("hello");
  expect($(".ob").attr("style")).toContain("top:58px");
  expect($(".ob-stars i").length).toBe(70);
  expect($(".ob-system .ob-orbit").length).toBe(1);
  expect($(".ob-system svg.ob-planet").length).toBe(1);
  expect($(".ob-progress span").length).toBe(5);
  expect($(".ob-progress span").first().hasClass("on")).toBe(true);
  expect($(".ob-skip").attr("href")).toBe("/");
  expect($(".ob-skip").text()).toBe("onboarding.skip");
  expect($(".ob-stage").length).toBe(1);
});

test("returns directly to Connect after configuring an application", () => {
  const $ = renderPage(<Onboarding />, { route: "/welcome?step=connect" });
  expect($(".ob").attr("data-step")).toBe("connect");
  expect($(".ob-progress span").eq(3).hasClass("on")).toBe(true);
});

test("ignores unsupported onboarding step parameters", () => {
  const $ = renderPage(<Onboarding />, { route: "/welcome?step=done" });
  expect($(".ob").attr("data-step")).toBe("hello");
});

test("keeps the progress track and skip link for visitors without an account", () => {
  setAuth(null);
  const $ = renderPage(<Onboarding />);
  expect($(".ob-progress .on").length).toBe(1);
  expect($(".ob-skip").length).toBe(1);
  expect($(".ob-burst").length).toBe(0);
});
