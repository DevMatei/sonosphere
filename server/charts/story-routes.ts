import { join } from "node:path";
import { zoneFrom } from "../time";
import { bad, fail, ipOf, limit, Router } from "../http";
import { requestLocale } from "../i18n";
import { picture } from "../images/routes";
import type { Locale } from "../../shared/i18n/core";
import { orbitCard, orbitOf } from "../../shared/orbit";
import { report, stats } from "../listening/service";
import { orbitExtras } from "../listening/orbit";
import { canSee, canSeeCharts, requireVisibleUser } from "../users/service";
import { draw, slot, yearCard } from "./routes";
import { storyJob, type StoryWords } from "./story-job";

export const router = new Router();
const STORY_SCRIPT = join(import.meta.dir, "story-card.ts");
const STORY_FONTS = join(import.meta.dir, "../../node_modules/@fontsource-variable/radio-canada/files");

const storyCatalogs = new Map<Locale, Promise<StoryWords>>();
function storyWords(locale: Locale): Promise<StoryWords> {
  const hit =
    storyCatalogs.get(locale) ??
    Promise.all([
      import("../../shared/i18n/en/user.ts"),
      import(`../../shared/i18n/${locale}/user.ts`).catch(() => ({ default: {} })),
    ]).then(([en, local]) => ({ ...en.default, ...local.default }) as StoryWords);
  storyCatalogs.set(locale, hit);
  return hit;
}

router.get("/api/user/story-card", async (c) => {
  const u = await requireVisibleUser(c.q.get("name"), c.user);
  if (!canSee(u, c.user)) fail(403, "userKeepsTheirListeningPrivate");
  const card = orbitCard(c.q.get("card"));
  if (!card) return bad("invalidText");
  await limit(`storycard:${ipOf(c.req)}`, 60, 600, "goingABitFast");
  const year = Number(c.q.get("year"));
  const offset = new Date().getUTCFullYear() - year;
  if (!Number.isInteger(year) || offset < 0 || offset > 50) bad("invalidNumber");
  const z = zoneFrom(c.q);
  const locale = requestLocale(c.req);
  const key = `story-card:${u.id}:${u.username}:${year}:${card}:${locale}:${z.name ?? z.minutes}`;
  const png = await yearCard(key, () =>
    slot(async () => {
      const [r, s, words] = await Promise.all([
        report(u.id, "year", offset, z, c.user?.id),
        stats(u.id, offset, z, c.user?.id),
        storyWords(locale),
      ]);
      const extras = await orbitExtras(u.id, r.start, r.end, r.topArtists[0]?.id ?? null, canSeeCharts(u, c.user));
      const job = storyJob(card, orbitOf(r, s), extras, { locale, words, name: u.username, year });
      if (!job) return fail(404, "notFound");
      const bytes = async (id: string | null | undefined, small: boolean) => {
        if (!id) return null;
        const load = (size: boolean) => picture(id, size).catch(() => null);
        const pic = (await load(small)) ?? (small ? await load(false) : null);
        return pic ? Buffer.from(pic.data).toString("base64") : null;
      };
      if (job.image !== undefined) job.image = await bytes(job.image, false);
      if (job.rows)
        job.rows = await Promise.all(job.rows.map(async (row) => ({ ...row, image: await bytes(row.image, true) })));
      if (job.summary) job.summary.image = await bytes(job.summary.image, false);
      return (await draw<{ png: string }>(STORY_SCRIPT, job, STORY_FONTS)).png;
    })
  );
  return new Response(Buffer.from(png, "base64"), {
    headers: {
      "Content-Type": "image/png",
      "Content-Disposition": `inline; filename="${u.username}-${year}-${card}.png"`,
      "Cache-Control": "private, no-store",
    },
  });
});
