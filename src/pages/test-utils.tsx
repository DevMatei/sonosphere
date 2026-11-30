import { mock } from "bun:test";
import { load } from "cheerio";
import type { ReactNode } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { MemoryRouter, Route, Routes } from "react-router-dom";
import * as realI18n from "../i18n";
import * as realLib from "../lib";

type ApiError = { status: number; message: string };

let apiRoute: (path: string) => unknown = () => null;
let apiError: ApiError | null = null;
let auth = { me: null as unknown, setMe: () => {}, refresh: () => {} };
export const titles: (string | null | undefined)[] = [];

mock.module("../lib", () => ({
  ...realLib,
  api: () => Promise.resolve({ ok: true }),
  copyText: () => Promise.resolve(true),
  prefetch: () => {},
  useApi: (path: string | null) => ({
    data: path && !apiError ? apiRoute(path) : null,
    error: path ? apiError : null,
    loading: false,
    reload: () => {},
    setData: () => {},
  }),
  useAuth: () => auth,
  useTitle: (title: string | null | undefined) => titles.push(title),
}));

mock.module("../i18n", () => ({
  ...realI18n,
  locale: () => "en",
  t: (key: string) => key,
  tx: (key: string, params: Record<string, ReactNode>) => (
    <span data-tx={key}>
      {key}
      {Object.entries(params).map(([name, value]) => (
        <span key={name} data-param={name}>
          {value}
        </span>
      ))}
    </span>
  ),
}));

const { PlayerProvider } = await import("../player");

export function setApi(route: (path: string) => unknown) {
  apiRoute = route;
  apiError = null;
}

export function setApiError(error: ApiError) {
  apiError = error;
}

export function setAuth(me: unknown) {
  auth = { me, setMe: () => {}, refresh: () => {} };
}

export function resetTitles() {
  titles.length = 0;
}

export function installBrowserStubs(origin = "https://sonosphere.test") {
  const globals = globalThis as Record<string, unknown>;
  if (!globals.window) {
    globals.window = {
      location: { origin, href: `${origin}/` },
      dispatchEvent: () => true,
      addEventListener: () => {},
      removeEventListener: () => {},
      scrollTo: () => {},
      setTimeout: () => 0,
      clearTimeout: () => {},
    };
  }
  if (!globals.localStorage) {
    globals.localStorage = {
      getItem: () => null,
      setItem: () => {},
      removeItem: () => {},
      clear: () => {},
    };
  }
  try {
    Object.defineProperty(navigator, "language", { value: "en-US", configurable: true });
  } catch {
    // Bun's navigator is fine without a language for these renders.
  }
}

export function renderPage(ui: ReactNode, options: { route?: string; path?: string; player?: boolean } = {}) {
  const page = (
    <MemoryRouter initialEntries={[options.route ?? "/"]}>
      <Routes>
        <Route path={options.path ?? "*"} element={ui} />
      </Routes>
    </MemoryRouter>
  );
  const tree = options.player === false ? page : <PlayerProvider>{page}</PlayerProvider>;
  return load(renderToStaticMarkup(tree));
}
