import type { Entry, Locale, Namespace } from "./core";
import { shellKeys } from "./shell-keys";

type ShellSubsets = { [N in keyof typeof shellKeys]: Partial<Record<(typeof shellKeys)[N][number], Entry>> };

export async function shellCatalog(locale: Locale): Promise<ShellSubsets> {
  const namespaces = Object.keys(shellKeys) as (keyof typeof shellKeys)[];
  const subsets = await Promise.all(
    namespaces.map(async (namespace) => {
      const { default: catalog }: { default: Namespace } = await import(`./${locale}/${namespace}.ts`);
      const entries = shellKeys[namespace].filter((key) => key in catalog).map((key) => [key, catalog[key]]);
      return [namespace, Object.fromEntries(entries)];
    })
  );
  return Object.fromEntries(subsets);
}
