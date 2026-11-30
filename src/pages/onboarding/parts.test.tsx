import { expect, mock, test } from "bun:test";
import { load } from "cheerio";
import type { ReactNode } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { MemoryRouter } from "react-router-dom";
import { Card, Rise, Stage } from "./parts";

const wrapper = (node: ReactNode) => load(renderToStaticMarkup(<MemoryRouter>{node}</MemoryRouter>));

test("Stage marks the leaving animation state", () => {
  const still = wrapper(<Stage leaving={false}>content</Stage>);
  expect(still(".ob-stage").hasClass("leaving")).toBe(false);
  expect(still(".ob-content").text()).toBe("content");

  const leaving = wrapper(<Stage leaving>content</Stage>);
  expect(leaving(".ob-stage").hasClass("leaving")).toBe(true);
});

test("Rise exposes its animation order and extra class", () => {
  const $ = wrapper(
    <Rise i={2} className="ob-actions">
      child
    </Rise>
  );
  expect($(".ob-rise").attr("style")).toContain("--i:2");
  expect($(".ob-rise").hasClass("ob-actions")).toBe(true);
});

test("Card links to a destination without a trailing arrow", () => {
  const $ = wrapper(<Card icon={<i />} title="Spotify" sub="Connect it" to="/settings/applications" />);
  expect($("a.ob-card").attr("href")).toBe("/settings/applications");
  expect($("a.ob-card .ob-card-text b").text()).toBe("Spotify");
  expect($("a.ob-card .ob-card-sub").text()).toBe("Connect it");
  expect($("a.ob-card svg").length).toBe(0);
  expect($("button.ob-card").length).toBe(0);
});

test("Card buttons call their action and show the arrow", () => {
  const onClick = mock();
  const $ = wrapper(<Card icon={<i />} title="History" sub="Import it" onClick={onClick} />);
  expect($("button.ob-card").attr("type")).toBe("button");
  expect($("button.ob-card .ob-card-text b").text()).toBe("History");
  expect($("button.ob-card svg").length).toBe(1);
  expect(onClick).not.toHaveBeenCalled();
});
