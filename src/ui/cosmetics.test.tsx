import { expect, test } from "bun:test";
import { load } from "cheerio";
import { renderToStaticMarkup } from "react-dom/server";
import { COSMETIC_COLORS, CosmeticAvatar, CosmeticDecoration } from "./cosmetics";
import type { EquippedCosmetic } from "../../shared/cosmetics";

const cosmetic = (slot: EquippedCosmetic["slot"], id: string, color?: string): EquippedCosmetic => ({
  slot,
  id,
  options: { color },
});

function render(element: Parameters<typeof renderToStaticMarkup>[0]) {
  return load(renderToStaticMarkup(element));
}

test("no equipped cosmetics means no decoration wrapper", () => {
  expect(renderToStaticMarkup(<CosmeticDecoration appearance={{ cosmetics: [] }} />)).toBe("");
  expect(renderToStaticMarkup(<CosmeticDecoration appearance={{}} />)).toBe("");
});

test("a frame and an accessory render in the decoration layer", () => {
  const $ = render(
    <CosmeticDecoration
      appearance={{
        showCosmetics: true,
        cosmetics: [cosmetic("frame", "frame.laurel"), cosmetic("accessory", "ears.fox", "red")],
      }}
    />
  );
  expect($(".cos-decoration").attr("data-motion")).toBe("on");
  expect($(".cos-frame-laurel").length).toBe(1);
  expect($("svg.cos-laurel").length).toBe(1);
  expect($(".cos-accessory").length).toBe(1);
  expect($(".cos-accessory").hasClass("cos-acc-ears-fox")).toBe(true);
  expect($(".cos-accessory").hasClass("cos-layer-back")).toBe(true);
  expect($(".cos-accessory").attr("aria-hidden")).toBe("true");
});

test("motion can be switched off while the decoration stays", () => {
  const $ = render(
    <CosmeticDecoration appearance={{ showCosmetics: false, cosmetics: [cosmetic("frame", "frame.tape")] }} />
  );
  expect($(".cos-decoration").attr("data-motion")).toBe("off");
  expect($(".cos-frame-tape .cos-frame-reels i").length).toBe(2);
});

test("front-layer accessories and pixel collections are supported", () => {
  const headphones = render(
    <CosmeticDecoration appearance={{ cosmetics: [cosmetic("accessory", "acc.headphones", "neon")] }} />
  );
  expect(headphones(".cos-accessory").hasClass("cos-layer-front")).toBe(true);
  expect(headphones(".cos-phones-neon").length).toBe(1);
  const pixel = render(<CosmeticDecoration appearance={{ cosmetics: [cosmetic("accessory", "acc.pixel-mixtape")] }} />);
  expect(pixel(".cos-accessory").hasClass("cos-layer-front")).toBe(true);
  expect(pixel(".cos-accessory svg").length).toBe(1);
  const frame = render(<CosmeticDecoration appearance={{ cosmetics: [cosmetic("frame", "frame.pixel-orbit")] }} />);
  expect(frame(".cos-pixel-frame").length).toBe(1);
  expect(frame(".cos-pixel-frame-rail").length).toBe(4);
});

test("unknown cosmetics and colors degrade without breaking the wrapper", () => {
  const $ = render(
    <CosmeticDecoration
      appearance={{ cosmetics: [cosmetic("frame", "frame.unknown"), cosmetic("accessory", "acc.unknown", "plaid")] }}
    />
  );
  expect($(".cos-decoration").length).toBe(1);
  expect($(".cos-frame").length).toBe(1);
  expect($(".cos-frame").text()).toBe("");
  expect($(".cos-accessory").length).toBe(0);
});

test("settings swatches expose a color for every pickable cosmetic", () => {
  expect(COSMETIC_COLORS.black).toBe("#2b2830");
  expect(COSMETIC_COLORS.orange).toBe("#e98b38");
  expect(COSMETIC_COLORS.neon).toBe("#6af4db");
  expect(COSMETIC_COLORS.wildflower).toBe("#a78bd6");
});

test("avatars render their image, size and equipped decoration", () => {
  const $ = render(
    <CosmeticAvatar
      name="owner"
      image="avatar.jpg"
      size={64}
      nowPlaying
      appearance={{ cosmetics: [cosmetic("frame", "frame.garden")] }}
    />
  );
  expect($(".cos-avatar").attr("style")).toContain("width:64px");
  expect($(".cos-avatar").attr("data-now-playing")).toBe("on");
  expect($(".cos-avatar img").attr("src")).toContain("avatar.jpg");
  expect($(".cos-frame-garden").length).toBe(1);
  expect($(".cos-garden").length).toBe(1);
});

test("avatars can wrap custom children and wait for loaded decoration", () => {
  const $ = render(
    <CosmeticAvatar name="owner">
      <span className="custom-face">face</span>
    </CosmeticAvatar>
  );
  expect($(".custom-face").text()).toBe("face");
  expect($(".cos-avatar").attr("data-now-playing")).toBe("off");
  expect($(".cos-decoration").length).toBe(0);
});
