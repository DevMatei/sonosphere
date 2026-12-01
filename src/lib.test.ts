import { afterEach, beforeEach, expect, spyOn, test } from "bun:test";
import {
  ago,
  api,
  canPrefetch,
  clock,
  copyText,
  date,
  dateMonth,
  dateTime,
  dur,
  eventTime,
  imageUrl,
  invalidate,
  mergeProfile,
  mutate,
  num,
  periods,
  prefetch,
  qs,
  short,
} from "./lib";
import { t } from "./i18n";
import { makeMe } from "./pages/test-fixtures";

let fetchMock: ReturnType<typeof spyOn> | undefined;

function reply(body: BodyInit | null, init?: ResponseInit) {
  return new Response(body, init);
}

function json(value: unknown) {
  return () => Response.json(value);
}

beforeEach(() => {
  Object.defineProperty(globalThis, "location", {
    configurable: true,
    value: { origin: "https://sonosphere.fm", href: "https://sonosphere.fm/", host: "sonosphere.fm" },
  });
});

afterEach(() => {
  fetchMock?.mockRestore();
  fetchMock = undefined;
  Reflect.deleteProperty(navigator, "connection");
  Reflect.deleteProperty(navigator, "clipboard");
});

test("api sends same-origin GET requests with the current locale", async () => {
  fetchMock = spyOn(globalThis, "fetch").mockImplementation(json({ homepage: true }) as never);
  expect(await api<{ homepage: boolean }>("/home")).toEqual({ homepage: true });
  const [input, init] = fetchMock.mock.calls[0]!;
  expect(input).toBe("/api/home");
  expect(init?.method).toBe("GET");
  expect(init?.credentials).toBe("same-origin");
  expect((init?.headers as Record<string, string>)["X-Locale"]).toBe("en");
  expect(init?.body).toBeUndefined();
});

test("api JSON-encodes bodies and lets an explicit method win", async () => {
  fetchMock = spyOn(globalThis, "fetch").mockImplementation(json({ ok: true }) as never);
  await api("/me", { method: "PATCH", body: { name: "Listener" } });
  const [, init] = fetchMock.mock.calls[0]!;
  expect(init?.method).toBe("PATCH");
  expect((init?.headers as Record<string, string>)["Content-Type"]).toBe("application/json");
  expect(init?.body).toBe(JSON.stringify({ name: "Listener" }));
});

test("profile patches merge into the latest effective viewer and keep live state", () => {
  const viewer = makeMe({ impersonating: { by: "admin" } });
  const savedTheme = mergeProfile(viewer, { id: viewer.id, theme: "dark" });
  const savedProfile = mergeProfile(viewer, { id: viewer.id, about: "Updated" });
  const latest = {
    ...viewer,
    impersonating: { by: "admin" },
    unread: 4,
    dm: { unread: 3, requests: 1 },
    openReports: 5,
    pendingEmail: "next@example.test",
  };
  expect(savedTheme(savedProfile(latest))).toEqual({ ...latest, about: "Updated", theme: "dark" });

  const owner = makeMe({ id: viewer.id + 1 });
  const ownSession = { ...viewer, impersonating: null };
  expect(savedTheme(null)).toBeNull();
  expect(savedTheme(owner)).toBe(owner);
  expect(savedTheme(ownSession)).toBe(ownSession);
  expect(mergeProfile(viewer, { id: owner.id, theme: "dark" })(owner)).toBe(owner);
});

test("api sends raw bodies and custom headers without adding a JSON content type", async () => {
  fetchMock = spyOn(globalThis, "fetch").mockImplementation(json({}) as never);
  const raw = new Blob(["image"]);
  await api("/image", { raw, headers: { "Content-Type": "image/png" } });
  const [, init] = fetchMock.mock.calls[0]!;
  expect(init?.method).toBe("POST");
  expect(init?.body).toBe(raw);
  expect((init?.headers as Record<string, string>)["Content-Type"]).toBe("image/png");
});

