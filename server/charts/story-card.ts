import { readdirSync } from "node:fs";
import { join } from "node:path";
import { createCanvas, GlobalFonts, Image, type SKRSContext2D } from "@napi-rs/canvas";

export type StoryTheme = "sun" | "blue" | "ink" | "paper" | "solar";
export type StoryRow = { title: string; sub: string; image: string | null };
export type StoryJob = {
  theme: StoryTheme;
  brand: string;
  footer: string;
  label: string;
  title: string;
  sub?: string;
  image?: string | null;
  round?: boolean;
  rows?: StoryRow[];
  bars?: { values: number[]; peak: number; ticks: string[] };
  summary?: {
    image: string | null;
    columns: { label: string; items: string[] }[];
    stats: { label: string; value: string }[];
  };
};

export const STORY_WIDTH = 1080;
export const STORY_HEIGHT = 1920;
const PAD = 84;
const FAMILY = "Radio Canada";
const THEMES: Record<StoryTheme, { bg: string; fg: string; accent: string }> = {
  sun: { bg: "#ffcf33", fg: "#17150f", accent: "#2438d6" },
  blue: { bg: "#2438d6", fg: "#f6f2e9", accent: "#ffcf33" },
  ink: { bg: "#17150f", fg: "#f6f2e9", accent: "#ffcf33" },
  paper: { bg: "#f6f2e9", fg: "#17150f", accent: "#2438d6" },
  solar: { bg: "#ff9d1c", fg: "#17150f", accent: "#f6f2e9" },
};

type Ctx = SKRSContext2D;
type Colors = (typeof THEMES)[StoryTheme];

export function registerStoryFonts(dir: string) {
  for (const file of readdirSync(dir)) {
    if (file.endsWith("-wght-normal.woff2")) GlobalFonts.registerFromPath(join(dir, file), FAMILY);
  }
}

function decode(base64: string | null | undefined): Image | null {
  if (!base64) return null;
  try {
    const image = new Image();
    image.src = Buffer.from(base64, "base64");
    return image.width && image.height ? image : null;
  } catch {
    return null;
  }
}

const font = (ctx: Ctx, size: number, weight = 700) => {
  ctx.font = `${weight} ${size}px "${FAMILY}", sans-serif`;
};

function wrap(ctx: Ctx, text: string, max: number): string[] {
  const lines: string[] = [];
  let line = "";
  for (const word of text.split(/\s+/).filter(Boolean)) {
    const next = line ? `${line} ${word}` : word;
    if (line && ctx.measureText(next).width > max) {
      lines.push(line);
      line = word;
    } else line = next;
  }
  if (line) lines.push(line);
  return lines;
}

function ellipsis(ctx: Ctx, text: string, max: number) {
  if (ctx.measureText(text).width <= max) return text;
  let cut = text;
  while (cut.length > 1 && ctx.measureText(`${cut}…`).width > max) cut = cut.slice(0, -1);
  return `${cut.trimEnd()}…`;
}

// the biggest size where the text fits in `lines` lines, then those lines drawn from y down
function headline(ctx: Ctx, text: string, y: number, opts: { max: number; min: number; lines: number; width: number }) {
  let size = opts.max;
  let lines: string[] = [];
  for (; size >= opts.min; size -= 6) {
    font(ctx, size);
    lines = wrap(ctx, text, opts.width);
    if (lines.length <= opts.lines && lines.every((l) => ctx.measureText(l).width <= opts.width)) break;
  }
  font(ctx, size);
  lines = wrap(ctx, text, opts.width).slice(0, opts.lines);
  const lead = size * 0.95;
  lines.forEach((l, i) => ctx.fillText(ellipsis(ctx, l, opts.width), PAD, y + size * 0.8 + i * lead));
  return y + size * 0.8 + (lines.length - 1) * lead + size * 0.3;
}

function picture(ctx: Ctx, image: Image | null, x: number, y: number, size: number, round: boolean, c: Colors) {
  ctx.save();
  ctx.beginPath();
  if (round) ctx.arc(x + size / 2, y + size / 2, size / 2, 0, Math.PI * 2);
  else ctx.rect(x, y, size, size);
  ctx.clip();
  ctx.fillStyle = c.accent;
  ctx.fillRect(x, y, size, size);
  if (image) {
    const side = Math.min(image.width, image.height);
    ctx.drawImage(image, (image.width - side) / 2, (image.height - side) / 2, side, side, x, y, size, size);
  }
  ctx.restore();
}

