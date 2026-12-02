import { ChevronIcon, RightIcon } from "../../icons";
import { Suspense, useEffect, useRef, useState, type CSSProperties, type ReactNode } from "react";
import { Link } from "react-router-dom";
import { t } from "../../i18n";
import { artistUrl, date, imageUrl, num, short, trackUrl, useApi, useAuth } from "../../lib";
import { Art, Avatar, Section } from "../../ui/base";
import { ImageWithFallback } from "../../ui/image";
import { BarChart, weekTrend } from "../../ui/charts";
import { UserList } from "../../ui/lists";
import { WikiSummary } from "../../ui/wiki";
import type { Listener, TrendPoint } from "../../../shared/catalog";
import type { Charts } from "../../../shared/home";
import type { WikiVersion } from "../../../shared/wiki";

type MusicHeroProps = {
  image?: string | null;
  cover?: boolean;
  imageHref?: string;
  imageCount?: number;
  over?: ReactNode;
  title: ReactNode;
  actions?: ReactNode;
  stats?: ReactNode;
  cards?: ReactNode;
  tabs?: ReactNode;
  children?: ReactNode;
};

const luminance = ([r, g, b]: [number, number, number]) => (0.2126 * r + 0.7152 * g + 0.0722 * b) / 255;

// One 8x8 downsample gives both the edge strip that the hero background continues and the whole-picture
// brightness that decides the veil, so the cover is rasterized once.
function tintAndShade(img: HTMLImageElement) {
  const canvas = document.createElement("canvas");
  canvas.width = canvas.height = 8;
  const ctx = canvas.getContext("2d", { willReadFrequently: true })!;
  ctx.drawImage(img, 0, 0, 8, 8);
  const px = ctx.getImageData(0, 0, 8, 8).data;
  const all = [0, 0, 0];
  const edge = [0, 0, 0];
  const edgeCols = document.dir === "rtl" ? [6, 7] : [0, 1];
  let edgeCount = 0;
  for (let y = 0; y < 8; y++) {
    for (let x = 0; x < 8; x++) {
      const i = (y * 8 + x) * 4;
      all[0] += px[i];
      all[1] += px[i + 1];
      all[2] += px[i + 2];
      if (edgeCols.includes(x)) {
        edge[0] += px[i];
        edge[1] += px[i + 1];
        edge[2] += px[i + 2];
        edgeCount++;
      }
    }
  }
  const whole = all.map((v) => Math.round(v / 64)) as [number, number, number];
  const strip = edge.map((v) => Math.round(v / edgeCount)) as [number, number, number];
  // Brighter edges get a weaker mix so white hero text keeps its contrast.
  const mix = Math.round(40 - 15 * luminance(strip));
  return {
    color: `color-mix(in oklab, rgb(${strip.join(" ")}) ${mix}%, var(--panel))`,
    shade: Math.max(0, luminance(whole) - 0.3),
  };
}

const MHERO =
  "hero bg-site-panel transition-[background-color] duration-500 p-0 min-h-[300px] flex flex-col max-[700px]:min-h-0";
const MHERO_INNER =
  "wrap flex-1 flex flex-col justify-end gap-3.5 pt-14 pb-[26px] *:max-w-[760px] max-[700px]:pt-7 max-[700px]:pb-[18px] max-[700px]:gap-3";
const MHERO_OVER = "text-[18px] font-semibold -mb-2 max-[700px]:text-[15px] max-[700px]:-mb-1.5 [&_a]:text-site-link";

