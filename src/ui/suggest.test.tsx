import { afterEach, expect, mock, test } from "bun:test";
import { load } from "cheerio";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { renderToStaticMarkup } from "react-dom/server";
import { Suggest } from "./suggest";
import { setupDom, teardownDom } from "./test-dom";

let root: Root | undefined;

afterEach(async () => {
  await act(async () => root?.unmount());
  root = undefined;
  teardownDom();
});

test("exposes manual scrobble suggestions as an accessible combobox", () => {
  const $ = load(
    renderToStaticMarkup(
      <Suggest
        label="Track"
        value=""
        onChange={() => {}}
        onPick={() => {}}
        search={async () => []}
        text={(item: { title: string }) => item.title}
        row={(item: { title: string }) => item.title}
      />
    )
  );
  const input = $("input");
  expect(input.attr("role")).toBe("combobox");
  expect(input.attr("aria-expanded")).toBe("false");
  expect(input.attr("aria-controls")).toBeTruthy();
  expect(input.attr("aria-autocomplete")).toBe("list");
  expect(input.attr("aria-activedescendant")).toBeUndefined();
  expect($("[role=listbox]").length).toBe(0);
});

test("debounces only the open field and stops searching after keyboard selection", async () => {
  const { document } = setupDom();
  root = createRoot(document.getElementById("root")!);
  const tracks = mock(async () => ["Teardrop"]);
  const artists = mock(async () => ["Massive Attack"]);
  const pick = mock(() => {});
  const field = (label: string, value: string, search: (term: string, signal: AbortSignal) => Promise<string[]>) => (
    <Suggest label={label} value={value} onChange={() => {}} onPick={pick} search={search} text={String} row={String} />
  );
  await act(async () =>
    root!.render(
      <>
        {field("Track", "Teardrop", tracks)}
        {field("Artist", "Massive", artists)}
      </>
    )
  );
  const [track, artist] = document.querySelectorAll("input");
  await dispatch(track, "focusin");
  await dispatch(track, "focusout");
  await dispatch(artist, "focusin");
  await waitForSuggestions();
  expect(tracks).not.toHaveBeenCalled();
  expect(artists).toHaveBeenCalledTimes(1);
  expect(document.querySelector("[role=option]")?.textContent).toBe("Massive Attack");

  await dispatch(artist, "keydown", { key: "ArrowDown" });
  expect(artist.getAttribute("aria-activedescendant")).toBe(document.querySelector("[role=option]")?.id ?? null);
  await dispatch(artist, "keydown", { key: "Enter" });
  expect(pick).toHaveBeenCalledWith("Massive Attack");
  expect(document.querySelector("[role=listbox]")).toBeNull();
  await waitForSuggestions();
  expect(artists).toHaveBeenCalledTimes(1);
});

test("aborts pending lookups on blur and ranks completed matches with the latest context", async () => {
  const { document } = setupDom();
  root = createRoot(document.getElementById("root")!);
  const pending = Promise.withResolvers<string[]>();
  const search = mock((_term: string, _signal: AbortSignal) => pending.promise);
  const render = (preferred: string) =>
    act(async () =>
      root!.render(
        <Suggest
          label="Track"
          value="Love"
          onChange={() => {}}
          onPick={() => {}}
          search={search}
          rank={(items) => [...items].sort((a, b) => Number(b === preferred) - Number(a === preferred))}
          text={String}
          row={String}
        />
      )
    );
  await render("First");
  const input = document.querySelector("input")!;
  await dispatch(input, "focusin");
  await waitForSuggestions();
  const signal = search.mock.calls[0][1];
  expect(signal.aborted).toBe(false);
  await dispatch(input, "focusout");
  expect(signal.aborted).toBe(true);
  pending.resolve(["First", "Second"]);

  await render("Second");
  await dispatch(input, "focusin");
  expect(document.querySelector("[role=listbox]")).toBeNull();
  await waitForSuggestions();
  expect(search).toHaveBeenCalledTimes(2);
  expect(document.querySelector("[role=option]")?.textContent).toBe("Second");

  await dispatch(input, "focusout");
  await render("First");
  await dispatch(input, "focusin");
  await waitForSuggestions();
  expect(search).toHaveBeenCalledTimes(2);
  expect(document.querySelector("[role=option]")?.textContent).toBe("First");
});

function dispatch(input: HTMLInputElement, type: string, fields = {}) {
  return act(async () => input.dispatchEvent(Object.assign(new Event(type, { bubbles: true }), fields)));
}

function waitForSuggestions() {
  return act(async () => Bun.sleep(200));
}
