import "../../test-i18n";
import { beforeEach, expect, mock, test } from "bun:test";
import { load } from "cheerio";
import type { Me } from "../../../shared/auth";
import type { GalleryList } from "../../../shared/images";

Object.defineProperty(globalThis, "document", {
  value: {
    body: {},
    hidden: false,
    dir: "ltr",
    documentElement: { toggleAttribute: () => {}, dataset: {} },
    addEventListener: () => {},
    removeEventListener: () => {},
  },
  configurable: true,
});

const reactDom = await import("react-dom");
mock.module("react-dom", () => ({ ...reactDom, createPortal: () => null }));

const { MemoryRouter, Route, Routes } = await import("react-router-dom");
const lib = await import("../../lib");

let gallery: GalleryList = { items: [], main: null };
let me: Me | null = null;

mock.module("../../lib", () => ({
  ...lib,
  useApi: (path: string | null) => ({
    data: path?.startsWith("/gallery?") ? gallery : null,
    error: null,
    loading: false,
    reload: () => {},
    setData: () => {},
  }),
  useAuth: () => ({ me, setMe: () => {}, refresh: () => {} }),
  useTitle: () => {},
}));

const { renderToStaticMarkup } = await import("react-dom/server");
const { ImageGallery } = await import("./gallery");

const first = "a".repeat(32);
const second = "b".repeat(32);

const data: GalleryList = {
  main: first,
  items: [
    {
      id: 1,
      image: first,
      width: 1600,
      height: 900,
      resized: true,
      score: 3,
      up: 4,
      down: 1,
      mine: 1,
      main: true,
      uploader: "edi",
      uploaderId: 7,
      createdAt: 1700000000,
    },
    {
      id: 2,
      image: second,
      width: 800,
      height: 800,
      resized: false,
      score: 0,
      up: 0,
      down: 0,
      mine: 0,
      main: false,
      uploader: null,
      uploaderId: null,
      createdAt: 1700000000,
    },
  ],
};

function render(url: string) {
  return load(
    renderToStaticMarkup(
      <MemoryRouter initialEntries={[url]}>
        <Routes>
          <Route
            path="/music/:artist/:album/+images"
            element={
              <ImageGallery type="album" id={3} name="Souvlaki" base="/music/Slowdive/Souvlaki" onChanged={() => {}} />
            }
          />
          <Route
            path="/music/:artist/:album/+images/:image"
            element={
              <ImageGallery type="album" id={3} name="Souvlaki" base="/music/Slowdive/Souvlaki" onChanged={() => {}} />
            }
          />
        </Routes>
      </MemoryRouter>
    )
  );
}

beforeEach(() => {
  gallery = data;
  me = null;
});

test("lists every image with a link to its photo view", () => {
  const $ = render("/music/Slowdive/Souvlaki/+images");
  expect($(".image-gallery .gallery-item").length).toBe(2);
  expect($("a.gallery-tile").first().attr("href")).toBe(`/music/Slowdive/Souvlaki/+images/${first}`);
  expect($(".gallery-main").text()).toBe("Current image");
  expect(
    $("a.gallery-tile")
      .map((_, a) => $(a).attr("aria-label"))
      .get()
  ).toEqual(["Image 1 of 2, current image", "Image 2 of 2"]);
  expect($(".gallery-item").first().text()).toContain("Uploaded by edi");
  expect($(".gallery-item").last().find("time").attr("datetime")).toBe("2023-11-14T22:13:20.000Z");
});

test("guests cannot upload, vote or remove images", () => {
  const $ = render("/music/Slowdive/Souvlaki/+images");
  expect($("input[type=file]").length).toBe(0);
  expect($(".gallery-remove").length).toBe(0);
  expect($(".gallery-vote").first().attr("disabled")).toBeDefined();
  expect($(".gallery-personal-vote").length).toBe(0);
  expect($(".gallery-score").first().text()).toBe("3");
});

test("the uploader can upload, vote and remove their image", () => {
  me = { id: 7, username: "edi", role: "user" } as Me;
  const $ = render("/music/Slowdive/Souvlaki/+images");
  expect($("input[type=file]").attr("accept")).toBe("image/png,image/jpeg,image/webp,image/gif");
  expect($(".gallery-head button").text()).toBe("Upload image");
  expect($(".gallery-remove").length).toBe(1);
  expect($(".gallery-vote").first().attr("disabled")).toBeUndefined();
  expect($(".gallery-vote").first().attr("aria-pressed")).toBe("true");
  expect($(".gallery-item").first().find(".gallery-personal-vote").text()).toBe("You voted up");
});

test("a personal vote does not mark a photo as current", () => {
  me = { id: 7, username: "edi", role: "user" } as Me;
  gallery = { ...data, items: data.items.map((item) => ({ ...item, mine: item.main ? 0 : -1 })) };
  const $ = render(`/music/Slowdive/Souvlaki/+images/${second}`);
  expect($(".gallery-main-open").length).toBe(0);
  expect($(".gallery-personal-vote").text()).toBe("You voted down");
  expect($(".gallery-vote[aria-pressed='true']").attr("aria-label")).toBe("Vote down");
});

test("an empty gallery invites the first upload", () => {
  gallery = { items: [], main: null };
  me = { id: 7, username: "edi", role: "user" } as Me;
  const $ = render("/music/Slowdive/Souvlaki/+images");
  expect($(".image-gallery").length).toBe(0);
  expect($(".state.empty").text()).toBe("Nothing here.");
  expect($(".gallery-head button").text()).toBe("Upload image");
});

test("the photo view numbers the image and links to its neighbours", () => {
  const $ = render(`/music/Slowdive/Souvlaki/+images/${second}`);
  expect($(".photo-count").text()).toBe("2 / 2");
  expect($(".photo-prev").attr("href")).toBe(`/music/Slowdive/Souvlaki/+images/${first}`);
  expect($(".photo-next").length).toBe(0);
  expect($(".photo-full").length).toBe(1);
  expect($(".photo-thumbs li").length).toBe(2);
  expect($(".photo-thumbs a[aria-current='page']").attr("href")).toBe(`/music/Slowdive/Souvlaki/+images/${second}`);
  expect($(".section h2").last().text()).toBe("Wall");
  expect($(".photo-votes .gallery-vote").length).toBe(2);
});

test("a photo that is no longer in the gallery falls back to the list", () => {
  const $ = render(`/music/Slowdive/Souvlaki/+images/${"c".repeat(32)}`);
  expect($(".photo-stage").length).toBe(0);
  expect($(".state.empty").text()).toBe("Nothing here.");
  expect($("a[href='/music/Slowdive/Souvlaki/+images']").length).toBeGreaterThan(0);
});
