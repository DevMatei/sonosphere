import { describe, expect, test } from "bun:test";
import { COSMETICS, COSMETIC_SLOTS } from "./cosmetics";

describe("COSMETIC_SLOTS", () => {
  test("lists the equippable slots", () => {
    expect(COSMETIC_SLOTS).toEqual(["accessory", "frame", "name_fx", "page_fx", "scrobble_fx"]);
  });
});

describe("COSMETICS", () => {
  test("has unique ids and non-empty names and descriptions", () => {
    const ids = COSMETICS.map((item) => item.id);
    expect(ids.length).toBeGreaterThan(0);
    expect(new Set(ids).size).toBe(ids.length);
    for (const item of COSMETICS) {
      expect(item.name.length).toBeGreaterThan(0);
      expect(item.description.length).toBeGreaterThan(0);
    }
  });

  test("uses known slots and covers every slot", () => {
    for (const item of COSMETICS) {
      expect(COSMETIC_SLOTS).toContain(item.slot);
    }
    for (const slot of COSMETIC_SLOTS) {
      expect(COSMETICS.some((item) => item.slot === slot)).toBe(true);
    }
  });

  test("splits color variants without empty entries", () => {
    const cat = COSMETICS.find((item) => item.id === "ears.cat");
    expect(cat).toEqual({
      id: "ears.cat",
      name: "Cat Ears",
      slot: "accessory",
      description: "Cat Ears",
      colors: ["orange", "black", "white", "grey", "calico", "pink"],
    });

    for (const item of COSMETICS) {
      expect(item.colors.every((color) => color.length > 0)).toBe(true);
    }
  });

  test("keeps custom descriptions and empty variant lists", () => {
    const beret = COSMETICS.find((item) => item.id === "acc.beret");
    expect(beret?.description).toBe("A soft beret tilted over one side.");
    expect(beret?.colors).toEqual(["red", "black", "cream", "cobalt", "mustard"]);

    expect(COSMETICS.find((item) => item.id === "frame.vinyl")?.colors).toEqual([]);
    expect(COSMETICS.find((item) => item.id === "name.rainbow")?.colors).toEqual(["non-pastel", "pastel"]);
  });
});
