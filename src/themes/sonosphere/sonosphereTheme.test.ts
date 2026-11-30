import { expect, test } from "bun:test";
import { isDefinedTheme } from "@astryxdesign/core/theme";
import { sonosphereTheme } from "./sonosphereTheme";

test("defines a theme named sonosphere", () => {
  expect(sonosphereTheme.name).toBe("sonosphere");
  expect(isDefinedTheme(sonosphereTheme)).toBe(true);
});

test("resolves every token to a CSS string", () => {
  for (const [key, value] of Object.entries(sonosphereTheme.tokens)) {
    expect(typeof value, key).toBe("string");
  }
});

test("resolves colour tuples into light and dark values", () => {
  expect(sonosphereTheme.tokens["--color-accent"]).toBe("light-dark(#2438d6, #5468ff)");
  expect(sonosphereTheme.tokens["--color-on-accent"]).toBe("light-dark(#ffffff, #ffffff)");
  expect(sonosphereTheme.tokens["--color-background-body"]).toBe("light-dark(#ffffff, #0c0d10)");
  expect(sonosphereTheme.tokens["--color-text-accent"]).toBe("light-dark(#2438d6, #ffd257)");
  expect(sonosphereTheme.tokens["--color-error"]).toBe("light-dark(#1a299f, #ff8f7d)");
});

test("keeps authored token values for programmatic rendering", () => {
  expect(sonosphereTheme.__inputTokens?.["--color-accent"]).toEqual(["#2438d6", "#5468ff"]);
  expect(sonosphereTheme.__inputTokens?.["--color-on-accent"]).toEqual(["#ffffff", "#ffffff"]);
  expect(sonosphereTheme.__inputTokens?.["--shadow-low"]).toBe("0 0 0 transparent");
});

test("uses Source Sans 3 for body and heading text", () => {
  const font = '"Source Sans 3 Variable", "Helvetica Neue", Arial, sans-serif';
  expect(sonosphereTheme.tokens["--font-family-body"]).toBe(font);
  expect(sonosphereTheme.tokens["--font-family-heading"]).toBe(font);
  expect(sonosphereTheme.tokens["--font-size-base"]).toBe("1rem");
});

test("squares every corner", () => {
  const radius = Object.entries(sonosphereTheme.tokens).filter(([key]) => key.startsWith("--radius-"));
  expect(radius.length).toBeGreaterThan(0);
  for (const [key, value] of radius) expect(value, key).toBe("0px");
});

test("flattens shadows and removes every duration", () => {
  expect(sonosphereTheme.tokens["--shadow-low"]).toBe("0 0 0 transparent");
  expect(sonosphereTheme.tokens["--shadow-med"]).toBe("0 0 0 transparent");
  expect(sonosphereTheme.tokens["--shadow-high"]).toBe("0 0 0 transparent");

  const durations = Object.entries(sonosphereTheme.tokens).filter(([key]) => key.startsWith("--duration-"));
  expect(durations.length).toBeGreaterThan(0);
  for (const [key, value] of durations) expect(value, key).toBe("0ms");
});

test("pins the button variants to flat, square styling", () => {
  expect(sonosphereTheme.components?.button).toMatchObject({
    base: { fontWeight: "600", borderRadius: "0px" },
    "variant:primary": {
      backgroundColor: "var(--color-accent)",
      color: "var(--color-on-accent)",
    },
    "variant:secondary": {
      backgroundColor: "transparent",
      color: "var(--color-text-primary)",
      borderWidth: "2px",
      borderStyle: "solid",
      borderColor: "var(--color-text-primary)",
    },
    "variant:destructive": {
      backgroundColor: "var(--color-text-primary)",
      color: "var(--color-background-body)",
    },
  });
});
