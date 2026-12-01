import { expect, test } from "bun:test";
import { load } from "cheerio";
import { renderToStaticMarkup } from "react-dom/server";
import { Username } from "./username";
import type { EquippedCosmetic } from "../../shared/cosmetics";

const cosmetic = (slot: EquippedCosmetic["slot"], id: string, color?: string): EquippedCosmetic => ({
  slot,
  id,
  options: { color },
});

function render(element: Parameters<typeof renderToStaticMarkup>[0]) {
  return load(renderToStaticMarkup(element));
}

test("renders a plain username without any name effect", () => {
  const $ = render(<Username user={{ username: "quietlistener", usernameFont: "default", cosmetics: [] }} />);
  expect($("span").text()).toBe("quietlistener");
  expect($("[data-name-fx]").attr("data-name-fx")).toBeUndefined();
  expect($(".cos-pixel-letter").length).toBe(0);
});

test("the name prop wins over the user without loading its font during server rendering", () => {
  const $ = render(
    <Username
      user={{ username: "owner", cosmetics: [] }}
      name="guest"
      font="inter"
      className="credit-name"
      title="credited"
    />
  );
  expect($(".credit-name").text()).toBe("guest");
  expect($(".credit-name").attr("title")).toBe("credited");
  expect($(".credit-name").attr("style")).toBeUndefined();
});

test("a missing appearance falls back to the plain name while it loads", () => {
  const $ = render(<Username name="someone" />);
  expect($.text()).toBe("someone");
});

test("letters animate for bounce, cascade and marquee effects", () => {
  for (const id of ["name.bounce", "name.cascade", "name.marquee"]) {
    const $ = render(
      <Username user={{ username: "wavy", usernameFont: "default", cosmetics: [cosmetic("name_fx", id)] }} />
    );
    expect($("[data-name-fx]").attr("data-name-fx")).toBe(id.slice(5));
    expect(
      $("[data-name-fx] > span")
        .map((_, span) => $(span).text())
        .get()
    ).toEqual(["w", "a", "v", "y"]);
  }
});

test("pixel names render one sprite letter per character", () => {
  const $ = render(
    <Username
      user={{
        username: "pixel",
        usernameFont: "default",
        cosmetics: [cosmetic("name_fx", "name.pixel-mixtape", "rose")],
      }}
    />
  );
  expect($("[data-name-fx]").attr("data-name-fx")).toBe("pixel-mixtape");
  expect($("[data-name-palette]").attr("data-name-palette")).toBe("rose");
  expect($(".cos-pixel-letter").length).toBe(5);
  expect($(".cos-pixel-name svg").length).toBe(1);
  expect($(".cos-pixel-letter").first().attr("style")).toContain("--letter:0");
});

test("decrypt hides a scrambled copy from assistive tech", () => {
  const $ = render(
    <Username
      user={{ username: "secret", usernameFont: "default", cosmetics: [cosmetic("name_fx", "name.decrypt")] }}
    />
  );
  expect($(".cos-decrypt-real").text()).toBe("secret");
  expect($(".cos-decrypt-scramble").attr("aria-hidden")).toBe("true");
  expect($(".cos-decrypt-scramble").text().length).toBe(6);
});

test("equalizer and sparkle effects add their decorations", () => {
  const eq = render(
    <Username user={{ username: "loud", usernameFont: "default", cosmetics: [cosmetic("name_fx", "name.eq")] }} />
  );
  expect(eq(".cos-eq i").length).toBe(8);
  const sparkle = render(
    <Username user={{ username: "shiny", usernameFont: "default", cosmetics: [cosmetic("name_fx", "name.sparkle")] }} />
  );
  expect(sparkle(".cos-name-particles i").length).toBe(9);
  expect(sparkle(".cos-name-particles").attr("aria-hidden")).toBe("true");
});
