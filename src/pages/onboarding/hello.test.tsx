import "../../test-i18n";
import { expect, test } from "bun:test";
import { load } from "cheerio";
import type { ReactElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { MemoryRouter } from "react-router-dom";
import { t } from "../../i18n";
import Hello from "./hello";

function render(username?: string) {
  return load(
    renderToStaticMarkup(
      <MemoryRouter>
        <Hello username={username} onNext={() => {}} />
      </MemoryRouter>
    )
  );
}

test("greets the new listener by name", () => {
  const $ = render("listener");
  expect($(".ob-name").text()).toBe("listener");
  expect($("h1").text()).toContain(t("onboarding.welcomeTitle").replace("{name}", "listener"));
  expect($(".ob-lede").text()).toBe(t("onboarding.welcomeBody"));
  expect($(".ob-go").text()).toContain(t("onboarding.getStarted"));
  expect($(".ob-go svg").length).toBe(1);
});

test("still renders a welcome without a username", () => {
  const $ = render();
  expect($(".ob-name").text()).toBe("");
  expect($(".ob-title").text()).not.toContain("listener");
  expect($(".ob-go").length).toBe(1);
});

test("calls onNext from the get started button", () => {
  let next = 0;
  const tree = Hello({ username: "listener", onNext: () => next++ }) as ReactElement<{
    children: ReactElement<{ children: ReactElement<{ onClick: () => void }> }>[];
  }>;
  tree.props.children[2].props.children.props.onClick();
  expect(next).toBe(1);
});
