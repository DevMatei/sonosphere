import { expect, mock, test } from "bun:test";
import { load } from "cheerio";
import type { ReactElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { MemoryRouter } from "react-router-dom";
import { t } from "../../i18n";
import Origin from "./origin";

function render(choose: (route: "import" | "new") => void) {
  return load(
    renderToStaticMarkup(
      <MemoryRouter>
        <Origin choose={choose} />
      </MemoryRouter>
    )
  );
}

test("offers both import and fresh-start routes", () => {
  const $ = render(() => {});
  expect($("button.ob-card").length).toBe(2);
  expect(
    $(".ob-card-text b")
      .map((_, el) => $(el).text())
      .get()
  ).toEqual([t("onboarding.historyTitle"), t("onboarding.newTitle")]);
  expect($(".ob-card-sub").first().text()).toBe(t("onboarding.historyBody"));
  expect($(".ob-card-sub").last().text()).toBe(t("onboarding.newBody"));
  expect($(".ob-title").text()).toBe(t("onboarding.playedBefore"));
});

test("passes the chosen route to the caller", () => {
  const choose = mock();
  const tree = Origin({ choose }) as ReactElement<{
    children: [
      ReactElement,
      ReactElement<{ children: ReactElement<{ children: ReactElement<{ onClick: () => void }> }>[] }>,
    ];
  }>;
  const cards = tree.props.children[1].props.children.map((rise) => rise.props.children);
  cards[0].props.onClick();
  cards[1].props.onClick();
  expect(choose.mock.calls).toEqual([["import"], ["new"]]);
});
