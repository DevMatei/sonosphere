import "../../test-i18n";
import { expect, mock, test } from "bun:test";
import { load } from "cheerio";
import type { ChangeEvent, ReactElement, ReactNode } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { MemoryRouter } from "react-router-dom";
import { AuthContext } from "../../lib";
import { t } from "../../i18n";
import { makeMe } from "../test-fixtures";
import { CheckOption, ConfirmField, useSaveProfile } from "./shared";

function render(node: ReactNode) {
  return load(
    renderToStaticMarkup(
      <AuthContext.Provider value={{ me: makeMe(), setMe: () => {}, refresh: () => {} }}>
        <MemoryRouter>{node}</MemoryRouter>
      </AuthContext.Provider>
    )
  );
}

test("renders check options with their title, hint and state", () => {
  const $ = render(
    <CheckOption checked disabled title="Alerts" onChange={() => {}}>
      Only when someone mentions you
    </CheckOption>
  );
  const input = $("input[type=checkbox]");
  expect(input.attr("aria-label")).toBe("Alerts");
  expect(input.attr("aria-describedby")).toBe($(".check .muted.small").attr("id"));
  expect(input.attr("aria-describedby")).toBeTruthy();
  expect(input.attr("checked")).toBeDefined();
  expect(input.attr("aria-disabled")).toBe("true");
  expect($(".check b").text()).toBe("Alerts");
  expect($(".check .muted.small").text()).toBe("Only when someone mentions you");
});

test("gives each checkbox its own hint", () => {
  const $ = render(
    <>
      <CheckOption checked={false} title="Alerts" onChange={() => {}}>
        Mentions only
      </CheckOption>
      <CheckOption checked={false} title="Messages" onChange={() => {}}>
        Friends only
      </CheckOption>
    </>
  );
  const hints = $("input[type=checkbox]")
    .toArray()
    .map((input) => $(input).attr("aria-describedby"));
  expect(hints.every(Boolean)).toBe(true);
  expect(new Set(hints).size).toBe(2);
  expect(
    $("[id]")
      .filter((_, hint) => $(hint).attr("id") === hints[0])
      .text()
  ).toBe("Mentions only");
  expect(
    $("[id]")
      .filter((_, hint) => $(hint).attr("id") === hints[1])
      .text()
  ).toBe("Friends only");
});

test("forwards the checkbox value to onChange", () => {
  const onChange = mock();
  let change: ((e: ChangeEvent<HTMLInputElement>) => void) | undefined;
  function Probe() {
    const element = CheckOption({
      checked: false,
      title: "Alerts",
      onChange,
      children: "Hint",
    }) as ReactElement<{ children: [ReactElement<{ onChange: (e: ChangeEvent<HTMLInputElement>) => void }>] }>;
    change = element.props.children[0].props.onChange;
    return element;
  }
  render(<Probe />);
  change!({ target: { checked: true } } as ChangeEvent<HTMLInputElement>);
  expect(onChange).toHaveBeenCalledWith(true);
});

test("asks for the current password when the account has one", () => {
  const $ = render(<ConfirmField value="" onChange={() => {}} />);
  const input = $("input[type=password]");
  expect(input.attr("required")).toBeDefined();
  expect(input.attr("autocomplete")).toBe("current-password");
  expect($("body").text()).toContain(t("settings.confirmWithPassword"));
  expect($("a[href='/settings/account']").length).toBe(0);
});

test("points passwordless accounts at the account page instead", () => {
  const $ = load(
    renderToStaticMarkup(
      <AuthContext.Provider value={{ me: makeMe({ hasPassword: false }), setMe: () => {}, refresh: () => {} }}>
        <MemoryRouter>
          <ConfirmField value="" onChange={() => {}} />
        </MemoryRouter>
      </AuthContext.Provider>
    )
  );
  expect($("input[type=password]").length).toBe(0);
  expect($("a[href='/settings/account']").text()).toBe(t("settings.tabAccount"));
});

test("exposes the profile save action", () => {
  let state: ReturnType<typeof useSaveProfile> | undefined;
  function Probe() {
    state = useSaveProfile();
    return <span data-busy={String(state.act.busy)} />;
  }
  const $ = render(<Probe />);
  expect($("span").attr("data-busy")).toBe("false");
  expect(typeof state?.save).toBe("function");
  expect(state?.act.note).toBeNull();
});