function orbits(ctx: Ctx, c: Colors, planet: boolean) {
  ctx.save();
  ctx.translate(STORY_WIDTH * 0.95, STORY_HEIGHT * 0.9);
  ctx.rotate(-0.35);
  ctx.strokeStyle = c.fg;
  ctx.globalAlpha = 0.14;
  ctx.lineWidth = 3;
  for (let i = 1; i <= 6; i++) {
    ctx.beginPath();
    ctx.ellipse(0, 0, 150 * i, 58 * i, 0, 0, Math.PI * 2);
    ctx.stroke();
  }
  ctx.globalAlpha = 1;
  if (planet) {
    ctx.fillStyle = c.accent;
    ctx.beginPath();
    ctx.arc(-300, -116, 34, 0, Math.PI * 2);
    ctx.fill();
  }
  ctx.restore();
}

function mark(ctx: Ctx, x: number, y: number, size: number, color: string) {
  const s = size / 40;
  ctx.save();
  ctx.translate(x, y);
  ctx.scale(s, s);
  ctx.fillStyle = color;
  ctx.strokeStyle = color;
  ctx.beginPath();
  ctx.arc(20, 20, 11, 0, Math.PI * 2);
  ctx.fill();
  ctx.lineWidth = 3;
  ctx.beginPath();
  ctx.ellipse(20, 20, 18.5, 7, -0.35, 0, Math.PI * 2);
  ctx.stroke();
  ctx.restore();
}

function chrome(ctx: Ctx, job: StoryJob, c: Colors) {
  ctx.fillStyle = c.bg;
  ctx.fillRect(0, 0, STORY_WIDTH, STORY_HEIGHT);
  orbits(ctx, c, !job.bars && !job.summary && !job.rows);
  mark(ctx, PAD, PAD - 6, 64, c.fg);
  ctx.fillStyle = c.fg;
  font(ctx, 40, 700);
  ctx.fillText("sonosphere", PAD + 80, PAD + 40);
  font(ctx, 30, 600);
  ctx.textAlign = "right";
  ctx.fillText(job.brand.toUpperCase(), STORY_WIDTH - PAD, PAD + 38);
  ctx.fillText(job.footer, STORY_WIDTH - PAD, STORY_HEIGHT - PAD);
  ctx.textAlign = "left";
}

function label(ctx: Ctx, text: string, y: number, c: Colors) {
  ctx.fillStyle = c.fg;
  font(ctx, 36, 700);
  ctx.globalAlpha = 0.75;
  ctx.fillText(text.toUpperCase(), PAD, y);
  ctx.globalAlpha = 1;
  return y + 30;
}

function sub(ctx: Ctx, text: string | undefined, y: number, c: Colors) {
  if (!text) return y;
  ctx.fillStyle = c.fg;
  font(ctx, 48, 500);
  const lines = wrap(ctx, text, STORY_WIDTH - PAD * 2).slice(0, 3);
  lines.forEach((l, i) => ctx.fillText(l, PAD, y + 56 + i * 64));
  return y + 56 + lines.length * 64;
}

function rows(ctx: Ctx, list: StoryRow[], y: number, c: Colors) {
  const size = 170;
  const gap = 46;
  list.slice(0, 5).forEach((row, i) => {
    const top = y + i * (size + gap);
    ctx.fillStyle = c.fg;
    font(ctx, 72, 700);
    ctx.fillText(String(i + 1), PAD, top + size / 2 + 26);
    picture(ctx, decode(row.image), PAD + 90, top, size, false, c);
    const x = PAD + 90 + size + 36;
    const max = STORY_WIDTH - PAD - x;
    font(ctx, 54, 700);
    ctx.fillText(ellipsis(ctx, row.title, max), x, top + 78);
    font(ctx, 38, 500);
    ctx.globalAlpha = 0.75;
    ctx.fillText(ellipsis(ctx, row.sub, max), x, top + 134);
    ctx.globalAlpha = 1;
  });
}

