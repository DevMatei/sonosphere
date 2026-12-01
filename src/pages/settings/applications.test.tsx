import { expect, test } from "bun:test";
import type { Apps } from "../../../shared/apps";
import { installBrowserStubs, renderPage, setApi } from "../test-utils";

installBrowserStubs();
const { AppSettings } = await import("./applications");

const apps: Apps = {
  sessions: [
    { key: "session-key", app: "Pano Scrobbler", label: "Phone", createdAt: 1_700_000_000, lastUsedAt: 1_700_100_000 },
  ],
  items: [
    {
      id: 2,
      name: "My app",
      description: "Scrobbles from my phone",
      apiKey: "abcdefgh12345678",
      secret: "super-secret",
      callbackUrl: "https://example.com/callback",
      createdAt: 1_700_000_000,
    },
  ],
};

function useApplicationsData(data: Apps = apps) {
  setApi((path) => {
    if (path.startsWith("/apps")) return data;
    if (path.startsWith("/music")) return null;
    if (path.startsWith("/spotify")) return { enabled: true, redirectUri: "https://sonosphere.test/spotify" };
    if (path.startsWith("/discord/presence")) return { enabled: true, linked: false };
    if (path.startsWith("/discord"))
      return { enabled: true, linked: false, inServer: false, on: false, lastPlayAt: null };
    return null;
  });
}

test("renders connected services, sessions and API accounts", () => {
  useApplicationsData();
  const $ = renderPage(<AppSettings />, { route: "/settings/applications" });
  expect(
    $("section.section h2")
      .map((_, h) => $(h).text())
      .get()
  ).toEqual(["settings.streamingServices", "settings.connectedApplications", "settings.apiAccounts"]);
  expect($(".copy-value").first().text()).toContain("https://sonosphere.test/2.0/");
  expect($(".copy-value").eq(1).text()).toContain("https://sonosphere.test");
  expect($("ul.connected-apps li").length).toBe(1);
  expect($("ul.connected-apps b").text()).toBe("Phone");
  expect($("ul.connected-apps").text()).toContain("Pano Scrobbler");
  expect($("ul.connected-apps").text()).toContain("settings.sessionDates");
  expect($("ul.api-apps .api-app b").first().text()).toBe("My app");
  expect($("ul.api-apps").text()).toContain("Scrobbles from my phone");
  expect($("ul.api-apps .muted.small").first().text()).toBe("abcdefgh…");
  expect($("ul.api-apps dl.keys dd code").first().text()).toBe("abcdefgh12345678");
  expect($("ul.api-apps dl.keys dd code").eq(1).text()).toBe("super-secret");
  expect($("ul.api-apps input[aria-label='settings.callbackUrl']").val()).toBe("https://example.com/callback");
  expect($("button").filter((_, b) => $(b).text() === "settings.createListenToken").length).toBe(1);
  expect($("summary").filter((_, s) => $(s).text() === "settings.relayTitle").length).toBe(1);
});

test("unlabeled, unused sessions show the application name and never-used state", () => {
  useApplicationsData({ items: [], sessions: [{ ...apps.sessions[0]!, label: "", lastUsedAt: null }] });
  const $ = renderPage(<AppSettings />, { route: "/settings/applications" });
  expect($("ul.connected-apps b").text()).toBe("Pano Scrobbler");
  expect($("ul.connected-apps").text()).toContain("settings.sessionNeverUsed");
});

test("shows the empty session and API account states", () => {
  useApplicationsData({ sessions: [], items: [] });
  const $ = renderPage(<AppSettings />, { route: "/settings/applications" });
  expect($(".state.empty").length).toBe(0);
  expect($("p.muted").filter((_, p) => $(p).text() === "settings.noSessions").length).toBe(1);
  expect($("p.muted").filter((_, p) => $(p).text() === "settings.noApiAccounts").length).toBe(1);
  expect($("ul.api-apps .api-app b").text()).toBe("settings.newApiAccount");
});

test("opens targeted Spotify setup and offers a return to onboarding Connect", () => {
  useApplicationsData();
  const $ = renderPage(<AppSettings />, { route: "/settings/applications?from=onboarding#spotify" });
  expect($("#spotify").hasClass("open")).toBe(true);
  expect($("#spotify .service-head").attr("aria-expanded")).toBe("true");
  expect($("#spotify .service-body").length).toBe(1);
  expect($("a[href='/welcome?step=connect']").text()).toContain("onboarding.connectTitle");
  expect($(".card.service").eq(0).hasClass("open")).toBe(false);
});

test("targets scrobbler setup without opening Spotify or showing an unrelated onboarding return", () => {
  useApplicationsData();
  const $ = renderPage(<AppSettings />, { route: "/settings/applications#scrobblers" });
  expect($("#scrobblers .copy-value").length).toBe(2);
  expect($("#spotify").hasClass("open")).toBe(false);
  expect($("a[href='/welcome?step=connect']").length).toBe(0);
});

test("opens Spotify from its callback outcome and shows disabled streaming", () => {
  setApi((path) => {
    if (path.startsWith("/apps")) return { sessions: [], items: [] };
    if (path.startsWith("/spotify")) return { enabled: false };
    if (path.startsWith("/discord/presence")) return { enabled: false };
    if (path.startsWith("/discord")) return { enabled: false };
    return null;
  });
  const $ = renderPage(<AppSettings />, { route: "/settings/applications?spotify=connected" });
  const spotify = $(".card.service").eq(1);
  expect(spotify.hasClass("open")).toBe(true);
  expect(spotify.find(".service-body").text()).toContain("settings.spotifyDisabled");
  expect(spotify.find(".badge").text()).toBe("settings.badgeDisabled");
  expect($(".card.service").eq(0).hasClass("open")).toBe(false);
  expect($(".card.service").eq(2).hasClass("open")).toBe(false);
});
