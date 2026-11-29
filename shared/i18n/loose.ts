import type { Entry } from "./core";

// Everyday typechecks let locales lag English: renamed, removed or new namespaces are the translate workflow's to sync.
export type Translation<_T> = Record<string, Entry>;
export type Catalog<_D> = Record<string, Record<string, Entry>>;
