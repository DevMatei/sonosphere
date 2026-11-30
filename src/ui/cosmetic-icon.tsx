import type { Cosmetic } from "../../shared/cosmetics";
import { pixelCollection } from "../../shared/pixel-cosmetics";
import { CosmeticDecoration } from "./cosmetics";
import { PixelSprite } from "./pixel-sprite";

const glyphs: Record<string, string> = {
  "fx.sparkles": "M12 2l2.5 7.5L22 12l-7.5 2.5L12 22l-2.5-7.5L2 12l7.5-2.5z",
  "fx.cursor": "M4 3l15 8-7 2-2 7zM17 3v4m-2-2h4",
  "fx.confetti": "M4 20l4-12 8 8zM13 6l2-3m3 9 3-2m-3-4 3-3",
  "fx.leaves": "M5 19C2 8 12 4 20 4c0 11-5 16-15 15zm0 0L16 8",
  "fx.snow": "M12 2v20M3 7l18 10M3 17L21 7M8 4l4 4 4-4M8 20l4-4 4 4",
  "fx.fireflies": "M12 6v12m-6-6h12M4 5h2m13 14h2M19 4v3",
  "fx.ripple": "M12 12m-3 0a3 3 0 1 0 6 0 3 3 0 1 0-6 0m-6 0a9 9 0 1 0 18 0 9 9 0 1 0-18 0",
  "fx.bokeh": "M9 10m-6 0a6 6 0 1 0 12 0 6 6 0 1 0-12 0M16 16m-5 0a5 5 0 1 0 10 0 5 5 0 1 0-10 0",
  "scrob.heart": "M12 20l-8-8a5 5 0 0 1 8-6 5 5 0 0 1 8 6z",
  "scrob.notes": "M8 17V5l12-2v12M8 9l12-2M8 17c0 4-6 4-6 1s6-4 6-1zm12-2c0 4-6 4-6 1s6-4 6-1z",
  "scrob.spark": "M12 2v20M2 12h20M5 5l14 14M5 19 19 5M12 8l4 4-4 4-4-4z",
  "scrob.stars": "M12 2l3 6 7 1-5 5 1 7-6-3-6 3 1-7-5-5 7-1z",
  "scrob.bubbles": "M8 16m-5 0a5 5 0 1 0 10 0 5 5 0 1 0-10 0M17 7m-4 0a4 4 0 1 0 8 0 4 4 0 1 0-8 0",
  "scrob.aurora": "M2 16C8 1 13 21 22 6M2 21C8 6 13 26 22 11",
  "name.rainbow": "M3 17a9 9 0 0 1 18 0M6 17a6 6 0 0 1 12 0M9 17a3 3 0 0 1 6 0",
  "name.glitch": "M4 6h12m-8 4h12M3 14h10m-5 4h12",
  "name.neon": "M13 2l-9 12h7l-1 8 10-12h-7z",
  "name.wave": "M2 12c4-10 6 10 10 0s6 10 10 0",
  "name.fire": "M12 2c6 6 7 9 7 12a7 7 0 1 1-14 0c0-3 2-6 4-8l1 5z",
  "name.frost": "M12 2v20M3 7l18 10M3 17L21 7",
  "name.sparkle": "M9 3l2 5 5 2-5 2-2 5-2-5-5-2 5-2zm9 11v7m-3-3h6",
  "name.bounce": "M3 18c2-13 6-13 9 0 3-7 6-7 9 0M2 22h20",
  "name.chrome": "M12 2l9 7-3 10-6 3-6-3L3 9zm-9 7h18m-15 10 6-10 6 10",
  "name.eq": "M4 17v-5m4 5V7m4 10V3m4 14v-7m4 7v-4M2 21h20",
  "name.typewriter": "M3 6v12m4-3 4-9 4 9m-7-3h6m3 3h4",
  "name.shimmer": "M4 18 18 4m-8 16L20 10M3 12l9-9",
  "name.cascade": "M3 5h6m0 5h6m0 5h6M3 10h3m3 5h3m3 5h3",
  "name.decrypt": "M5 11h14v10H5zm3 0V7a4 4 0 0 1 7-3m-3 11v3",
  "name.vapor": "M4 18c-4-7 15-2 15-8 0-5-14 0-14-5m5 16c2-3 11-1 11-5",
  "name.marquee": "M3 5h18v14H3zm4 5h10m-10 4h10",
  "name.spotlight": "M4 3h8v4H4zm1 4L2 20h20L11 7",
  "name.halo": "M12 12a10 4 0 1 0 0-8 10 4 0 1 0 0 8zm-5 7h10",
  "name.echo": "M4 8v8m5-11c5 3 5 11 0 14m5-17c8 4 8 16 0 20",
};

const parts = {
  accessory: "accessory",
  frame: "frame",
  name_fx: "name",
  page_fx: "page",
  scrobble_fx: "scrob",
} as const;
const slotGlyphs = {
  accessory: "M3 16l2-9 5 4h4l5-4 2 9-3 4H6z",
  frame: "M12 2a10 10 0 1 0 0 20 10 10 0 1 0 0-20zm0 4a6 6 0 1 0 0 12 6 6 0 1 0 0-12z",
  name_fx: "M3 19l6-14 6 14m-10-5h8m6-4v8m-4-4h8",
  page_fx: glyphs["fx.sparkles"],
  scrobble_fx: glyphs["scrob.notes"],
};

export function CosmeticIcon({ item }: { item: Pick<Cosmetic, "id" | "slot"> }) {
  const art = pixelCollection(item.id);
  if (item.id && (item.slot === "accessory" || item.slot === "frame")) {
    return (
      <span className="cos-item-icon cos-icon-avatar cos-avatar" aria-hidden="true">
        <CosmeticDecoration appearance={{ cosmetics: [{ ...item, options: {} }], showCosmetics: false }} />
      </span>
    );
  }
  return (
    <span className="cos-item-icon" aria-hidden="true">
      {art ? (
        <PixelSprite art={art} part={parts[item.slot]} />
      ) : (
        <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.7" strokeLinejoin="round">
          <path d={glyphs[item.id] ?? slotGlyphs[item.slot]} />
        </svg>
      )}
    </span>
  );
}