function bars(ctx: Ctx, data: NonNullable<StoryJob["bars"]>, c: Colors) {
  const bottom = STORY_HEIGHT - 260;
  const height = 520;
  const width = STORY_WIDTH - PAD * 2;
  const n = data.values.length;
  const max = Math.max(1, ...data.values);
  const slot = width / n;
  data.values.forEach((v, i) => {
    const h = Math.max(6, (v / max) * height);
    ctx.fillStyle = i === data.peak ? c.accent : c.fg;
    ctx.globalAlpha = i === data.peak ? 1 : 0.35;
    ctx.fillRect(PAD + i * slot + slot * 0.12, bottom - h, slot * 0.76, h);
  });
  ctx.globalAlpha = 0.75;
  ctx.fillStyle = c.fg;
  font(ctx, 30, 600);
  data.ticks.forEach((tick, i) => {
    ctx.textAlign = i === 0 ? "left" : i === data.ticks.length - 1 ? "right" : "center";
    ctx.fillText(tick, PAD + (width * i) / Math.max(1, data.ticks.length - 1), bottom + 56);
  });
  ctx.textAlign = "left";
  ctx.globalAlpha = 1;
}

function summary(ctx: Ctx, job: StoryJob, c: Colors) {
  const s = job.summary!;
  const size = 660;
  picture(ctx, decode(s.image), (STORY_WIDTH - size) / 2, 230, size, false, c);
  let y = 230 + size + 80;
  ctx.fillStyle = c.fg;
  y = headline(ctx, job.title, y, { max: 96, min: 60, lines: 1, width: STORY_WIDTH - PAD * 2 });
  const colWidth = (STORY_WIDTH - PAD * 2 - 40) / 2;
  s.columns.forEach((col, ci) => {
    const x = PAD + ci * (colWidth + 40);
    ctx.globalAlpha = 0.75;
    font(ctx, 32, 700);
    ctx.fillText(col.label.toUpperCase(), x, y + 50);
    ctx.globalAlpha = 1;
    col.items.slice(0, 5).forEach((item, i) => {
      font(ctx, 44, 700);
      const prefix = `${i + 1}  `;
      ctx.fillText(prefix, x, y + 120 + i * 62);
      const indent = ctx.measureText(prefix).width;
      font(ctx, 42, 600);
      ctx.fillText(ellipsis(ctx, item, colWidth - indent), x + indent, y + 120 + i * 62);
    });
  });
  y += 120 + 5 * 62 + 30;
  s.stats.forEach((stat, ci) => {
    const x = PAD + ci * (colWidth + 40);
    ctx.globalAlpha = 0.75;
    font(ctx, 32, 700);
    ctx.fillText(stat.label.toUpperCase(), x, y + 40);
    ctx.globalAlpha = 1;
    let size = 64;
    for (font(ctx, size); size > 36 && ctx.measureText(stat.value).width > colWidth; size -= 4) font(ctx, size - 4);
    ctx.fillText(ellipsis(ctx, stat.value, colWidth), x, y + 112);
  });
}

export async function storyCard(job: StoryJob): Promise<Buffer> {
  const canvas = createCanvas(STORY_WIDTH, STORY_HEIGHT);
  const ctx = canvas.getContext("2d");
  const c = THEMES[job.theme];
  chrome(ctx, job, c);
  const width = STORY_WIDTH - PAD * 2;
  if (job.summary) {
    summary(ctx, job, c);
  } else if (job.rows) {
    let y = label(ctx, job.label, 300, c);
    ctx.fillStyle = c.fg;
    y = headline(ctx, job.title, y + 10, { max: 120, min: 72, lines: 2, width });
    rows(ctx, job.rows, y + 60, c);
  } else if (job.image !== undefined) {
    const size = 760;
    picture(ctx, decode(job.image), (STORY_WIDTH - size) / 2, 260, size, !!job.round, c);
    let y = label(ctx, job.label, 260 + size + 110, c);
    ctx.fillStyle = c.fg;
    y = headline(ctx, job.title, y + 10, { max: 150, min: 72, lines: 2, width });
    sub(ctx, job.sub, y, c);
  } else {
    let y = label(ctx, job.label, job.bars ? 330 : 640, c);
    ctx.fillStyle = c.fg;
    y = headline(ctx, job.title, y + 10, { max: 260, min: 96, lines: job.bars ? 1 : 3, width });
    sub(ctx, job.sub, y, c);
    if (job.bars) bars(ctx, job.bars, c);
  }
  return canvas.encode("png");
}

if (import.meta.main) {
  registerStoryFonts(process.argv[2]!);
  const png = await storyCard(JSON.parse(await Bun.stdin.text()));
  process.stdout.write(JSON.stringify({ png: png.toString("base64") }));
}
