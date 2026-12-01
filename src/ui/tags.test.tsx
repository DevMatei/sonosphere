import "../test-i18n";
import { expect, test } from "bun:test";
import { load } from "cheerio";
import { renderToStaticMarkup } from "react-dom/server";
import { MemoryRouter } from "react-router-dom";
import { AuthContext } from "../lib";
import type { Me } from "../../shared/auth";
import { TagChips, Tagger } from "./tags";

const tagUrl = (name: string) => `/tag/${name.replaceAll(" ", "+")}`;

function render(children: Parameters<typeof renderToStaticMarkup>[0], me: Me | null = null) {
  return load(
    renderToStaticMarkup(
      <AuthContext.Provider value={{ me, setMe: () => {}, refresh: () => {} }}>
        <MemoryRouter>{children}</MemoryRouter>
      </AuthContext.Provider>
    )
  );
}

const me = { username: "owner" } as Me;

test("chips link every tag to its tag page", () => {
  const $ = render(<TagChips tags={[{ name: "shoegaze", count: 4 }, { name: "dream pop" }]} />);
  expect(
    $("a.chip")
      .map((_, a) => $(a).text())
      .get()
  ).toEqual(["shoegaze", "dream pop"]);
  expect($("a.chip").first().attr("href")).toBe(tagUrl("shoegaze"));
  expect($("a.chip").last().attr("href")).toBe(tagUrl("dream pop"));
  expect($("a.chip small").length).toBe(0);
});

test("an untagged item invites a signed-in listener to add tags", () => {
  const $ = render(<Tagger type="track" id={7} tags={[]} myTags={[]} />, me);
  expect($(".muted").text()).toBe("No tags yet.");
  expect($("button").text()).toContain("Add tags");
  expect($("a.chip").length).toBe(0);
});

test("existing tags stay visible and the button edits the listener's own tags", () => {
  const $ = render(
    <Tagger
      type="album"
      id={9}
      tags={[
        { name: "ambient", count: 12 },
        { name: "drone", count: 3 },
      ]}
      myTags={["ambient"]}
    />,
    me
  );
  expect(
    $("a.chip")
      .map((_, a) => $(a).text())
      .get()
  ).toEqual(["ambient", "drone"]);
  expect($("button").text()).toContain("Edit my tags");
  expect($("input").length).toBe(0);
});

test("guests see tags but cannot edit them", () => {
  const $ = render(<Tagger type="track" id={1} tags={[{ name: "pop", count: 1 }]} myTags={[]} />);
  expect($("a.chip").text()).toBe("pop");
  expect($("button").length).toBe(0);
  expect($("input").length).toBe(0);
});
