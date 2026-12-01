import { defineTheme } from "@astryxdesign/core/theme";
import { neutralTheme } from "@astryxdesign/theme-neutral";

const FONT = { family: "Source Sans 3 Variable", fallbacks: '"Helvetica Neue", Arial, sans-serif' };
const NONE = "0 0 0 transparent";
const OFF = "0ms";

export const sonosphereTheme = defineTheme({
  name: "sonosphere",
  extends: neutralTheme,
  typography: { scale: { base: 16, ratio: 1.2 }, body: FONT, heading: FONT },
  radius: { base: 0, multiplier: 0 },
  tokens: {
    "--color-accent": ["#2438d6", "#4a5cf5"],
    "--color-on-accent": ["#ffffff", "#ffffff"],
    "--color-accent-muted": ["#fbe3e1", "#252b42"],
    "--color-text-accent": ["#2438d6", "#ffd257"],
    "--color-icon-accent": ["#2438d6", "#ffd257"],
    "--color-background-body": ["#ffffff", "#0c0d10"],
    "--color-background-surface": ["#ffffff", "#1a1b1f"],
    "--color-background-card": ["#ffffff", "#1a1b1f"],
    "--color-background-popover": ["#ffffff", "#202125"],
    "--color-background-muted": ["#f5f3ef", "#141518"],
    "--color-text-primary": ["#171717", "#f3efe4"],
    "--color-text-secondary": ["#4a4a4a", "#cbc9c4"],
    "--color-text-disabled": ["#9a9a9a", "#6f7079"],
    "--color-icon-primary": ["#171717", "#f3efe4"],
    "--color-icon-secondary": ["#767676", "#9b9ca3"],
    "--color-border": ["#e3e0db", "#2a2b30"],
    "--color-border-emphasized": ["#bdb9b2", "#45464f"],
    "--color-error": ["#1a299f", "#ff8f7d"],
    "--color-text-error": ["#1a299f", "#ff8f7d"],
    "--color-border-error": ["#1a299f", "#ff8f7d"],
    "--color-success": ["#1b7a3d", "#6fd492"],
    "--color-text-success": ["#1b7a3d", "#6fd492"],
    "--radius-inner": "0px",
    "--radius-element": "0px",
    "--radius-container": "0px",
    "--radius-page": "0px",
    "--radius-full": "0px",
    "--shadow-low": NONE,
    "--shadow-med": NONE,
    "--shadow-high": NONE,
    "--duration-exit": OFF,
    "--duration-fast": OFF,
    "--duration-fast-min": OFF,
    "--duration-fast-max": OFF,
    "--duration-medium": OFF,
    "--duration-medium-min": OFF,
    "--duration-medium-max": OFF,
    "--duration-slow": OFF,
    "--duration-slow-min": OFF,
    "--duration-slow-max": OFF,
  },
  components: {
    button: {
      base: { fontWeight: "600", borderRadius: "0px" },
      "variant:primary": { backgroundColor: "var(--color-accent)", color: "var(--color-on-accent)" },
      "variant:secondary": {
        backgroundColor: "transparent",
        color: "var(--color-text-primary)",
        borderWidth: "2px",
        borderStyle: "solid",
        borderColor: "var(--color-text-primary)",
      },
      "variant:destructive": { backgroundColor: "var(--color-text-primary)", color: "var(--color-background-body)" },
    },
  },
});
