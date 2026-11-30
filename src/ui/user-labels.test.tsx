import { expect, mock, test } from "bun:test";
import { load } from "cheerio";
import { renderToStaticMarkup } from "react-dom/server";
import type { LabelDirectory, UserLabel } from "../../shared/user-labels";

let directory: LabelDirectory | null = null;

mock.module("../lib", () => ({
  useApi: () => ({ data: directory, error: null, loading: false, reload: () => {}, setData: () => {} }),
}));

const { UserLabelBadge, UserLabels } = await import("./user-labels");

const labels: UserLabel[] = [
  { id: 1, text: "Founder", icon: "star", color: "#f2cd5c" },
  { id: 2, text: "DJ", icon: "music", color: "#8ed6eb" },
  { id: 3, text: "Local", icon: "globe", color: "#7fe0a0" },
];

function render(element: Parameters<typeof renderToStaticMarkup>[0]) {
  return load(renderToStaticMarkup(element));
}

test("a badge shows its icon, text and label color", () => {
  const $ = render(<UserLabelBadge label={labels[0]} />);
  expect($("span").first().text()).toBe("Founder");
  expect($("span").first().attr("style")).toContain("--label-color:#f2cd5c");
  expect($("svg").length).toBe(1);
  expect($("span").first().hasClass("text-[11px]")).toBe(true);
});

test("large badges use the larger size and unknown icons still render", () => {
  const $ = render(<UserLabelBadge label={{ ...labels[1], icon: "missing" as UserLabel["icon"] }} large />);
  expect($("span").first().hasClass("text-[13px]")).toBe(true);
  expect($("svg").length).toBe(1);
  expect($("span").first().text()).toBe("DJ");
});

test("shows the first label unless all are requested", () => {
  directory = { labels, users: { owner: [2, 1] } };
  expect(render(<UserLabels name="Owner" />).text()).toBe("DJ");
  expect(render(<UserLabels name="owner" all />).text()).toBe("DJFounder");
});

test("unknown names and unknown label ids render nothing", () => {
  directory = { labels, users: { owner: [1, 99] } };
  expect(render(<UserLabels name="nobody" />).text()).toBe("");
  expect(render(<UserLabels name="owner" all />).text()).toBe("Founder");
});

test("a missing directory renders nothing", () => {
  directory = null;
  expect(render(<UserLabels name="owner" />).text()).toBe("");
});
