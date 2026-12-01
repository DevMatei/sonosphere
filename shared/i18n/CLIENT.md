# Client catalogs

The client imports only the English shell synchronously. Other English namespaces
and translated namespaces load with their route in `src/main.tsx`. The server
continues to use the complete catalogs.

`common` is shared in full. `shell-keys.ts` lists shared controls from the other
namespaces, including player controls, track lists, date filters and HUD messages.
Route loaders must include namespaces used by shared features such as shoutboxes,
report dialogs and event lists, not only keys directly in the page component.

`*/shell.ts` files are generated copies, not translation sources. After changing
source catalogs or `shell-keys.ts`, run:

```sh
bun --no-env-file scripts/i18n-shell.ts
bunx --no-install biome format --write shared/i18n/*/shell.ts
bun run test src/i18n.test.tsx
```

Auto-translate refreshes these copies after successful translation and pruning.
It never translates shell files separately. The tests compare shell values to
their source namespace in every locale and check literal keys in selected eager
consumers. When adding an eager component, extend that coverage list. Computed
keys and route dependency coverage still require review.

Direct-render component tests bypass route loaders. Import `src/test-i18n.ts`
in those tests to load English namespaces in a test-only `beforeAll` hook. This
helper is not imported by production code. `i18n-routes.test.ts` separately checks
literal namespace dependencies through route component imports.

Route English loads before the translated namespace, providing per-key English
fallback without bundling the complete English catalog in the entry. If even the
English route chunk fails, unknown keys remain visible and a later namespace load
can retry. Locale changes reset all deferred catalogs; the application reloads
when the user changes language.
