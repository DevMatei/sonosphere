import { expect, mock, test } from "bun:test";
import { act } from "react";
import { createRoot } from "react-dom/client";
import { MemoryRouter } from "react-router-dom";
import * as md from "../../md";
import { setupDom, teardownDom } from "../../ui/test-dom";
import { installBrowserStubs, setApi } from "../test-utils";

mock.module("../../md", () => ({
  ...md,
  MdEditor: ({ value, onChange }: { value: string; onChange: (value: string) => void }) => (
    <button type="button" data-edit onClick={() => onChange(`${value}!`)}>
      Edit
    </button>
  ),
}));

installBrowserStubs();
const { JournalEditor } = await import("./journal");

test("draft save failures stay visible until storage recovers without losing writing", async () => {
  const { document } = setupDom();
  const root = createRoot(document.getElementById("root")!);
  const key = "spin.journal.draft:alice:new";
  const storage = new Map([[key, JSON.stringify({ title: "My draft", body: "Keep this" })]]);
  let fail = true;
  Object.defineProperty(globalThis, "localStorage", {
    configurable: true,
    value: {
      getItem: (key: string) => storage.get(key) ?? null,
      setItem: (key: string, value: string) => {
        if (fail) throw new Error("Quota exceeded");
        storage.set(key, value);
      },
      removeItem: (key: string) => storage.delete(key),
    },
  });
  setApi(() => null);

  try {
    await act(async () =>
      root.render(
        <MemoryRouter>
          <JournalEditor name="alice" />
        </MemoryRouter>
      )
    );
    await act(async () => {
      await Bun.sleep(550);
    });
    const warning = () => document.querySelector('[role="alert"]')?.textContent;
    expect(warning()).toBe("user.draftSaveFailed");
    expect(document.querySelector("input")?.value).toBe("My draft");
    expect(document.body.textContent).toContain("user.leaveWithoutDraft");
    expect(document.body.textContent).not.toContain("user.keepDraftAndLeave");

    const edit = async () => {
      await act(async () =>
        document.querySelector("[data-edit]")!.dispatchEvent(new Event("click", { bubbles: true }))
      );
      await act(async () => {
        await Bun.sleep(550);
      });
    };
    await edit();
    expect(warning()).toBe("user.draftSaveFailed");
    fail = false;
    await edit();
    expect(warning()).toBeUndefined();
    expect(JSON.parse(storage.get(key)!)).toEqual({ title: "My draft", body: "Keep this!!" });
    expect(document.body.textContent).toContain("user.keepDraftAndLeave");

    fail = true;
    await edit();
    expect(warning()).toBe("user.draftSaveFailed");
  } finally {
    await act(async () => root.unmount());
    teardownDom();
  }
});
