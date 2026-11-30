import { afterAll, expect, mock, test } from "bun:test";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { MoreMenu } from "./more-menu";
import { setupDom, teardownDom } from "./test-dom";

let root: Root | null = null;

async function mount(link = "https://example.com/share") {
  const { document } = setupDom();
  const writeText = mock(async () => {});
  Object.defineProperty(globalThis.navigator, "clipboard", {
    configurable: true,
    value: { writeText },
  });
  root = createRoot(document.getElementById("root")!);
  await act(async () => root!.render(<MoreMenu label="More actions" link={link} />));
  return { document, writeText };
}

async function open(document: Document) {
  const trigger = document.querySelector<HTMLButtonElement>('button[aria-label="More actions"]')!;
  await act(async () => trigger.dispatchEvent(new Event("click", { bubbles: true })));
  return trigger;
}

async function cleanup() {
  await act(async () => root?.unmount());
  root = null;
}

test("opens the copy action and copies the link", async () => {
  const { document, writeText } = await mount("https://example.com/x");
  await open(document);

  const item = [...document.querySelectorAll<HTMLElement>("[role=menuitem]")].find(
    (element) => element.textContent === "Copy link"
  )!;
  expect(item).toBeDefined();
  await act(async () => {
    item.dispatchEvent(new Event("click", { bubbles: true }));
    await Promise.resolve();
  });
  expect(writeText).toHaveBeenCalledWith("https://example.com/x");
  const copied = [...document.querySelectorAll<HTMLElement>("[role=menuitem]")].find(
    (element) => element.textContent === "Copied"
  );
  expect(copied).toBeDefined();
  await cleanup();
});

test("keeps the copy label when the clipboard fails", async () => {
  const { document } = await mount();
  const writeText = mock(async () => {
    throw new Error("denied");
  });
  Object.defineProperty(globalThis.navigator, "clipboard", {
    configurable: true,
    value: { writeText },
  });
  await open(document);
  const item = [...document.querySelectorAll<HTMLElement>("[role=menuitem]")].find(
    (element) => element.textContent === "Copy link"
  )!;
  await act(async () => {
    item.dispatchEvent(new Event("click", { bubbles: true }));
    await Promise.resolve();
  });
  expect(writeText).toHaveBeenCalledTimes(1);
  expect(item.textContent).toBe("Copy link");
  await cleanup();
});

test("renders extra menu entries after the copy action", async () => {
  const { document } = setupDom();
  root = createRoot(document.getElementById("root")!);
  await act(async () =>
    root!.render(
      <MoreMenu label="More actions" link="https://example.com">
        <span>Extra action</span>
      </MoreMenu>
    )
  );
  await open(document);
  expect(document.body.textContent).toContain("Copy link");
  expect(document.body.textContent).toContain("Extra action");
  await cleanup();
});

afterAll(teardownDom);
