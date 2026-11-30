import { expect, test } from "bun:test";
import { moveCropDrag, type CropDrag } from "./crop-drag";

const drag = (overrides: Partial<CropDrag> = {}): CropDrag => ({
  id: 4,
  last: { x: 10, y: 10 },
  offset: { x: 0, y: 0 },
  frameWidth: 100,
  limit: { x: 0.5, y: 0.25 },
  ...overrides,
});

test("ignores movement from another pointer", () => {
  const state = drag();
  expect(moveCropDrag(state, 9, { x: 90, y: 90 })).toBeNull();
  expect(state.offset).toEqual({ x: 0, y: 0 });
  expect(state.last).toEqual({ x: 10, y: 10 });
});

test("moves by the pointer delta scaled to the frame width", () => {
  const state = drag();
  const offset = moveCropDrag(state, 4, { x: 30, y: 20 })!;
  expect(offset).toEqual({ x: 0.2, y: 0.1 });
  expect(state.offset).toEqual(offset);
  expect(state.last).toEqual({ x: 30, y: 20 });
});

test("clamps to the allowed offset and rebases so reversing is immediate", () => {
  const state = drag();
  expect(moveCropDrag(state, 4, { x: 200, y: 200 })).toEqual({ x: 0.5, y: 0.25 });
  expect(state.last).toEqual({ x: 200, y: 200 });
  expect(moveCropDrag(state, 4, { x: 190, y: 190 })).toEqual({ x: 0.4, y: 0.15 });
});

test("negative movement clamps at the opposite edge", () => {
  const state = drag();
  expect(moveCropDrag(state, 4, { x: -200, y: -200 })).toEqual({ x: -0.5, y: -0.25 });
});

test("a stationary pointer still advances the drag origin", () => {
  const state = drag();
  expect(moveCropDrag(state, 4, { x: 10, y: 10 })).toEqual({ x: 0, y: 0 });
  expect(moveCropDrag(state, 4, { x: 20, y: 10 })).toEqual({ x: 0.1, y: 0 });
});
