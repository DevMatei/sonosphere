import { expect, test } from "bun:test";
import { load } from "cheerio";
import { renderToStaticMarkup } from "react-dom/server";
import { DatePicker, toLocal } from "./datepicker";
import { t } from "./i18n";

function render(
  value: string,
  props: { time?: boolean; label?: string; compact?: boolean; placeholder?: string } = {}
) {
  return load(
    renderToStaticMarkup(
      <DatePicker
        value={value}
        onChange={() => {}}
        label={props.label ?? "Date"}
        time={props.time}
        compact={props.compact}
        placeholder={props.placeholder}
      />
    )
  );
}

test("formats local wall-clock values for date and datetime inputs", () => {
  const date = new Date(2024, 0, 2, 3, 4, 5);
  expect(toLocal(date)).toBe("2024-01-02T03:04");
  expect(toLocal(date, false)).toBe("2024-01-02");
  expect(toLocal(new Date(2024, 11, 31, 23, 59))).toBe("2024-12-31T23:59");
});

test("shows a placeholder and an accessible closed trigger", () => {
  const $ = render("");
  const trigger = $("button.dp-trigger");
  expect(trigger.attr("aria-haspopup")).toBe("dialog");
  expect(trigger.attr("aria-expanded")).toBe("false");
  expect(trigger.attr("aria-label")).toBe(t("common.fieldValue", { label: "Date", value: t("common.pickDate") }));
  expect(trigger.text()).toBe(t("common.pickDate"));
  expect($(".dp-pop").length).toBe(0);

  expect($(".dp").hasClass("compact")).toBe(false);
  expect(render("", { compact: true })(".dp").hasClass("compact")).toBe(true);
});

test("uses the date-time hint when time is enabled", () => {
  const $ = render("", { time: true });
  expect($("button.dp-trigger").attr("aria-label")).toBe(
    t("common.fieldValue", { label: "Date", value: t("common.pickDateTime") })
  );
});

test("shows a custom placeholder when no value is set", () => {
  const $ = render("", { placeholder: "Choose a day" });
  expect($("button.dp-trigger").text()).toBe("Choose a day");
  expect($("button.dp-trigger").attr("aria-label")).toBe(
    t("common.fieldValue", { label: "Date", value: "Choose a day" })
  );
});

test("renders today, past dates and date-time values", () => {
  const today = render(toLocal(new Date(), false));
  expect(today("button.dp-trigger").text()).toBe(t("common.today"));

  const past = render("2024-01-02");
  expect(past("button.dp-trigger").text()).toContain("2024");
  expect(past("button.dp-trigger").attr("aria-label")).toContain("2024");

  const timed = render("2024-01-02T15:30", { time: true });
  expect(timed("button.dp-trigger").text()).toContain("2024");
  expect(timed("button.dp-trigger").text()).toContain(":");
});

test("an invalid value falls back to the placeholder", () => {
  const $ = render("not-a-date");
  expect($("button.dp-trigger").text()).toBe(t("common.pickDate"));
  expect($(".dp-pop").length).toBe(0);
});