test("api returns undefined for 204 and accepts vendor JSON", async () => {
  fetchMock = spyOn(globalThis, "fetch").mockImplementation((() => new Response(null, { status: 204 })) as never);
  expect(await api("/logout")).toBeUndefined();

  fetchMock.mockRestore();
  fetchMock = spyOn(globalThis, "fetch").mockImplementation(
    (() =>
      new Response('{"ok":true}', { headers: { "Content-Type": "application/problem+json; charset=utf-8" } })) as never
  );
  expect(await api("/thing")).toEqual({ ok: true });
});

test("api reports the server's error message with its status", async () => {
  fetchMock = spyOn(globalThis, "fetch").mockImplementation((() =>
    Response.json({ error: "Already scrobbled" }, { status: 409 })) as never);
  const error = (await api("/scrobble").catch((e) => e)) as Error & { status?: number };
  expect(error).toBeInstanceOf(Error);
  expect(error.message).toBe("Already scrobbled");
  expect(error.status).toBe(409);
});

test("api falls back to a generic message for errors without one", async () => {
  fetchMock = spyOn(globalThis, "fetch").mockImplementation((() =>
    Response.json({ error: 7 }, { status: 500 })) as never);
  const error = (await api("/thing").catch((e) => e)) as Error & { status?: number };
  expect(error.message).toBe(t("common.requestFailed"));
  expect(error.status).toBe(500);
});

test("api rejects non-JSON and malformed JSON replies with the HTTP status", async () => {
  fetchMock = spyOn(globalThis, "fetch").mockImplementation((() =>
    reply("plain text", { headers: { "Content-Type": "text/plain" } })) as never);
  const text = (await api("/thing").catch((e) => e)) as Error & { status?: number };
  expect(text.message).toBe(t("common.unexpectedResponse"));
  expect(text.status).toBe(200);

  fetchMock.mockRestore();
  fetchMock = spyOn(globalThis, "fetch").mockImplementation((() =>
    reply("{", { headers: { "Content-Type": "application/json" } })) as never);
  const broken = (await api("/thing").catch((e) => e)) as Error & { status?: number };
  expect(broken.message).toBe(t("common.unexpectedResponse"));
  expect(broken.status).toBe(200);
});

test("qs skips empty values and keeps false and zero", () => {
  expect(qs({})).toBe("");
  expect(qs({ a: undefined, b: null, c: "" })).toBe("");
  expect(qs({ a: "x y", b: 0, c: false })).toBe("?a=x+y&b=0&c=false");
});

test("clock reports the browser zone and current offset", () => {
  const c = clock();
  expect(typeof c.tz).toBe("number");
  expect(typeof c.zone).toBe("string");
  expect(c.tz).toBe(-new Date().getTimezoneOffset());
});

test("formats numbers, compact counts and durations", () => {
  expect(num(1234)).toBe("1,234");
  expect(num(null)).toBe("0");
  expect(short(1234)).toBe("1.2K");
  expect(short(undefined)).toBe("0");
  expect(dur(-1)).toBe("");
  expect(dur(0)).toBe("");
  expect(dur(59)).toBe("0:59");
  expect(dur(61)).toBe("1:01");
  expect(dur(3600)).toBe("60:00");
});

test("formats dates and relative times", () => {
  expect(date(1_700_000_000)).toContain("2023");
  expect(dateMonth(1_700_000_000)).toBe("Nov");
  expect(dateTime(1_700_000_000)).toContain("2023");
  expect(dateTime(Number.NaN)).toBeTruthy();
  expect(dateTime(Number.NaN)).toBe(dateTime(Number.NaN));

  const now = Math.floor(Date.now() / 1000);
  expect(ago(now)).toBe(t("common.justNow"));
  expect(ago(now - 120)).toContain("2");
  expect(eventTime({ startsAt: 0, timezone: "UTC", timeKnown: true })).toContain("UTC");
  expect(eventTime({ startsAt: 0, timezone: "UTC", timeKnown: true })).toContain("1970");
  expect(eventTime({ startsAt: 0, timezone: "UTC", timeKnown: false })).toContain("1970");
  expect(date(1_700_000_000, { timeZone: "UTC", year: "numeric" })).toContain("2023");
});

