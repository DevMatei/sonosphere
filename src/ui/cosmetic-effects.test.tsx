import { expect, test } from "bun:test";
import { load } from "cheerio";
import { renderToStaticMarkup } from "react-dom/server";
import CosmeticEffects from "./cosmetic-effects";
import type { EquippedCosmetic } from "../../shared/cosmetics";

const cosmetic = (slot: EquippedCosmetic["slot"], id: string): EquippedCosmetic => ({ slot, id, options: {} });

function render(user: Parameters<typeof CosmeticEffects>[0]["user"], active: boolean, extra = {}) {
  return load(renderToStaticMarkup(<CosmeticEffects user={user} active={active} {...extra} />));
}

test("stays hidden when nothing equipped needs a canvas", () => {
  const $ = render({}, true);
  expect($("canvas.cos-canvas").is("[hidden]")).toBe(true);
  expect($("canvas").attr("aria-hidden")).toBe("true");
});

test("shows the page effect canvas only while active", () => {
  const user = { cosmetics: [cosmetic("page_fx", "fx.sparkles")] };
  expect(render(user, true)("canvas").is("[hidden]")).toBe(false);
  expect(render(user, false)("canvas").is("[hidden]")).toBe(true);
});

test("a scrobble effect needs a now-playing track", () => {
  const user = { cosmetics: [cosmetic("scrobble_fx", "scrob.heart")] };
  expect(render(user, true)("canvas").is("[hidden]")).toBe(true);
  expect(render(user, true, { nowPlaying: true })("canvas").is("[hidden]")).toBe(false);
});

test("contained canvases are marked for the settings preview", () => {
  const $ = render({ cosmetics: [cosmetic("page_fx", "fx.snow")] }, true, { contained: true });
  expect($("canvas").attr("data-contained")).toBe("");
});
