const ROOT = /<div id=["']?root["']?>/;
const SHELL = /<!--app-shell-->[\s\S]*?<!--\/app-shell-->/;

export function guidelinesShell(html: string, document: string) {
  if (!ROOT.test(html) || !SHELL.test(html)) throw new Error("Missing guidelines SSR insertion point");
  return html.replace(ROOT, '<div id="root" data-ssr="guidelines">').replace(SHELL, () => document);
}
