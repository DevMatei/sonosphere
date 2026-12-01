import assert from "node:assert/strict";
import { mkdir } from "node:fs/promises";
import { join } from "node:path";
import { logger } from "../shared/log";

const log = logger("frontend-regressions");

const build = Bun.file("dist/index.html");
assert(await build.exists(), "Run bun run build before the frontend regressions");
const html = (await build.text())
  .replace(/<script[^>]*src="https:\/\/[^"]+"[^>]*><\/script>/g, "")
  .replace("</head>", "<script>window.__ME = {user: null};</script></head>");

const loginError = "Incorrect username or password";
const searchError = "Catalogue unavailable";
let loginRequests = 0;
let searchRequests = 0;
let signupRequests = 0;
const search = Promise.withResolvers<void>();
const login = Promise.withResolvers<void>();

const app = Bun.serve({
  hostname: "127.0.0.1",
  port: 0,
  async fetch(request) {
    const { pathname } = new URL(request.url);
    switch (pathname) {
      case "/api/site":
        return Response.json({ announcement: null });
      case "/api/auth/config":
        return Response.json({ turnstile: null, oauth: [] });
      case "/api/auth/signup":
        signupRequests++;
        return Response.json({ error: "Invalid signup reached the API" }, { status: 400 });
      case "/api/auth/login":
        loginRequests++;
        await login.promise;
        return Response.json({ error: loginError }, { status: 401 });
      case "/api/search":
        searchRequests++;
        await search.promise;
        return Response.json({ error: searchError }, { status: 503 });
    }
    const file = Bun.file(join("dist", pathname));
    if ((pathname.startsWith("/assets/") || pathname === "/sw.js") && (await file.exists())) return new Response(file);
    if (["/login", "/join", "/search"].includes(pathname)) {
      return new Response(html, { headers: { "Content-Type": "text/html; charset=utf-8" } });
    }
    return new Response(null, { status: 404 });
  },
});

const driverPath = process.env.CHROMEDRIVER ?? "chromedriver";
const driver = Bun.spawn([driverPath, "--port=0"], { stdout: "pipe", stderr: "inherit" });
let driverUrl = "";
let driverTail = "";
let session = "";
const artifacts = process.env.FRONTEND_REGRESSION_ARTIFACTS;

async function command<T>(path: string, body?: object, method = body ? "POST" : "GET", timeout = 25_000): Promise<T> {
  const response = await fetch(driverUrl + path, {
    method,
    headers: { "Content-Type": "application/json" },
    body: body && JSON.stringify(body),
    signal: AbortSignal.timeout(timeout),
  }).catch((cause) => {
    throw new Error(`${method} ${path} failed`, { cause });
  });
  const { value } = await response.json();
  assert(response.ok, `${path}: ${value?.message ?? response.status}`);
  return value;
}

async function captureFailure(directory: string) {
  await mkdir(directory, { recursive: true });
  const screenshot = await command<string>(`${session}/screenshot`, undefined, "GET", 5_000).catch((error) => {
    log.warn("could not capture frontend regression screenshot", { directory, error });
  });
  if (screenshot) await Bun.write(join(directory, "failure.png"), Buffer.from(screenshot, "base64"));

  const trace = await command<unknown[]>(`${session}/se/log`, { type: "performance" }, "POST", 5_000);
  await Bun.write(join(directory, "performance-log.json"), JSON.stringify(trace, null, 2));
}

function evaluate<T>(script: string, ...args: unknown[]) {
  return command<T>(`${session}/execute/sync`, { script, args });
}

async function waitFor(description: string, check: () => Promise<unknown>) {
  const deadline = Date.now() + 12000;
  while (Date.now() < deadline) {
    if (await check()) return;
    await Bun.sleep(40);
  }
  assert.fail(`Timed out waiting for ${description}`);
}

async function open(path: string) {
  await command(`${session}/url`, { url: new URL(path, app.url).href });
  await waitFor(`${path} page heading`, () => evaluate("return !!document.querySelector('main h1')"));
}

