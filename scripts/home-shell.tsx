import { LinkProvider } from "@astryxdesign/core/Link";
import { renderToStaticMarkup } from "react-dom/server";
import { StaticRouter } from "react-router-dom/server";
import { Ico } from "../src/icons";
import { RouteLink } from "../src/kit";
import { HomeHero } from "../src/pages/music/home-hero";
import { Logo } from "../src/ui/base";
import { SHELL_LABELS } from "../server/home-shell";

export function guestHomeShell() {
  return renderToStaticMarkup(
    <StaticRouter location="/">
      <LinkProvider component={RouteLink}>
        <header className="site-header guest-home-header">
          <div className="wrap">
            <a href="/" className="logo" aria-label={SHELL_LABELS.sonosphereHome}>
              <Logo />
            </a>
            <nav className="site-nav" aria-label={SHELL_LABELS.mainNavigation}>
              <a className="guest-search" href="/search" aria-label={SHELL_LABELS.search}>
                <Ico.Search />
              </a>
              <a href="/" className="active" aria-current="page">
                {SHELL_LABELS.home}
              </a>
              <a href="/charts">{SHELL_LABELS.charts}</a>
              <a href="/events">{SHELL_LABELS.events}</a>
              <a href="/login">{SHELL_LABELS.logIn}</a>
              <a href="/join" className="join">
                {SHELL_LABELS.join}
              </a>
            </nav>
          </div>
        </header>
        <main>
          <HomeHero />
        </main>
      </LinkProvider>
    </StaticRouter>
  );
}
