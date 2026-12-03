import { expect, test } from "bun:test";
import { createCanvas } from "@napi-rs/canvas";
import { STORY_HEIGHT, STORY_WIDTH, storyCard, type StoryJob } from "./story-card";

const PNG = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
const base = { brand: "Full Orbit 2026", footer: "@ada · sonosphere.fm" };

async function artwork() {
  const canvas = createCanvas(20, 20);
  const ctx = canvas.getContext("2d");
  ctx.fillStyle = "#2438d6";
  ctx.fillRect(0, 0, 20, 20);
  return (await canvas.encode("png")).toString("base64");
}

async function size(job: StoryJob) {
  const png = await storyCard(job);
  expect(png.subarray(0, 8)).toEqual(PNG);
  return [png.readUInt32BE(16), png.readUInt32BE(20)];
}

test("every layout renders a story sized PNG", async () => {
  const image = await artwork();
  const jobs: StoryJob[] = [
    { ...base, theme: "blue", label: "Minutes listened", title: "52,381", sub: "That's 36 full days of music." },
    { ...base, theme: "ink", label: "Your top artist", title: "Radio Head", sub: "120 plays", image },
    { ...base, theme: "paper", label: "Your top artist", title: "No Picture", image: null, round: true },
    {
      ...base,
      theme: "sun",
      label: "Your top artists",
      title: "Radio Head",
      rows: [
        { title: "Radio Head", sub: "120 plays", image },
        { title: "Blur", sub: "80 plays", image: null },
      ],
    },
    {
      ...base,
      theme: "solar",
      label: "Peak hour",
      title: "7 PM",
      bars: { values: Array.from({ length: 24 }, (_, i) => i), peak: 23, ticks: ["12 AM", "11 PM"] },
    },
    {
      ...base,
      theme: "blue",
      label: "",
      title: "My 2026 in orbit",
      summary: {
        image,
        columns: [
          { label: "Top artists", items: ["Radio Head", "Blur"] },
          { label: "Top songs", items: ["Airbag"] },
        ],
        stats: [
          { label: "Minutes", value: "52,381" },
          { label: "Orbit type", value: "An Orbit Type Name Far Too Long To Fit In One Column" },
        ],
      },
    },
  ];
  for (const job of jobs) expect(await size(job)).toEqual([STORY_WIDTH, STORY_HEIGHT]);
});