export function MusicHero({
  image,
  cover,
  imageHref,
  imageCount,
  over,
  title,
  actions,
  stats,
  cards,
  tabs,
  children,
}: MusicHeroProps) {
  const [tint, setTint] = useState({ image: "", color: "", shade: 0 });
  const loadedImageHref = image && tint.image === image ? imageHref : undefined;
  const style =
    image && tint.image === image
      ? ({ backgroundColor: tint.color, "--mhero-shade": tint.shade.toFixed(2) } as CSSProperties)
      : undefined;
  return (
    <div className={MHERO} style={style}>
      {image ? (
        <ImageWithFallback
          className={cover ? "mhero-img cover" : "mhero-img"}
          src={imageUrl(image)}
          alt=""
          loading="eager"
          onLoad={(img) => setTint({ image, ...tintAndShade(img) })}
        />
      ) : null}
      {loadedImageHref ? (
        <Link
          className="mhero-open"
          to={loadedImageHref}
          aria-label={imageCount ? t("music.photoCount", { count: imageCount }) : t("music.viewImage")}
        >
          <span className="mhero-open-label">
            {imageCount ? t("music.photoCount", { count: imageCount }) : t("music.images")}
            <ChevronIcon />
          </span>
        </Link>
      ) : null}
      <div className={MHERO_INNER}>
        {over && <div className={MHERO_OVER}>{over}</div>}
        <h1 className="text-[54px] leading-[1.05]">{title}</h1>
        <div className="flex flex-wrap items-center gap-x-7 gap-y-3.5">
          <div className="row">{actions}</div>
          {loadedImageHref && <Link to={loadedImageHref}>{t("music.viewCurrentImage")}</Link>}
          {stats && <div className="flex gap-6">{stats}</div>}
        </div>
        {children}
        {cards && <div className="flex flex-wrap gap-3 mt-1.5">{cards}</div>}
      </div>
      {tabs && <div className="wrap hero-tabs mt-0">{tabs}</div>}
    </div>
  );
}

export function HeroStat({ label, value }: { label: string; value: number }) {
  return (
    <div className="flex flex-col leading-[1.15]">
      <span className="text-[13px] text-site-muted">{label}</span>
      <b className="text-[22px] font-site-display" title={num(value)}>
        {short(value)}
      </b>
    </div>
  );
}

type FeatureCardProps = { label: string; to: string; image?: string | null; title: string; sub?: ReactNode };

const MFEAT = [
  "group flex items-center gap-3 w-[300px] max-w-full p-2 bg-site-card border-none hover:no-underline hover:bg-(--fill-hover)",
  "*:flex *:flex-col *:min-w-0 *:leading-[1.3] [&>.art]:w-16 [&>.art]:flex-none",
  "max-[700px]:w-full max-[700px]:[&>.art]:w-[52px]",
].join(" ");

export function FeatureCard({ label, to, image, title, sub }: FeatureCardProps) {
  return (
    <Link className={MFEAT} to={to}>
      <Art image={image} />
      <span>
        <em className="not-italic text-[12px] text-site-muted">{label}</em>
        <strong className="truncate group-hover:underline">{title}</strong>
        {sub && <span className="truncate text-[13px] text-site-muted">{sub}</span>}
      </span>
    </Link>
  );
}

// Noon keeps a bare date from shifting a day in any timezone; year-only dates pass through.
export const releaseDate = (d: string) => (d.length > 4 ? date(Date.parse(d + "T12:00:00") / 1000) : d);

export const SIDE_LINKS =
  "flex gap-3.5 mt-3 mb-0 text-[14px] [&>a+a]:ps-3.5 [&>a+a]:border-s [&>a+a]:border-s-site-line";

const ABOUT = "section grid grid-cols-[minmax(0,1fr)_220px] gap-x-8 gap-y-4 max-[700px]:grid-cols-[minmax(0,1fr)]";

export function YourScrobbles({ count, to }: { count: number; to?: string }) {
  const { me } = useAuth();
  if (!me) return null;
  return (
    <div className="yours">
      <Avatar user={me} size={34} />
      <div>
        <span>{t("music.yourScrobbles")}</span>
        {count && to ? <Link to={to}>{num(count)}</Link> : <b>{num(count)}</b>}
      </div>
    </div>
  );
}

type AboutProps = { wiki: WikiVersion | null; to: string; facts: [string, ReactNode][]; children?: ReactNode };

export function About({ wiki, to, facts, children }: AboutProps) {
  return (
    <section className={ABOUT}>
      <div>
        <WikiSummary wiki={wiki} to={to} flush />
      </div>
      <dl className="m-0 text-[14px]">
        {facts.map(([k, v]) => (
          <div key={k} className="flex gap-3 py-1.5 first:pt-0 border-b border-b-site-line">
            <dt className="w-24 flex-none font-bold">{k}</dt>
            <dd className="m-0 text-site-ink-2">{v}</dd>
          </div>
        ))}
      </dl>
      {children}
    </section>
  );
}

