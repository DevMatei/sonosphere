import { expect, test } from "bun:test";
import { load } from "cheerio";
import { renderToStaticMarkup } from "react-dom/server";
import { Suggest } from "./suggest";

test("exposes manual scrobble suggestions as an accessible combobox", () => {
  const $ = load(
    renderToStaticMarkup(
      <Suggest
        label="Track"
        value=""
        onChange={() => {}}
        onPick={() => {}}
        search={async () => []}
        text={(item: { title: string }) => item.title}
        row={(item: { title: string }) => item.title}
      />
    )
  );
  const input = $("input");
  expect(input.attr("role")).toBe("combobox");
  expect(input.attr("aria-expanded")).toBe("false");
  expect(input.attr("aria-controls")).toBeTruthy();
  expect(input.attr("aria-autocomplete")).toBe("list");
  expect(input.attr("aria-activedescendant")).toBeUndefined();
  expect($("[role=listbox]").length).toBe(0);
});
