import { expect, test } from "bun:test";
import { load } from "cheerio";
import { renderToStaticMarkup } from "react-dom/server";
import { ImageWithFallback } from "./image";

test("starts in the loading state with the fallback behind the image", () => {
  const $ = load(
    renderToStaticMarkup(
      <ImageWithFallback
        src="/api/image/cover"
        alt="Cover"
        width={300}
        height={300}
        srcSet="/api/image/cover?2x 2x"
        sizes="25vw"
        loading="eager"
        fallback={<span className="placeholder">No cover</span>}
      />
    )
  );
  const frame = $(".image-frame");
  expect(frame.attr("data-state")).toBe("loading");
  expect(frame.find(".placeholder").text()).toBe("No cover");
  const img = frame.find("img");
  expect(img.attr("src")).toBe("/api/image/cover");
  expect(img.attr("alt")).toBe("Cover");
  expect(img.attr("width")).toBe("300");
  expect(img.attr("height")).toBe("300");
  expect(img.attr("srcset")).toBe("/api/image/cover?2x 2x");
  expect(img.attr("sizes")).toBe("25vw");
  expect(img.attr("loading")).toBe("eager");
  expect(img.attr("decoding")).toBe("async");
  expect(img.attr("aria-hidden")).toBe("true");
});

test("a missing source renders the error fallback without an img", () => {
  const $ = load(
    renderToStaticMarkup(
      <ImageWithFallback
        src={null}
        alt=""
        fallback={<span className="placeholder">Fallback</span>}
        errorFallback={<span className="broken">Unavailable</span>}
      />
    )
  );
  const frame = $(".image-frame");
  expect(frame.attr("data-state")).toBe("error");
  expect(frame.find("img").length).toBe(0);
  expect(frame.find(".broken").text()).toBe("Unavailable");
  expect(frame.find(".placeholder").length).toBe(0);
});

test("falls back to the normal placeholder when no error fallback is given", () => {
  const $ = load(
    renderToStaticMarkup(<ImageWithFallback src={null} alt="" fallback={<span className="placeholder">Empty</span>} />)
  );
  expect($(".image-frame").attr("data-state")).toBe("error");
  expect($(".image-frame").text()).toBe("Empty");
});

test("lazy loading and extra classes are the defaults", () => {
  const $ = load(renderToStaticMarkup(<ImageWithFallback src="/cover" alt="" className="art" />));
  expect($(".image-frame").attr("class")).toBe("image-frame art");
  expect($("img").attr("loading")).toBe("lazy");
});
