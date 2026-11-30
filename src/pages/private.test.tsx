import { expect, test } from "bun:test";
import { load } from "cheerio";
import { renderToStaticMarkup } from "react-dom/server";
import { MemoryRouter } from "react-router-dom";
import { AuthContext } from "../lib";
import type { Me } from "../../shared/auth";
import { Private } from "./private";

function render(me: Me | null, entry = "/settings?tab=account"): ReturnType<typeof load> {
  const child = <p id="secret">private content</p>;
  return load(
    renderToStaticMarkup(
      <AuthContext.Provider value={{ me, setMe: () => {}, refresh: () => {} }}>
        <MemoryRouter initialEntries={[entry]}>
          <Private>{child}</Private>
        </MemoryRouter>
      </AuthContext.Provider>
    )
  );
}

test("shows the page to a signed-in viewer", () => {
  const $ = render({ id: 1, username: "viewer" } as Me);
  expect($("#secret").text()).toBe("private content");
});

test("renders no protected content for a guest", () => {
  const $ = render(null);
  expect($("#secret").length).toBe(0);
  expect($.text()).toBe("");
});
