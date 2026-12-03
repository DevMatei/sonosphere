#!/usr/bin/env bun
import { readdirSync } from "node:fs";
import { resolve } from "node:path";
import { type Entry, LOCALES, type Locale, type Namespace } from "../shared/i18n/core";
import { logger } from "../shared/log";

const log = logger("translate");
const API = Bun.env.TRANSLATE_API ?? "https://translate-api.edideaur.workers.dev/hi/translate";
const TOKEN = Bun.env.TOKEN;
const preview = Bun.argv.includes("--preview-prune");
const pruneOnly = Bun.argv.includes("--prune-only");
if (!TOKEN && !preview && !pruneOnly) {
  log.error("TOKEN is required");
  process.exit(1);
}
const DIR = "shared/i18n";

const TARGET: Record<Exclude<Locale, "en">, string> = {
  es: "ES",
  de: "DE",
  ro: "RO",
  lv: "LV",
  fr: "FR",
  ja: "JA",
  ko: "KO",
  pt: "PT",
  pl: "PL",
  ru: "RU",
  it: "IT",
  id: "ID",
  tr: "TR",
  sv: "SV",
  uk: "UK",
  he: "HE",
  ar: "AR",
  "zh-Hans": "ZH",
};

const CONCURRENCY = 3;
const RETRIES = 3;
const ATTEMPT_TIMEOUT_MS = 20_000;
const RUN_TIMEOUT_MS = 60_000;
const MAX_UNAVAILABLE_STREAK = 3;
const unavailable = new AbortController();
let unavailableStreak = 0;

type Job = { locale: Exclude<Locale, "en">; ns: string; key: string; form?: string; text: string };

const load = async (path: string): Promise<Namespace> => (await import(resolve(path))).default;

const isFlat = (ns: Record<string, unknown>) =>
  Object.values(ns).every((v) => typeof v === "string" || (typeof v === "object" && v !== null && "other" in v));

const placeholders = (text: string) => (text.match(/\{[^}]+\}/g) ?? []).sort().join();

// Placeholders are swapped for tokens the translator leaves alone, then put back.
async function translate(text: string, target: string): Promise<string> {
  const tokens: string[] = [];
  const masked = text.replace(/\{[^}]+\}/g, (m) => `<x${tokens.push(m) - 1}>`);
  let lastError: unknown;
  for (let attempt = 0; attempt < RETRIES; attempt++) {
    unavailable.signal.throwIfAborted();
    try {
      const res = await fetch(API, {
        signal: AbortSignal.any([unavailable.signal, AbortSignal.timeout(ATTEMPT_TIMEOUT_MS)]),
        method: "POST",
        headers: { "Content-Type": "application/json", Authorization: `Bearer ${TOKEN}` },
        body: JSON.stringify({ sourceLang: "EN", targetLang: target, text: masked }),
      });
      // Long runs see the odd 503; only a streak of them means the service is down.
      if (res.status === 503) {
        if (++unavailableStreak >= MAX_UNAVAILABLE_STREAK) {
          unavailable.abort(
            new Error(`Translation service returned HTTP 503 ${MAX_UNAVAILABLE_STREAK} times in a row`)
          );
        }
        unavailable.signal.throwIfAborted();
        await Bun.sleep(2000 * (attempt + 1));
      }
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      unavailableStreak = 0;
      const json = await res.json();
      if (json.code !== 200 || typeof json.data !== "string") throw new Error(JSON.stringify(json));
      // The translator sometimes drops the brackets and returns a bare x0.
      const out = json.data.replace(
        /<x(\d+)>|\bx(\d+)\b/g,
        (match: string, a?: string, b?: string) => tokens[Number(a ?? b)] ?? match
      );
      if (placeholders(out) !== placeholders(text)) throw new Error(`placeholders lost: ${out}`);
      return out;
    } catch (err) {
      unavailable.signal.throwIfAborted();
      lastError = err;
      await Bun.sleep(500 * (attempt + 1));
    }
  }
  throw lastError;
}

