const WRAPPED = "https://wrapped.devmatei.com";
const CACHE = "full-orbit-posters-v1";
const DAY = 24 * 3600 * 1000;
const SHOWN = 6;

export type Template = { slug: string; name: string; preview: string; version: string };

type ApiTemplate = {
  slug: string;
  name: string;
  origin: string;
  version?: string;
  links: { preview: string };
};

// Official templates only: our own first, then this year's, then the most used ones fill the row.
export async function listTemplates(year: number): Promise<Template[]> {
  const r = await fetch(`${WRAPPED}/api/v1/templates?limit=50&sort=popular`);
  if (!r.ok) throw new Error(`templates: HTTP ${r.status}`);
  const { templates } = (await r.json()) as { templates: ApiTemplate[] };
  const official = templates.filter((t) => t.origin === "official");
  const has = (t: ApiTemplate, word: string) => `${t.slug} ${t.name}`.toLowerCase().includes(word);
  const rank = (t: ApiTemplate) => (has(t, "sonosphere") ? 0 : has(t, String(year)) ? 1 : 2);
  const ordered = official.map((t, i) => ({ t, i })).sort((a, b) => rank(a.t) - rank(b.t) || a.i - b.i);
  return ordered.slice(0, SHOWN).map(({ t }) => ({
    slug: t.slug,
    name: t.name,
    preview: t.links.preview,
    version: t.version ?? "",
  }));
}

async function renderPoster(user: string, template: string) {
  const r = await fetch(`${WRAPPED}/api/v1/wrapped`, {
    method: "POST",
    headers: { "Content-Type": "application/json", "X-Wrapped-Client": "sonosphere" },
    body: JSON.stringify({
      template,
      source: { type: "provider", provider: "sonosphere", username: user, range: { preset: "this_year" }, limit: 5 },
      format: "png",
    }),
  });
  if (!r.ok) throw new Error(`poster: HTTP ${r.status}`);
  return r.blob();
}

const keyFor = (user: string, year: number, t: Template) =>
  `${location.origin}/__posters/${encodeURIComponent(user.toLowerCase())}/${year}/${encodeURIComponent(t.slug)}/${t.version}.png`;

// Cache storage keeps rendered posters, so a revisit shows them at once.
async function cached(key: string) {
  if (!("caches" in window)) return null;
  const hit = await caches
    .open(CACHE)
    .then((c) => c.match(key))
    .catch(() => undefined);
  if (!hit || Date.now() - Number(hit.headers.get("x-saved-at") || 0) > DAY) return null;
  return hit.blob();
}

function store(key: string, blob: Blob) {
  if (!("caches" in window)) return;
  const saved = new Response(blob, { headers: { "content-type": "image/png", "x-saved-at": String(Date.now()) } });
  void caches
    .open(CACHE)
    .then((c) => c.put(key, saved))
    .catch(() => {});
}

export function renderAll(opts: {
  user: string;
  year: number;
  templates: Template[];
  signal: AbortSignal;
  onDone: (t: Template, blob: Blob) => void;
  onFail: (t: Template) => void;
}) {
  const queue = [...opts.templates];
  const worker = async () => {
    for (let t = queue.shift(); t && !opts.signal.aborted; t = queue.shift()) {
      const key = keyFor(opts.user, opts.year, t);
      try {
        let blob = await cached(key);
        if (!blob) {
          blob = await renderPoster(opts.user, t.slug);
          store(key, blob);
        }
        if (!opts.signal.aborted) opts.onDone(t, blob);
      } catch {
        if (!opts.signal.aborted) opts.onFail(t);
      }
    }
  };
  return Promise.all([worker(), worker()]);
}

export const wrappedHome = (template: string) => `${WRAPPED}/?template=${encodeURIComponent(template)}`;
