import { expect, test } from "bun:test";
import { installBrowserStubs, renderPage, resetTitles, titles } from "./test-utils";

installBrowserStubs();
const { D, Legal, Mail } = await import("./legal");

test("renders a legal document with its title, update date and content", () => {
  resetTitles();
  const $ = renderPage(
    <Legal title="Terms of Service">
      <p className="first">First paragraph</p>
      <p>
        Write to <Mail /> about <D>the terms</D>.
      </p>
    </Legal>
  );
  expect(titles).toEqual(["Terms of Service"]);
  expect($("h1.page-title").text()).toBe("Terms of Service");
  expect($(".docs.legal").attr("dir")).toBe("ltr");
  expect($(".docs.legal").attr("lang")).toBe("en");
  expect($(".docs.legal > p.muted").text()).toBe("Effective and last updated November 24, 2026");
  expect($(".first").text()).toBe("First paragraph");
  expect($("a").attr("href")).toBe("mailto:legal@sonosphere.fm");
  expect($("a").text()).toBe("legal@sonosphere.fm");
  expect($("b").text()).toBe('"the terms"');
});

test("shares the mail link and quote helpers without wrapping them in a document", () => {
  const $ = renderPage(
    <div>
      <Mail />
      <D>defined term</D>
    </div>
  );
  expect($("h1").length).toBe(0);
  expect($("a[href^=mailto:]").length).toBe(1);
  expect($("b").text()).toBe('"defined term"');
});
