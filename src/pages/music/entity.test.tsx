import "../../test-i18n";
import { beforeEach, expect, mock, test } from "bun:test";
import { load } from "cheerio";
import { renderToStaticMarkup } from "react-dom/server";
import { MemoryRouter } from "react-router-dom";
import type { Me } from "../../../shared/auth";
import type { Listener } from "../../../shared/catalog";
import type { TopTrack } from "../../../shared/listening";

const lib = await import("../../lib");

type Reply = { data?: unknown; error?: unknown };
let reply: (path: string | null) => Reply = () => ({});
let me: Me | null = null;

mock.module("../../lib", () => ({
  ...lib,
  useApi: (path: string | null) => {
    const r = reply(path);
    return { data: r.data ?? null, error: r.error ?? null, loading: false, reload: () => {}, setData: () => {} };
  },
  useAuth: () => ({ me, setMe: () => {}, refresh: () => {} }),
  useTitle: () => {},
}));

const { HeroStat, Listeners, MusicHero, releaseDate, TrendingBand, YourScrobbles } = await import("./entity");

function render(node: React.ReactNode) {
  return load(renderToStaticMarkup(<MemoryRouter>{node}</MemoryRouter>));
}

const track: TopTrack = {
  id: 5,
  title: "Alison",
  duration: 213,
  artist: "Slowdive",
  album: "Souvlaki",
  image: null,
  playcount: 99,
  listeners: 42,
  loved: 0,
};

const listener: Listener = {
  id: 1,
  username: "edi",
  realname: "Edi",
  country: "FR",
  image: null,
  playcount: 12,
};

beforeEach(() => {
  reply = () => ({});
  me = null;
});

test("MusicHero renders the cover link, title, facts, cards and tabs", () => {
  const $ = render(
    <MusicHero
      image={"b".repeat(32)}
      imageHref="/music/Slowdive/+images/bbb"
      imageCount={3}
      over={<a href="/music/Slowdive">Slowdive</a>}
      title="Souvlaki"
      actions={<button type="button">Play album</button>}
      stats={<HeroStat label="Listeners" value={1234} />}
      cards={<span className="card">Latest release</span>}
      tabs={<a href="/music/Slowdive/Souvlaki/+wiki">Wiki</a>}
    >
      <p className="note">About this album</p>
    </MusicHero>
  );
  expect($("h1").text()).toBe("Souvlaki");
  expect($(".mhero-open").attr("href")).toBe("/music/Slowdive/+images/bbb");
  expect($(".mhero-open").attr("aria-label")).toBe("3 photos");
  expect($(".mhero-open-label").text()).toContain("3 photos");
  expect($("a[href='/music/Slowdive/+images/bbb']").last().text()).toBe("View current image");
  expect($(".note").text()).toBe("About this album");
  expect($(".card").text()).toBe("Latest release");
  expect($("img[src='/api/image/bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb']").length).toBe(1);
  expect($("a[href='/music/Slowdive/Souvlaki/+wiki']").text()).toBe("Wiki");
});

test("HeroStat keeps the compact value and exposes the full number as a title", () => {
  const $ = render(<HeroStat label="Scrobbles" value={1234} />);
  expect($("span").text()).toBe("Scrobbles");
  expect($("b").attr("title")).toBe("1,234");
  expect($("b").text()).toBe("1.2K");
});

test("releaseDate keeps year-only dates and formats full dates", () => {
  expect(releaseDate("1993")).toBe("1993");
  expect(releaseDate("1993-06-17")).toBe("Jun 17, 1993");
});

test("YourScrobbles is only for signed-in listeners", () => {
  expect(render(<YourScrobbles count={7} />).text()).toBe("");
  me = { id: 1, username: "edi", role: "user" } as Me;
  const $ = render(<YourScrobbles count={7} to="/user/edi/library/music/Slowdive" />);
  expect($(".yours").text()).toContain("Your scrobbles");
  expect($(".yours a").last().text()).toBe("7");
  expect($(".yours a").last().attr("href")).toBe("/user/edi/library/music/Slowdive");
});

test("Listeners renders nothing without listeners and links the rest when present", () => {
  expect(render(<Listeners items={[]} />).text()).toBe("");
  const $ = render(<Listeners items={[listener]} more="/music/Slowdive/+listeners" />);
  expect($("a[href='/user/edi']").length).toBeGreaterThan(0);
  expect($("a[href='/music/Slowdive/+listeners']").text()).toContain("View all listeners");
});

test("TrendingBand asks for tracks and lists them with artist links", () => {
  reply = (path) => (path === "/charts?kind=tracks&limit=6" ? { data: { items: [track], total: 1 } } : {});
  const $ = render(<TrendingBand />);
  expect($("h2").text()).toBe("Trending tracks");
  expect($("a[href='/music/Slowdive/_/Alison']").text()).toContain("Alison");
  expect($("a[href='/music/Slowdive']").text()).toBe("Slowdive");
  expect($("a[href='/charts?kind=tracks']").text()).toContain("View all trending");
});

test("TrendingBand stays out of the page when the chart is empty", () => {
  reply = () => ({ data: { items: [], total: 0 } });
  expect(render(<TrendingBand />).text()).toBe("");
});
