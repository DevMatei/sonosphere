import { expect, test } from "bun:test";
import { localizeGuestHome, SHELL_LABELS } from "./home-shell";

test("replaces every guest-shell label token", () => {
  const html = Object.values(SHELL_LABELS).join("|");
  const labels = Object.fromEntries(Object.keys(SHELL_LABELS).map((key) => [key, `<${key}>`]));
  expect(localizeGuestHome(html, labels as Record<keyof typeof SHELL_LABELS, string>)).toBe(
    Object.keys(SHELL_LABELS)
      .map((key) => `<${key}>`)
      .join("|")
  );
});