const line = (key: string, value: Entry) => `  ${key}: ${JSON.stringify(value)},`;

async function referencedWords() {
  const files = Bun.spawnSync(["git", "ls-files", "-z"]);
  if (files.exitCode !== 0) throw new Error("Could not list files for translation pruning");
  const words = new Set<string>();
  const catalog = new RegExp(`^${DIR}/(?:${LOCALES.join("|")})/`);
  for (const path of files.stdout.toString().split("\0")) {
    if (!/\.(?:[cm]?[jt]sx?|html|mdx?|json|ya?ml)$/.test(path) || catalog.test(path)) continue;
    const file = Bun.file(path);
    if (!(await file.exists())) continue;
    for (const word of (await file.text()).matchAll(/[\w$]+/g)) words.add(word[0]);
  }
  return words;
}

async function prune(path: string, unused: Set<string>) {
  const original = await load(path);
  const removed = [...unused].filter((key) => Object.hasOwn(original, key));
  if (!removed.length) return;
  const file = Bun.file(path);
  const text = await file.text();
  let updated = text;
  for (const key of removed) {
    const escaped = key.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
    const entry = new RegExp(`^  ${escaped}:[^\\n]*(?:\\n(?: +[^\\n]*|))*?\\n(?=  (?:[\\w$]+:|//)|})`, "m");
    updated = updated.replace(entry, "");
  }
  const js = new Bun.Transpiler({ loader: "ts" }).transformSync(updated);
  const { default: actual } = await import(`data:text/javascript;base64,${Buffer.from(js).toString("base64")}`);
  const expected = Object.fromEntries(Object.entries(original).filter(([key]) => !unused.has(key)));
  if (JSON.stringify(actual) !== JSON.stringify(expected)) throw new Error(`Unexpected catalog changes: ${path}`);
  return updated;
}

const skeleton = (ns: string) => `import type en from "../en/${ns}";
import type { Translation } from "#locale-types";

export default {
} satisfies Translation<typeof en>;
`;

