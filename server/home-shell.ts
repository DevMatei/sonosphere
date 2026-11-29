export const SHELL_LABELS = {
  sonosphereHome: "__SHELL_SONOSPHERE_HOME__",
  mainNavigation: "__SHELL_MAIN_NAVIGATION__",
  search: "__SHELL_SEARCH__",
  home: "__SHELL_HOME__",
  charts: "__SHELL_CHARTS__",
  events: "__SHELL_EVENTS__",
  logIn: "__SHELL_LOG_IN__",
  join: "__SHELL_JOIN__",
} as const;

export const localizeGuestHome = (html: string, labels: Record<keyof typeof SHELL_LABELS, string>) =>
  Object.entries(SHELL_LABELS).reduce(
    (page, [key, token]) => page.replaceAll(token, labels[key as keyof typeof SHELL_LABELS]),
    html
  );
