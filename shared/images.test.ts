import { expect, test } from "bun:test";
import { IMAGE_EDGES } from "./images";

test("image edges define a small variant below the large one", () => {
  expect(IMAGE_EDGES).toEqual({ small: 300, large: 1200 });
  expect(IMAGE_EDGES.small).toBeGreaterThan(0);
  expect(IMAGE_EDGES.large).toBeGreaterThan(IMAGE_EDGES.small);
});
