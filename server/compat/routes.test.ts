import { beforeEach, expect, mock, test } from "bun:test";

class ApiError extends Error {
  constructor(
    public code: number,
    message: string
  ) {
    super(message);
  }
}

class HttpError extends Error {
  constructor(
    public status: number,
    public key: string,
    public retryAfter = 0
  ) {
    super(key);
  }
}

const state = {
  reply: { ok: true } as Record<string, unknown>,
  error: null as unknown,
  calls: [] as { params: Record<string, unknown>; origin: string; ip: string }[],
  waits: [0, 0, 0],
  limited: false,
  hitCalls: [] as { key: string; max: number; seconds: number }[],
  captures: [] as unknown[],
  limitCalls: [] as string[],
};

mock.module("./service", () => ({
  ApiError,
  compatMethods: ["artist.getinfo", "auth.gettoken", "track.scrobble"],
  call: async (params: Record<string, unknown>, origin: string, ip: string) => {
    state.calls.push({ params, origin, ip });
    if (state.error) throw state.error;
    return state.reply;
  },
}));
mock.module("../http", () => ({
  HttpError,
  ipOf: (req: Request) => req.headers.get("x-forwarded-for")?.split(",")[0]?.trim() || "local",
  limit: async (key: string) => {
    state.limitCalls.push(key);
    if (state.limited) throw new HttpError(429, "tooManyAttempts");
  },
}));
mock.module("../kv", () => ({
  hits: async (key: string, max: number, seconds: number) => {
    state.hitCalls.push({ key, max, seconds });
    return state.waits[state.hitCalls.length - 1] ?? 0;
  },
}));
mock.module("@sentry/bun", () => ({
  captureException: (error: unknown) => state.captures.push(error),
}));

const { compatRoutes, throttled } = await import("./routes");

const handle = compatRoutes["/2.0/"]!;

function request(path: string, init?: RequestInit) {
  return handle(new Request(`https://sonosphere.test${path}`, init));
}

beforeEach(() => {
  state.reply = { ok: true };
  state.error = null;
  state.calls = [];
  state.waits = [0, 0, 0];
  state.limited = false;
  state.hitCalls = [];
  state.captures = [];
  state.limitCalls = [];
});

test("both Last.fm paths use the same handler", () => {
  expect(compatRoutes["/2.0"]).toBe(handle);
});

test("GET parameters are passed with the request origin and address", async () => {
  const response = await request("/2.0/?method=artist.getinfo&artist=Glass+Harbor&format=json", {
    headers: { "x-forwarded-for": "203.0.113.9, 10.0.0.1" },
  });

  expect(response.status).toBe(200);
  expect(response.headers.get("Access-Control-Allow-Origin")).toBe("*");
  expect(await response.json()).toEqual({ ok: true });
  expect(state.calls).toEqual([
    {
      params: { method: "artist.getinfo", artist: "Glass Harbor", format: "json" },
      origin: "https://sonosphere.test",
      ip: "203.0.113.9",
    },
  ]);
});

test("POST form bodies are merged into the parameters", async () => {
  const response = await request("/2.0/", {
    method: "POST",
    headers: { "content-type": "application/x-www-form-urlencoded" },
    body: "method=track.scrobble&artist=Glass+Harbor&track=Echoes&format=json",
  });

  expect(response.status).toBe(200);
  expect(state.calls[0]!.params).toEqual({
    method: "track.scrobble",
    artist: "Glass Harbor",
    track: "Echoes",
    format: "json",
  });
});

test("POST JSON bodies are accepted", async () => {
  const response = await request("/2.0/", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ method: "auth.gettoken", format: "json" }),
  });

  expect(response.status).toBe(200);
  expect(state.calls[0]!.params).toEqual({ method: "auth.gettoken", format: "json" });
});

test("a malformed body is ignored rather than failing the request", async () => {
  const response = await request("/2.0/?method=artist.getinfo", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: "{not json",
  });

  expect(response.status).toBe(200);
  expect(state.calls[0]!.params).toEqual({ method: "artist.getinfo" });
});