async function key(value: string) {
  await command(`${session}/actions`, {
    actions: [
      {
        type: "key",
        id: "keyboard",
        actions: [
          { type: "keyDown", value },
          { type: "keyUp", value },
        ],
      },
    ],
  });
}

async function type(text: string) {
  await command(`${await focusedElement()}/value`, { text });
}

async function focusedElement() {
  const element = await command<Record<string, string>>(`${session}/element/active`);
  const id = element["element-6066-11e4-a52e-4f735466cecf"];
  return `${session}/element/${id}`;
}

const enter = "\uE007";
const tab = "\uE004";

async function signupValidation() {
  await open("/join");
  assert.equal(await evaluate("return document.querySelector('main h1').textContent"), "Join Sonosphere");
  assert.equal(await evaluate("return document.activeElement.autocomplete"), "username");
  assert.equal(await command(`${await focusedElement()}/computedlabel`), "Username");
  await key(enter);
  assert.equal(await evaluate("return document.activeElement.validity.valueMissing"), true);

  await type("listener");
  await key(tab);
  assert.equal(await evaluate("return document.activeElement.type"), "email");
  assert.equal(await command(`${await focusedElement()}/computedlabel`), "Email");
  await type("invalid-email");
  await key(tab);
  assert.equal(await evaluate("return document.activeElement.type"), "password");
  assert.equal(await command(`${await focusedElement()}/computedlabel`), "Password");
  await type("short");
  assert.deepEqual(
    await evaluate(`return [...document.querySelectorAll('main form input')].map(input => [
      input.getAttribute('aria-label'), input.required, input.validity.typeMismatch, input.validity.tooShort
    ])`),
    [
      ["Username", true, false, false],
      ["Email", true, true, false],
      ["Password", true, false, true],
    ]
  );
  await key(enter);
  assert.equal(await evaluate("return document.activeElement.type"), "email");
  assert.equal(signupRequests, 0);
}

async function loginFeedback() {
  await open("/login");
  await type("listener");
  await key(tab);
  await type("a-wrong-password");
  await key(enter);
  await waitFor("login busy state", () =>
    evaluate(`
    const button = document.querySelector('main form button[type=submit]');
    return button.disabled || button.getAttribute('aria-disabled') === 'true';
  `)
  );
  await key(enter);
  login.resolve();
  await waitFor("login error alert", () =>
    evaluate("return document.querySelector('main [role=alert]')?.textContent === arguments[0]", loginError)
  );
  assert.equal(loginRequests, 1);
  assert.equal(await evaluate("return document.querySelector('main input[type=password]').value"), "a-wrong-password");
}

async function mobileSearch() {
  await command(`${session}/window/rect`, { width: 390, height: 800 });
  await open("/login");
  assert.equal(await evaluate("return document.querySelector('header nav').getAttribute('aria-label')"), "Main");
  await evaluate("document.querySelector('header .logo').focus()");
  await key(tab);
  assert.equal(await evaluate("return document.activeElement.getAttribute('aria-label')"), "Search");
  await key(enter);
  await waitFor("header search focus", () =>
    evaluate(`return document.activeElement.closest('header [role=search]') !== null`)
  );
  await key("\uE00C");
  await waitFor("search to close with Escape", () =>
    evaluate("return !document.querySelector('header [role=search]')")
  );

  await evaluate("document.querySelector('header button[aria-label=Search]').focus()");
  await key(enter);
  await waitFor("header search input", () =>
    evaluate("return !!document.activeElement.closest('header [role=search]')")
  );
  await type("  Portishead  ");
  await key(enter);
  await waitFor("search route", () => evaluate("return location.search === '?q=Portishead'"));
  await waitFor("search API request to be pending", () => searchRequests > 0);
  await waitFor("accessible search loading state", () =>
    evaluate(`return !!document.querySelector('main [role=status][aria-label=Loading]')`)
  );
  search.resolve();
  await waitFor("search error", () =>
    evaluate("return document.querySelector('main .state.error')?.textContent.includes(arguments[0])", searchError)
  );
  const widths = await evaluate<number[]>("return [innerWidth, document.documentElement.scrollWidth]");
  assert(widths[0] <= 400, `Expected a mobile viewport, got ${widths[0]}px`);
  assert(widths[1] <= widths[0], `Search overflows its ${widths[0]}px viewport (${widths[1]}px content)`);
  assert.equal(
    await evaluate(`
    const content = document.querySelector('.search-page .main').getBoundingClientRect();
    const sidebar = document.querySelector('.search-page aside').getBoundingClientRect();
    return sidebar.height > 0 && sidebar.top >= content.bottom;
  `),
    true,
    "The search sidebar stacks below the results on mobile"
  );
}