async function main() {
  const pruned = new Map<string, string>();
  const namespaces: [string, Namespace][] = [];
  const words = await referencedWords();
  for (const file of readdirSync(`${DIR}/en`)) {
    if (!file.endsWith(".ts") || file === "index.ts" || file === "shell.ts") continue;
    const ns = file.slice(0, -3);
    const source = await load(`${DIR}/en/${file}`);
    if (!isFlat(source)) continue;
    // Error keys can arrive from the server; playlist keys are built from template IDs.
    const unused = new Set(
      Object.keys(source).filter((key) => ns !== "errors" && ns !== "playlists" && !words.has(key))
    );
    if (unused.size) log.info("pruning unused keys", { namespace: ns, keys: [...unused] });
    if (unused.size) {
      for (const locale of LOCALES) {
        const path = `${DIR}/${locale}/${file}`;
        if (!(await Bun.file(path).exists())) continue;
        const updated = await prune(path, unused);
        if (updated !== undefined) pruned.set(path, updated);
      }
    }
    for (const key of unused) delete source[key];
    namespaces.push([ns, source]);
  }
  for (const locale of LOCALES) {
    if (locale === "en") continue;
    for (const [ns, source] of namespaces) {
      const path = `${DIR}/${locale}/${ns}.ts`;
      if (!(await Bun.file(path).exists())) continue;
      const have = await load(path);
      const extra = new Set(Object.keys(have).filter((key) => !(key in source)));
      if (!extra.size) continue;
      log.info("dropping stale keys", { locale, namespace: ns, keys: [...extra] });
      const updated = await prune(path, extra);
      if (updated !== undefined) pruned.set(path, updated);
    }
  }

  if (preview || pruneOnly) {
    if (pruneOnly) for (const [path, text] of pruned) await Bun.write(path, text);
    if (pruneOnly) await refreshShells();
    return;
  }

  for (const locale of LOCALES) {
    if (locale === "en") continue;
    for (const [ns] of namespaces) {
      const path = `${DIR}/${locale}/${ns}.ts`;
      if (!(await Bun.file(path).exists())) await Bun.write(path, skeleton(ns));
    }
  }

  const jobs: Job[] = [];
  for (const locale of LOCALES) {
    if (locale === "en") continue;
    for (const [ns, source] of namespaces) {
      const path = `${DIR}/${locale}/${ns}.ts`;
      if (!(await Bun.file(path).exists())) continue;
      const have = await load(path);
      for (const [key, entry] of Object.entries(source)) {
        if (key in have) continue;
        if (typeof entry === "string") jobs.push({ locale, ns, key, text: entry });
        else for (const [form, text] of Object.entries(entry)) jobs.push({ locale, ns, key, form, text: text! });
      }
    }
  }
  log.info("queued strings for translation", { count: jobs.length });

  const done = new Map<Job, string>();
  let next = 0;
  async function worker() {
    while (!unavailable.signal.aborted && next < jobs.length) {
      const job = jobs[next++];
      try {
        done.set(job, await translate(job.text, TARGET[job.locale]));
      } catch (err) {
        if (unavailable.signal.aborted) return;
        log.error("translation failed", {
          locale: job.locale,
          namespace: job.ns,
          key: job.key,
          form: job.form,
          error: err,
        });
      }
      await Bun.sleep(250);
    }
  }
  const deadline = setTimeout(
    () => unavailable.abort(new Error("Translation exceeded its one-minute budget")),
    RUN_TIMEOUT_MS
  );
  try {
    await Promise.all(Array.from({ length: CONCURRENCY }, worker));
  } finally {
    clearTimeout(deadline);
  }

  if (unavailable.signal.aborted) {
    log.error("Translation stopped; saving completed entries", { error: unavailable.signal.reason });
  }
  for (const [path, text] of pruned) await Bun.write(path, text);

  const byFile = new Map<string, Map<string, Entry>>();
  const incomplete = new Set<string>();
  for (const job of jobs) {
    const path = `${DIR}/${job.locale}/${job.ns}.ts`;
    const translated = done.get(job);
    if (translated === undefined) {
      incomplete.add(`${path}:${job.key}`);
      continue;
    }
    const entries = byFile.get(path) ?? new Map<string, Entry>();
    byFile.set(path, entries);
    if (!job.form) {
      entries.set(job.key, translated);
      continue;
    }
    const plural = (entries.get(job.key) ?? {}) as Record<string, string>;
    entries.set(job.key, plural);
    plural[job.form] = translated;
  }

  for (const [path, entries] of byFile) {
    const complete = [...entries].filter(([key]) => !incomplete.has(`${path}:${key}`));
    if (!complete.length) continue;
    const text = await Bun.file(path).text();
    const end = text.lastIndexOf("\n} satisfies");
    if (end === -1) {
      throw new Error(`Missing closing "} satisfies" line in ${path}`);
    }
    const added = complete.map(([k, v]) => line(k, v)).join("\n");
    const before = text.slice(0, end).trimEnd();
    const comma = before.endsWith(",") || before.endsWith("{") ? "" : ",";
    await Bun.write(path, `${before}${comma}\n${added}${text.slice(end)}`);
    log.info("added translations", { path, count: complete.length });
  }

  await refreshShells();
  const failed = jobs.length - done.size;
  log.info("translation finished", { translated: done.size, failed });
}

async function refreshShells() {
  const script = new URL("./i18n-shell.ts", import.meta.url).pathname;
  const result = Bun.spawn([process.execPath, "--no-env-file", script], { stdout: "inherit", stderr: "inherit" });
  if (await result.exited) throw new Error("Could not refresh i18n shells");
}

await main();
