import { expect, test } from "bun:test";
import { load } from "cheerio";
import { renderToStaticMarkup } from "react-dom/server";
import { ImageCropper } from "./image-cropper";

const file = (name: string, type: string) => new File(["image"], name, { type });

function render(kind: "avatar" | "banner", source = file("photo.png", "image/png")) {
  return load(
    renderToStaticMarkup(
      <ImageCropper maxMb={8} file={source} kind={kind} onClose={() => {}} onSave={async () => {}} />
    )
  );
}

test("the avatar cropper opens with a square frame and disabled save until decoded", () => {
  const $ = render("avatar");
  expect($("dialog").text()).toContain("Crop your picture");
  expect($(".crop-workspace").hasClass("is-avatar")).toBe(true);
  expect($(".crop-workspace").hasClass("is-banner")).toBe(false);
  expect($(".crop-circle").length).toBe(1);
  expect($(".crop-loading").text()).toBe("Opening your picture…");
  expect($(".crop-zoom output").text()).toBe("100%");
  expect($("dialog").text()).toContain("Save picture");
  expect(
    $("button")
      .filter((_, b) => $(b).text().includes("Save"))
      .attr("aria-disabled")
  ).toBe("true");
});

test("the banner cropper uses a wide frame without the avatar circle", () => {
  const $ = render("banner");
  expect($("dialog").text()).toContain("Crop your banner");
  expect($(".crop-workspace").hasClass("is-banner")).toBe(true);
  expect($(".crop-circle").length).toBe(0);
  expect($(".crop-frame").attr("style")).toContain("aspect-ratio:4");
  expect($("dialog").text()).toContain("Save banner");
});

test("GIFs skip cropping and explain that the animation is kept", () => {
  const $ = render("avatar", file("dance.gif", "image/gif"));
  expect($("dialog").text()).toContain("Upload your picture");
  expect($(".crop-frame").length).toBe(0);
  expect($(".crop-hint").text()).toContain("GIF animation is preserved");
  expect(
    $("button")
      .filter((_, b) => $(b).text().includes("Save"))
      .attr("aria-disabled")
  ).toBe("true");
});

test("the frame is keyboard reachable once a source exists and has a framing label", () => {
  const $ = render("avatar");
  expect($(".crop-frame").attr("role")).toBe("group");
  expect($(".crop-frame").attr("aria-label")).toContain("Drag to reposition");
  expect($(".crop-frame").attr("tabindex")).toBe("-1");
});