async function localeFallbacks() {
  await open("/login");
  await evaluate("localStorage.setItem('spin.locale', 'ar')");
  await open("/login");
  assert.deepEqual(
    await evaluate(`return [document.documentElement.lang, document.documentElement.dir,
    document.querySelector('main h1').textContent]`),
    ["ar", "rtl", "تسجيل الدخول"]
  );

  await evaluate("localStorage.setItem('spin.locale', 'unsupported')");
  await command(`${session}/goog/cdp/execute`, {
    cmd: "Page.addScriptToEvaluateOnNewDocument",
    params: { source: `Object.defineProperty(navigator, 'languages', { value: ['xx-YY'] });` },
  });
  await open("/login");
  assert.deepEqual(
    await evaluate(`return [document.documentElement.lang, document.documentElement.dir,
    document.querySelector('main h1').textContent]`),
    ["en", "ltr", "Log in"]
  );
}

async function waitForDriver() {
  const output = driver.stdout.getReader();
  const decoder = new TextDecoder();
  const ready = Promise.withResolvers<string>();
  const drain = async () => {
    while (true) {
      const { done, value } = await output.read();
      if (done) break;
      const next = driverTail + decoder.decode(value, { stream: true });
      driverTail = next.slice(-4096);
      if (!driverUrl) {
        const port = next.match(/started successfully on port (\d+)/i)?.[1];
        if (port) ready.resolve(`http://127.0.0.1:${port}`);
      }
    }
    ready.reject(new Error(`ChromeDriver exited at startup: ${driverTail}`));
  };
  void drain().catch(ready.reject);
  const timer = setTimeout(() => {
    ready.reject(new Error(`ChromeDriver did not start within 15 seconds: ${driverTail}`));
  }, 15_000);
  try {
    return await ready.promise;
  } finally {
    clearTimeout(timer);
  }
}

try {
  driverUrl = await waitForDriver();
  const args = [
    "--headless",
    "--disable-dev-shm-usage",
    "--lang=en-US",
    "--no-sandbox",
    "--disable-background-timer-throttling",
    "--disable-renderer-backgrounding",
  ];
  const binary = process.env.CHROME_BIN;
  const tracing = artifacts ? { "goog:loggingPrefs": { performance: "ALL" } } : {};
  const { sessionId } = await command<{ sessionId: string }>("/session", {
    capabilities: { alwaysMatch: { browserName: "chrome", "goog:chromeOptions": { args, binary }, ...tracing } },
  });
  session = `/session/${sessionId}`;

  for (const scenario of [signupValidation, loginFeedback, mobileSearch, localeFallbacks]) {
    const start = performance.now();
    try {
      await scenario();
    } catch (cause) {
      throw new Error(`FAIL ${scenario.name} (${Math.round(performance.now() - start)} ms)`, { cause });
    }
    log.info("scenario passed", { scenario: scenario.name, ms: Math.round(performance.now() - start) });
  }
} catch (error) {
  if (driverUrl && driverTail) log.warn("ChromeDriver stdout tail", { output: driverTail });
  if (artifacts && session) {
    await captureFailure(artifacts).catch((captureError) => {
      log.warn("could not save frontend regression diagnostics", { directory: artifacts, error: captureError });
    });
  }
  throw error;
} finally {
  try {
    if (session) {
      await command(session, undefined, "DELETE").catch((error) => log.warn("could not close Chrome", { error }));
    }
  } finally {
    driver.kill();
    app.stop(true);
  }
}
