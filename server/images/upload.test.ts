import { expect, test } from "bun:test";
import { uploadWithCleanup } from "./upload";

test("a failed partial upload removes the generated key", async () => {
  const removed: string[] = [];
  await expect(
    uploadWithCleanup(
      "img/partial",
      async () => {
        throw new Error("small variant failed");
      },
      async (key) => {
        removed.push(key);
      }
    )
  ).rejects.toThrow("small variant failed");
  expect(removed).toEqual(["img/partial"]);
});

test("cleanup failure does not hide the upload error", async () => {
  await expect(
    uploadWithCleanup(
      "img/partial",
      async () => {
        throw new Error("upload failed");
      },
      async () => {
        throw new Error("cleanup failed");
      }
    )
  ).rejects.toThrow("upload failed");
});

test("a successful upload is not cleaned up", async () => {
  const removed: string[] = [];
  expect(
    await uploadWithCleanup(
      "img/complete",
      async () => "image-id",
      async (key) => {
        removed.push(key);
      }
    )
  ).toBe("image-id");
  expect(removed).toEqual([]);
});