const BY_ARTIST =
  "group flex items-center gap-3.5 text-site-ink *:flex *:flex-col *:min-w-0 [&>.art]:w-[84px] [&>.art]:flex-none";

export function ByArtist({ name, image }: { name: string; image?: string | null }) {
  return (
    <Section title={t("music.artist")}>
      <Link className={BY_ARTIST} to={artistUrl(name)}>
        <Art image={image} kind="artist" />
        <span>
          <strong className="text-[18px] group-hover:underline">{name}</strong>
          <span className="text-[14px] text-site-link">
            {t("music.viewArtist")} <RightIcon />
          </span>
        </span>
      </Link>
    </Section>
  );
}

export function Trend({ data }: { data: TrendPoint[] }) {
  const weeks = weekTrend(data);
  if (weeks.every((w) => !w.value)) return null;
  return (
    <Section title={t("music.scrobbleStats")}>
      <BarChart data={weeks} height={110} every={5} />
      <p className="muted small">{t("music.scrobblesPerWeek")}</p>
    </Section>
  );
}

export function Listeners({ items, more }: { items: Listener[]; more?: string }) {
  if (!items.length) return null;
  return (
    <Section title={t("music.listeners")} more={more} moreLabel={t("music.viewAllListeners")} foot>
      <div className="listeners2">
        <UserList items={items} avatar={44} />
      </div>
    </Section>
  );
}

const TRENDING_LIST =
  "list-none m-0 p-0 grid grid-cols-6 gap-4 max-[900px]:grid-cols-3 max-[900px]:gap-x-3.5 max-[900px]:gap-y-5 max-[700px]:grid-cols-2";
const TRENDING_ITEM =
  "grid grid-cols-[auto_minmax(0,1fr)] gap-x-2 items-baseline text-site-ink hover:text-site-link [&:hover>strong]:underline [&>.art]:col-span-full [&>.art]:mb-2";

export function TrendingBand() {
  const ref = useRef<HTMLDivElement>(null);
  // Without an observer (server render, older browser) the band is the only content, so show it at once.
  const [shown, setShown] = useState(() => typeof IntersectionObserver === "undefined");
  useEffect(() => {
    const el = ref.current;
    if (!el) {
      setShown(true);
      return;
    }
    const observer = new IntersectionObserver(
      ([entry]) => {
        if (!entry.isIntersecting) return;
        setShown(true);
        observer.disconnect();
      },
      { rootMargin: "400px" }
    );
    observer.observe(el);
    return () => observer.disconnect();
  }, []);
  return (
    <div ref={ref}>
      {shown && (
        <Suspense fallback={null}>
          <TrendingList />
        </Suspense>
      )}
    </div>
  );
}

function TrendingList() {
  const q = useApi<Charts>("/charts?kind=tracks&limit=6");
  // Every item is a track with kind=tracks; the filter narrows the type.
  const items = (q.data?.items ?? []).filter((item) => "duration" in item);
  if (!items.length) return null;
  return (
    <div className="trending bg-site-panel text-site-ink pt-[34px] pb-10 [border-block-style:none]">
      <div className="wrap">
        <header className="flex items-baseline gap-3 mb-[18px]">
          <h2 className="flex-1 text-[24px] text-site-ink">{t("music.trendingTracks")}</h2>
          <Link className="more text-site-link font-medium hover:underline" to="/charts?kind=tracks">
            {t("music.viewAllTrending")} <RightIcon />
          </Link>
        </header>
        <ol className={TRENDING_LIST}>
          {items.map((track, i) => (
            <li key={track.id} className="flex flex-col min-w-0">
              <Link className={TRENDING_ITEM} to={trackUrl(track.artist, track.title)}>
                <Art image={track.image} />
                <b className="text-[22px] text-site-link font-site-display">{i + 1}</b>
                <strong className="truncate">{track.title}</strong>
              </Link>
              <Link
                className="truncate text-[13px] text-site-muted hover:text-site-link hover:underline"
                to={artistUrl(track.artist)}
              >
                {track.artist}
              </Link>
            </li>
          ))}
        </ol>
      </div>
    </div>
  );
}
