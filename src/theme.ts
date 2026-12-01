import { useSyncExternalStore, type Dispatch, type SetStateAction } from "react";
import { flushSync } from "react-dom";
import type { ProfileSaved } from "../shared/account";
import { logger } from "../shared/log";
import { api, mergeProfile, type Me } from "./lib";

export type ThemePref = "light" | "system" | "dark";
const log = logger("theme");
const KEY = "spin.theme";

export function applyTheme(p: ThemePref) {
  const root = document.documentElement;
  if (p === "system") root.removeAttribute("data-scheme");
  else root.setAttribute("data-scheme", p);
  try {
    if (p === "system") localStorage.removeItem(KEY);
    else localStorage.setItem(KEY, p);
  } catch (e) {
    log.debug("could not save theme preference", { theme: p, error: e });
  }
}

export async function changeTheme(theme: ThemePref, update?: () => void) {
  const change = () => {
    applyTheme(theme);
    update?.();
  };
  const systemDark = matchMedia("(prefers-color-scheme: dark)").matches;
  const dark = (pref: ThemePref) => pref === "dark" || (pref === "system" && systemDark);
  if (
    !document.startViewTransition ||
    matchMedia("(prefers-reduced-motion: reduce)").matches ||
    dark(startingTheme()) === dark(theme)
  ) {
    change();
    return;
  }
  await document.startViewTransition(() => flushSync(change)).updateCallbackDone;
}

export async function saveTheme(theme: ThemePref, viewer: Me, setMe: Dispatch<SetStateAction<Me | null>>) {
  await changeTheme(theme, () => setMe(mergeProfile(viewer, { id: viewer.id, theme })));
  try {
    const { user } = await api<ProfileSaved>("/me", { method: "PATCH", body: { theme } });
    setMe(mergeProfile(viewer, user));
  } catch (error) {
    const rollback = mergeProfile(viewer, { id: viewer.id, theme: viewer.theme });
    setMe((current) => (current?.theme === theme ? rollback(current) : current));
    throw error;
  }
}

function startingTheme(): ThemePref {
  const s = document.documentElement.getAttribute("data-scheme");
  return s === "dark" || s === "light" ? s : "system";
}

function watchScheme(changed: () => void) {
  const observer = new MutationObserver(changed);
  observer.observe(document.documentElement, { attributes: true, attributeFilter: ["data-scheme"] });
  return () => observer.disconnect();
}

/** The theme on the page right now, so a signed-out switch re-renders whatever depends on it. */
export const usePageTheme = () => useSyncExternalStore(watchScheme, startingTheme);