test("names periods in the current locale", () => {
  const list = periods();
  expect(list).toHaveLength(6);
  expect(list[0]).toEqual(["7day", "Last 7 days"]);
  expect(list[5]).toEqual(["overall", "All time"]);
});

test("builds image URLs at both sizes", () => {
  const id = "a".repeat(32);
  expect(imageUrl(id)).toBe(`/api/image/${id}`);
  expect(imageUrl(id, "small")).toBe(`/api/image/${id}?s=small`);
});

test("prefetch respects save-data and slow connections", async () => {
  Object.defineProperty(navigator, "connection", { configurable: true, value: { saveData: true } });
  fetchMock = spyOn(globalThis, "fetch").mockImplementation(json({}) as never);
  prefetch("/site");
  await Promise.resolve();
  expect(fetchMock).not.toHaveBeenCalled();
  expect(canPrefetch()).toBe(false);

  Object.defineProperty(navigator, "connection", { configurable: true, value: { effectiveType: "slow-2g" } });
  expect(canPrefetch()).toBe(false);
  Object.defineProperty(navigator, "connection", { configurable: true, value: { effectiveType: "2g" } });
  expect(canPrefetch()).toBe(false);
  Object.defineProperty(navigator, "connection", { configurable: true, value: { effectiveType: "3g" } });
  expect(canPrefetch()).toBe(true);
});

test("prefetch loads a path and invalidate can drop it", async () => {
  fetchMock = spyOn(globalThis, "fetch").mockImplementation(json({ site: true }) as never);
  prefetch("/prefetch-fixture");
  await Promise.resolve();
  await Promise.resolve();
  expect(fetchMock).toHaveBeenCalledTimes(1);
  expect(String(fetchMock.mock.calls[0]?.[0])).toBe("/api/prefetch-fixture");

  invalidate("/prefetch-fixture");
  invalidate("/not-cached");
  mutate("/not-cached", (value) => value);
});

test("copyText uses the clipboard and falls back to a selected textarea", async () => {
  const writeText = spyOn({ writeText: async () => {} }, "writeText");
  Object.defineProperty(navigator, "clipboard", { configurable: true, value: { writeText } });
  expect(await copyText("hello")).toBe(true);
  expect(writeText).toHaveBeenCalledWith("hello");
});

test("copyText falls back when the clipboard is missing or rejects", async () => {
  let selected = false;
  let removed = false;
  let appended = false;
  const textarea = {
    value: "",
    style: {} as CSSStyleDeclaration,
    setAttribute: () => {},
    select: () => {
      selected = true;
    },
    remove: () => {
      removed = true;
    },
  };
  const execCommand = spyOn({ execCommand: (_: string): boolean => true }, "execCommand");
  Object.defineProperty(globalThis, "document", {
    configurable: true,
    value: {
      createElement: () => textarea,
      body: { appendChild: () => (appended = true) },
      execCommand,
    },
  });

  Object.defineProperty(navigator, "clipboard", {
    configurable: true,
    value: {
      writeText: async () => {
        throw new Error("denied");
      },
    },
  });
  expect(await copyText("hello")).toBe(true);
  expect(appended).toBe(true);
  expect(selected).toBe(true);
  expect(removed).toBe(true);
  expect(textarea.value).toBe("hello");
  expect(execCommand).toHaveBeenCalledWith("copy");

  execCommand.mockImplementation(() => false);
  expect(await copyText("again")).toBe(false);

  execCommand.mockImplementation(() => {
    throw new Error("blocked");
  });
  expect(await copyText("third")).toBe(false);
});
