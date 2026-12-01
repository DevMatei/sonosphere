import { expect, mock, test } from "bun:test";
import { load } from "cheerio";
import type { ReactNode } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { MemoryRouter } from "react-router-dom";
import { t } from "../../i18n";
import { date } from "../../lib";
import type { Msg } from "../../dm";
import { Blocked, Bubble, Composer, DayDivider, Head, Older } from "./shared";

const now = Math.floor(Date.now() / 1000);
const user = { id: 2, username: "bob", realname: "Bob", image: null };

const message: Msg = {
  id: 9,
  from: 2,
  body: "hello there",
  at: now,
  deleted: false,
  reactions: [],
};

function render(children: ReactNode): ReturnType<typeof load> {
  return load(renderToStaticMarkup(<MemoryRouter>{children}</MemoryRouter>));
}

const bubble = (m: Msg, overrides: Partial<Parameters<typeof Bubble>[0]> = {}) => (
  <Bubble
    m={m}
    mine={false}
    myId={1}
    who={(id) => (id === 1 ? t("messages.you") : "bob")}
    links={null}
    open={false}
    onToggle={() => {}}
    unsendable={false}
    onUnsend={() => {}}
    onReport={() => {}}
    canReact={false}
    onReact={() => {}}
    {...overrides}
  />
);

test("composer exposes an accessible empty message box", () => {
  const $ = render(<Composer onSend={mock(async () => {})} max={2000} placeholder="Message bob" />);
  expect($("textarea").attr("aria-label")).toBe(t("messages.message"));
  expect($("textarea").attr("placeholder")).toBe("Message bob");
  expect($("textarea").attr("maxlength")).toBe("2000");
  expect($("form.dm-composer button").attr("aria-disabled")).toBe("true");
});

test("deleted messages render as a tombstone without actions", () => {
  const $ = render(bubble({ ...message, deleted: true }, { open: true }));
  expect($(".dm-bubble.gone").text()).toBe(t("messages.messageDeleted"));
  expect($("[role=button]").length).toBe(0);
  expect($(".dm-picker").length).toBe(0);
});

test("messages link bare URLs safely and mark the sender's action", () => {
  const $ = render(bubble({ ...message, body: "see https://example.com/gig" }, { links: "thread=1", open: true }));
  const link = $("a[href='https://example.com/gig']");
  expect(link.length).toBe(1);
  expect(link.attr("target")).toBe("_blank");
  expect(link.attr("rel")).toBe("noopener noreferrer nofollow ugc");
  expect($(".dm-meta").text()).toContain(t("messages.report"));

  const mine = render(bubble({ ...message, from: 1 }, { mine: true, unsendable: true, open: true }));
  expect(mine(".dm-meta").text()).toContain(t("messages.unsend"));
});

test("reactions show who reacted and can be toggled by participants", () => {
  const reacted = { ...message, reactions: [{ emoji: "❤️", users: [1, 2] }] };
  const $ = render(bubble(reacted, { canReact: true, open: true }));
  const button = $(".dm-reaction");
  expect(button.attr("aria-label")).toBe(`❤️ ${t("messages.you")}, bob`);
  expect(button.attr("aria-pressed")).toBe("true");
  expect(button.text()).toContain("2");
  expect($(".dm-picker button").length).toBe(6);
  expect($(".dm-picker").attr("aria-label")).toBe(t("messages.react"));
});

test("day dividers appear only when the day changes", () => {
  expect(render(<DayDivider prev={undefined} at={now} />)(".dm-day").text()).toBe(t("messages.today"));
  expect(render(<DayDivider prev={{ ...message, at: now - 60 }} at={now} />)(".dm-day").length).toBe(0);
  const old = now - 3 * 86400;
  expect(render(<DayDivider prev={message} at={old} />)(".dm-day").text()).toBe(date(old));
});

test("older link and blocked footer reflect their state", () => {
  expect(render(<Older more={false} older={false} loadOlder={() => {}} />)(".dm-older").length).toBe(0);
  const older = render(<Older more older={false} loadOlder={() => {}} />);
  expect(older(".dm-older").text()).toBe(t("messages.showEarlier"));
  expect(render(<Older more older loadOlder={() => {}} />)(".dm-older").text()).toBe(t("messages.loading"));

  const blocked = render(<Blocked name="bob" onUnblock={async () => {}} />);
  expect(blocked(".dm-closed").text()).toContain(t("messages.blockedLine", { name: "bob" }));
  expect(blocked(".dm-closed button").text()).toBe(t("messages.unblock"));
});

test("conversation head links to the profile and shows the real name", () => {
  const $ = render(<Head user={user} back="/messages" />);
  expect($("a.dm-back").attr("href")).toBe("/messages");
  expect($("a[href='/user/bob']").length).toBe(1);
  expect($(".dm-who").text()).toContain("bob");
  expect($(".dm-who").text()).toContain("Bob");
});

test("a failed load of earlier messages is announced with a retry", () => {
  const failed = render(<Older more older={false} failed loadOlder={() => {}} />);
  expect(failed(".dm-older [role='alert']").text()).toBe(t("messages.earlierFailed"));
  expect(failed(".dm-older button").text()).toBe(t("common.tryAgain"));
});
