import { useLayoutEffect, useMemo, type CSSProperties } from "react";
import { isProfileAccent } from "../../shared/profile-accent";
import type { UserAppearance } from "../../shared/username-fonts";
import { useAuth } from "../lib";

function luminance(hex: string) {
  const channels = [1, 3, 5].map((offset) => {
    const value = parseInt(hex.slice(offset, offset + 2), 16) / 255;
    return value <= 0.04045 ? value / 12.92 : ((value + 0.055) / 1.055) ** 2.4;
  });
  return channels[0] * 0.2126 + channels[1] * 0.7152 + channels[2] * 0.0722;
}

function contrast(a: string, b: string) {
  const x = luminance(a);
  const y = luminance(b);
  return (Math.max(x, y) + 0.05) / (Math.min(x, y) + 0.05);
}

function mix(hex: string, base: string, amount: number) {
  return (
    "#" +
    [1, 3, 5]
      .map((offset) => {
        const channel = parseInt(hex.slice(offset, offset + 2), 16);
        const other = parseInt(base.slice(offset, offset + 2), 16);
        return Math.round(channel * amount + other * (1 - amount))
          .toString(16)
          .padStart(2, "0");
      })
      .join("")
  );
}

// Move toward black/white until the color reaches `min` contrast on every supplied surface.
function textTone(hex: string, dark: boolean, backgrounds: string[], min = 7) {
  for (let step = 0; step <= 100; step++) {
    const color = mix(dark ? "#ffffff" : "#000000", hex, step / 100);
    if (backgrounds.every((background) => contrast(color, background) >= min)) return color;
  }
  return dark ? "#ffffff" : "#000000";
}

const onColor = (hex: string) => (contrast(hex, "#000000") > contrast(hex, "#ffffff") ? "#000000" : "#ffffff");

const paletteCache = new Map<string, CSSProperties>();

export function profileAccentStyle(user: UserAppearance): CSSProperties | undefined {
  if (!isProfileAccent(user.profileAccent)) return undefined;
  const start = user.profileAccent.toLowerCase();
  const end = isProfileAccent(user.profileAccentEnd) ? user.profileAccentEnd.toLowerCase() : start;
  const key = `${start}${end}`;
  const cached = paletteCache.get(key);
  if (cached) return cached;
  const pair = (amount: number, light = "#fffdf7", dark = "#101012") =>
    `light-dark(${mix(start, light, amount)}, ${mix(start, dark, amount * 0.32)})`;
  const surface = (amount: number, darkAmount = amount) =>
    `linear-gradient(110deg, light-dark(${mix(start, "#fffdf7", amount)}, ${mix(start, "#101012", darkAmount)}), light-dark(${mix(end, "#fffdf7", amount)}, ${mix(end, "#101012", darkAmount)}))`;
  const lightSurfaces = [start, end].map((color) => mix(color, "#fffdf7", 0.32));
  const darkSurfaces = [start, end].map((color) => mix(color, "#101012", 0.13));
  // Very dark accents would vanish into the dark page, so lift them to UI contrast there.
  const startDark = textTone(start, true, darkSurfaces, 3);
  const endDark = textTone(end, true, darkSurfaces, 3);
  // White is readable across the entire sRGB gradient, including its middle.
  const barStart = textTone(start, false, ["#ffffff"]);
  const barEnd = textTone(end, false, ["#ffffff"]);
  // Tailwind's CSS optimizer drops all but one color-mix() custom property per rule, so mixes live here.
  const lightBg = mix(start, "#fffdf7", 0.12);
  const darkBg = mix(start, "#101012", 0.048);
  const onBg = (light: string, dark: string, amount: number) =>
    `light-dark(${mix(light, lightBg, amount)}, ${mix(dark, darkBg, amount * 0.4)})`;
  const style = {
    "--profile-line": onBg(start, startDark, 0.25),
    "--profile-tint": onBg(start, startDark, 0.18),
    "--profile-faint": onBg(start, startDark, 0.08),
    "--profile-now-hover": onBg(start, startDark, 0.23),
    "--profile-black": mix(start, "#080808", 0.08),
    "--profile-zebra": `${start}0d`,
    "--profile-wash": `${start}1f`,
    "--profile-chart": `linear-gradient(90deg, ${onBg(start, startDark, 0.24)}, ${onBg(end, endDark, 0.24)})`,
    "--profile-accent": `light-dark(${start}, ${startDark})`,
    "--profile-accent-raw": start,
    "--profile-accent-end": `light-dark(${end}, ${endDark})`,
    "--profile-text": `light-dark(${textTone(start, false, lightSurfaces)}, ${textTone(start, true, darkSurfaces)})`,
    "--profile-on-accent": `light-dark(${onColor(start)}, ${onColor(startDark)})`,
    "--profile-bg": pair(0.12),
    "--profile-panel": pair(0.2),
    "--profile-card": pair(0.07),
    "--profile-fill": pair(0.24),
    "--profile-fill-hover": pair(0.3),
    "--profile-edge": pair(0.55),
    "--profile-page": surface(0.12, 0.045),
    "--profile-surface": surface(0.2, 0.08),
    "--profile-shell-bar": `linear-gradient(110deg, light-dark(${barStart}, ${mix(start, "#101114", 0.16)}), light-dark(${barEnd}, ${mix(end, "#101114", 0.16)}))`,
    "--profile-banner-shade": `linear-gradient(0deg, light-dark(${mix(start, "#fffdf7", 0.12)}, ${mix(start, "#101012", 0.12)}), transparent 45%), linear-gradient(90deg, light-dark(${mix(start, "#fffdf7", 0.12)}b8, ${mix(start, "#101012", 0.12)}b8), light-dark(${mix(end, "#fffdf7", 0.12)}2e, ${mix(end, "#101012", 0.12)}2e))`,
    "--profile-bar": barStart,
  } as CSSProperties;
  if (paletteCache.size >= 32) paletteCache.delete(paletteCache.keys().next().value!);
  paletteCache.set(key, style);
  return style;
}

