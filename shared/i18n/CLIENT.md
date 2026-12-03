# Client catalogs

The client imports only the English shell synchronously. Other English namespaces
and translated namespaces load with their route in `src/main.tsx`. The server
continues to use the complete catalogs.

`common` is shared in full. `shell-keys.ts` lists shared controls from the other
namespaces, including player controls, track lists, date filters and HUD messages.
Route loaders must include namespaces used by shared features such as shoutboxes,
report dialogs and event lists, not only keys directly in the page component.

Each `*/shell.ts` loads the locale's shared `common` strings and uses a Bun
macro to inline the selected strings from the source catalogs at build time.
There are no generated locale copies to refresh after changing a translation.
Tests compare these subsets with the source catalogs and check literal keys in
eager consumers. Computed keys and route dependencies still require review.

Direct-render component tests bypass route loaders. Import `src/test-i18n.ts`
in those tests to load English namespaces in a test-only `beforeAll` hook. This
helper is not imported by production code. `i18n-routes.test.ts` separately checks
literal namespace dependencies through route component imports.

Route English loads before the translated namespace, providing per-key English
fallback without bundling the complete English catalog in the entry. If even the
English route chunk fails, unknown keys remain visible and a later namespace load
can retry. Locale changes reset all deferred catalogs; the application reloads
when the user changes language.
