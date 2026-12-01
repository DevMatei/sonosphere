import { LOCALES } from "../shared/i18n/core";
import { shellKeys } from "../shared/i18n/shell-keys";

for (const locale of LOCALES) {
  const subsets: Record<string, Record<string, unknown>> = {};
  for (const namespace of ["user", "player", "music", "messages"] as const) {
    const { default: catalog } = await import(`../shared/i18n/${locale}/${namespace}.ts`);
    subsets[namespace] = Object.fromEntries(
      shellKeys[namespace].filter((key) => key in catalog).map((key) => [key, catalog[key]])
    );
  }
  const source = `import common from "./common";

export default { common, ...${JSON.stringify(subsets, null, 2)} };
`;
  await Bun.write(new URL(`../shared/i18n/${locale}/shell.ts`, import.meta.url), source);
}
