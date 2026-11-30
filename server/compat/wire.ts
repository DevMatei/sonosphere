import type { Params, Reply } from "./service";
import { logger } from "../../shared/log";

const log = logger("compat");

export function paramsOf(url: URL, body: string, type: string | null): Params {
  const p: Params = Object.fromEntries(url.searchParams);
  if (!body) return p;
  try {
    if (type?.includes("json")) Object.assign(p, JSON.parse(body));
    else for (const [k, v] of new URLSearchParams(body)) p[k] = v;
  } catch (e) {
    log.debug("could not parse compat request body", { type, error: e });
  }
  return p;
}

const esc = (s: unknown) =>
  String(s).replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");
const fields = (v: object): [string, unknown][] => Object.entries(v);

// Arrays repeat the element, "@attr" holds its attributes and "#text" its own text.
function toXml(name: string, v: unknown): string {
  if (Array.isArray(v)) return v.map((x) => toXml(name, x)).join("");
  if (v === null || typeof v !== "object") return `<${name}>${esc(v ?? "")}</${name}>`;
  let attrs = "";
  let inner = "";
  for (const [k, x] of fields(v)) {
    if (k === "@attr") {
      if (x && typeof x === "object") {
        for (const [ak, av] of fields(x)) attrs += ` ${ak}="${esc(av)}"`;
      }
    } else if (k === "#text") {
      inner += esc(x);
    } else {
      inner += toXml(k, x);
    }
  }
  return `<${name}${attrs}>${inner}</${name}>`;
}

const XML = `<?xml version="1.0" encoding="UTF-8"?>\n`;

const headers = (json: boolean) => ({
  "Content-Type": json ? "application/json; charset=utf-8" : "text/xml; charset=utf-8",
  "Access-Control-Allow-Origin": "*",
});

export function ok(json: boolean, body: Reply): Response {
  if (json) return new Response(JSON.stringify(body), { headers: headers(json) });
  const inner = fields(body)
    .map(([k, v]) => toXml(k, v))
    .join("");
  return new Response(`${XML}<lfm status="ok">${inner}</lfm>`, { headers: headers(json) });
}

export function failed(json: boolean, error: number, message: string, status: number): Response {
  const body = json
    ? JSON.stringify({ error, message })
    : `${XML}<lfm status="failed"><error code="${error}">${message.replace(/[<&]/g, "")}</error></lfm>`;
  return new Response(body, { status, headers: headers(json) });
}