test("XML is the default reply format", async () => {
  state.reply = { token: "abc" };
  const response = await request("/2.0/?method=auth.gettoken");

  expect(response.headers.get("Content-Type")).toStartWith("text/xml");
  expect(await response.text()).toBe(
    '<?xml version="1.0" encoding="UTF-8"?>\n<lfm status="ok"><token>abc</token></lfm>'
  );
});

test("API errors become Last.fm failure responses", async () => {
  for (const [code, status] of [
    [10, 403],
    [9, 403],
    [4, 403],
    [13, 403],
    [6, 400],
    [29, 400],
  ] as const) {
    state.error = new ApiError(code, `failure ${code}`);
    const response = await request("/2.0/?method=auth.gettoken&format=json");
    expect(response.status).toBe(status);
    expect(await response.json()).toEqual({ error: code, message: `failure ${code}` });
  }
});

test("shared HTTP errors become Last.fm error 29 or 6", async () => {
  state.error = new HttpError(429, "goingABitFast", 12);
  const throttledResponse = await request("/2.0/?method=artist.getinfo&format=json");
  expect(throttledResponse.status).toBe(429);
  expect(throttledResponse.headers.get("Retry-After")).toBe("12");
  expect(await throttledResponse.json()).toEqual({ error: 29, message: "goingABitFast" });

  state.error = new HttpError(403, "confirmEmailFirst");
  const refused = await request("/2.0/?method=artist.addtags&format=json");
  expect(refused.status).toBe(403);
  expect(await refused.json()).toEqual({ error: 6, message: "confirmEmailFirst" });
});

test("an unexpected failure is logged, captured and hidden", async () => {
  state.error = new Error("database on fire");
  const response = await request("/2.0/?method=artist.getinfo&format=json");

  expect(response.status).toBe(500);
  expect(await response.json()).toEqual({
    error: 16,
    message: "There was a temporary error processing your request. Please try again",
  });
  expect(state.captures).toHaveLength(1);
});

test("a throttled address is refused before the method runs", async () => {
  state.waits = [0, 15, 0];

  const response = await request("/2.0/?method=artist.getinfo&format=json", {
    headers: { "x-forwarded-for": "203.0.113.9" },
  });

  expect(response.status).toBe(429);
  expect(response.headers.get("Retry-After")).toBe("15");
  expect(await response.json()).toEqual({ error: 29, message: "Rate limit exceeded" });
  expect(state.calls).toEqual([]);
  expect(state.hitCalls.map((hit) => [hit.key, hit.max, hit.seconds])).toEqual([
    ["compat:203.0.113.9", 300, 60],
    ["compat:203.0.113.9", 6000, 3600],
    ["compat:203.0.113.9", 50_000, 86_400],
  ]);
});

test("the throttle helper reports the longest wait", async () => {
  state.waits = [2, 9, 4];
  const response = await throttled("compat:1.2.3.4", false);

  expect(response!.status).toBe(429);
  expect(response!.headers.get("Retry-After")).toBe("9");
  expect(await response!.text()).toContain('<error code="29">Rate limit exceeded</error>');

  state.waits = [0, 0, 0];
  expect(await throttled("compat:1.2.3.4", false)).toBeNull();
});

test("password sign-ins also use the site log-in limit", async () => {
  await request("/2.0/?method=auth.getmobilesession&username=alice");
  expect(state.limitCalls).toEqual(["login:local"]);

  state.limited = true;
  const response = await request("/2.0/?method=auth.getmobilesession&username=alice&format=json");
  expect(response.status).toBe(429);
  expect(await response.json()).toEqual({ error: 29, message: "Rate limit exceeded" });
  expect(state.calls).toHaveLength(1);
});

test("XML error messages drop angle brackets and ampersands", async () => {
  state.error = new ApiError(6, "bad <artist> & track");
  const response = await request("/2.0/?method=artist.getinfo");

  expect(await response.text()).toContain('<error code="6">bad artist>  track</error>');
});
