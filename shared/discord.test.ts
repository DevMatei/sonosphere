import { expect, test } from "bun:test";
import { DISCORD_INVITE, PRESENCE_DETAILS, PRESENCE_LAYOUTS } from "./discord";

test("points at the community server over https", () => {
  const url = new URL(DISCORD_INVITE);
  expect(url.protocol).toBe("https:");
  expect(url.hostname).toBe("discord.gg");
  expect(url.pathname).toBe("/sonosphere");
});

test("offers each presence detail once", () => {
  expect([...PRESENCE_DETAILS]).toEqual(["trackArtist", "track", "artist"]);
  expect(new Set(PRESENCE_DETAILS).size).toBe(PRESENCE_DETAILS.length);
});

test("offers both presence layouts once", () => {
  expect([...PRESENCE_LAYOUTS]).toEqual(["stacked", "inline"]);
  expect(new Set(PRESENCE_LAYOUTS).size).toBe(PRESENCE_LAYOUTS.length);
});