const shellPalettes = new Map<string, CSSProperties>();
let applied: Record<string, string> = {};

function applyShellPalette() {
  const root = document.documentElement;
  const style = shellPalettes.get("profile") ?? shellPalettes.get("personal");
  const next: Record<string, string> = style ? (style as Record<string, string>) : {};
  for (const key of Object.keys(applied)) {
    if (!Object.hasOwn(next, key)) root.style.removeProperty(key);
  }
  for (const [key, value] of Object.entries(next)) {
    if (applied[key] !== value) root.style.setProperty(key, value);
  }
  applied = next;
  if (style && root.getAttribute("data-profile-shell") !== "custom") root.setAttribute("data-profile-shell", "custom");
  if (!style && root.hasAttribute("data-profile-shell")) root.removeAttribute("data-profile-shell");
}

function useShellPalette(key: "personal" | "profile", profileAccent?: string | null, profileAccentEnd?: string | null) {
  const start = isProfileAccent(profileAccent) ? profileAccent.toLowerCase() : undefined;
  const end = start && isProfileAccent(profileAccentEnd) ? profileAccentEnd.toLowerCase() : start;
  const style = useMemo(() => profileAccentStyle({ profileAccent: start, profileAccentEnd: end }), [start, end]);
  useLayoutEffect(() => {
    if (style) shellPalettes.set(key, style);
    else shellPalettes.delete(key);
    applyShellPalette();
  }, [key, style]);
  useLayoutEffect(
    () => () => {
      // Let an incoming profile claim the palette in the same commit before restoring the personal colors.
      if (shellPalettes.delete(key)) queueMicrotask(applyShellPalette);
    },
    [key]
  );
}

export function PersonalShellTheme() {
  const { me } = useAuth();
  const user = me?.useProfileTheme ? me : null;
  useShellPalette("personal", user?.profileAccent, user?.profileAccentEnd);
  return null;
}

/** Layout cleanup also runs when Suspense hides a profile during navigation. */
export function ProfileShellTheme({ user, name }: { user: UserAppearance & { username: string }; name: string }) {
  // useApi defers paths, so the loaded profile may still belong to the previous route.
  const current = user.username.toLowerCase() === name.toLowerCase() ? user : null;
  useShellPalette("profile", current?.profileAccent, current?.profileAccentEnd);
  return null;
}
