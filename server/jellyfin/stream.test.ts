import { afterEach, beforeEach, expect, test } from "bun:test";
import { fetchStream } from "./stream";

const stream = (url: string, range: string | null) =>
  fetchStream(url, range, (input, init) => globalThis.fetch(String(input), init));

type FakeTimer = {
  delay: number | undefined;
  cleared: boolean;
  run: () => void;
};

const originalFetch = globalThis.fetch;
const originalSetTimeout = globalThis.setTimeout;
const originalClearTimeout = globalThis.clearTimeout;
let timers: FakeTimer[];

beforeEach(() => {
  timers = [];
  globalThis.setTimeout = ((callback: () => void, delay?: number) => {
    const timer: FakeTimer = {
      delay,
      cleared: false,
      run: () => {
        if (!timer.cleared) callback();
      },
    };
    timers.push(timer);
    return timer;
  }) as unknown as typeof setTimeout;
  globalThis.clearTimeout = ((timer: FakeTimer) => {
    timer.cleared = true;
  }) as unknown as typeof clearTimeout;
});

afterEach(() => {
  globalThis.fetch = originalFetch;
  globalThis.setTimeout = originalSetTimeout;
  globalThis.clearTimeout = originalClearTimeout;
});

test("clears the connection timeout once streaming headers arrive", async () => {
  let resolveFetch!: (response: Response) => void;
  let signal: AbortSignal | undefined;
  globalThis.fetch = ((_input: string | URL | Request, init?: RequestInit) => {
    signal = init?.signal ?? undefined;
    return new Promise<Response>((resolve) => {
      resolveFetch = resolve;
    });
  }) as typeof fetch;

  const pending = stream("https://jellyfin.test/audio", "bytes=0-");
  expect(timers).toHaveLength(1);
  const [timer] = timers;
  expect(timer?.delay).toBe(15_000);
  expect(timer?.cleared).toBe(false);
  expect(signal?.aborted).toBe(false);

  let streamController!: ReadableStreamDefaultController<Uint8Array>;
  const body = new ReadableStream<Uint8Array>({
    start(controller) {
      streamController = controller;
      controller.enqueue(new TextEncoder().encode("audio"));
    },
  });
  signal?.addEventListener("abort", () => streamController.error(signal?.reason));
  resolveFetch(new Response(body, { status: 206 }));
  const response = await pending;

  expect(timer?.cleared).toBe(true);
  timer?.run();
  expect(signal?.aborted).toBe(false);
  const reader = response.body!.getReader();
  const chunk = await reader.read();
  expect(new TextDecoder().decode(chunk.value)).toBe("audio");
  await reader.cancel();
});

test("aborts a fetch that is still waiting for headers", async () => {
  let signal: AbortSignal | undefined;
  globalThis.fetch = ((_input: string | URL | Request, init?: RequestInit) => {
    signal = init?.signal ?? undefined;
    return new Promise<Response>((_resolve, reject) => {
      signal?.addEventListener("abort", () => reject(signal?.reason));
    });
  }) as typeof fetch;

  const pending = stream("https://jellyfin.test/audio", null);
  const [timer] = timers;
  expect(timer?.delay).toBe(15_000);
  timer?.run();

  await expect(pending).rejects.toThrow();
  expect(signal?.aborted).toBe(true);
  expect(timer?.cleared).toBe(true);
});

test("clears the connection timeout when fetch rejects", async () => {
  globalThis.fetch = (async () => {
    throw new Error("offline");
  }) as unknown as typeof fetch;

  await expect(stream("https://jellyfin.test/audio", null)).rejects.toThrow("offline");
  expect(timers).toHaveLength(1);
  expect(timers[0]?.cleared).toBe(true);
});

test("preserves Jellyfin partial audio and range metadata", async () => {
  const url = "https://jellyfin.test/Audio/item/stream";
  const response = await fetchStream(url, "bytes=4-7", async (input, init) => {
    expect(input).toBe(url);
    expect(new Headers(init?.headers).get("range")).toBe("bytes=4-7");
    expect(init?.redirect).toBe("error");
    return new Response("abcd", {
      status: 206,
      headers: { "Content-Type": "audio/flac", "Content-Range": "bytes 4-7/12" },
    });
  });
  expect(response.status).toBe(206);
  expect(response.headers.get("content-type")).toBe("audio/flac");
  expect(response.headers.get("content-range")).toBe("bytes 4-7/12");
  expect(await response.text()).toBe("abcd");
});
