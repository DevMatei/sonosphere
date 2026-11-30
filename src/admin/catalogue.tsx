import { lazy, Suspense } from "react";
import { useTitle } from "../lib";
import { TOOLBAR, useQuery } from "./common";
import { t } from "./i18n";

const Duplicates = lazy(() => import("./catalogue/duplicates").then((m) => ({ default: m.Duplicates })));
const Browse = lazy(() => import("./catalogue/browse").then((m) => ({ default: m.Browse })));
const Orphans = lazy(() => import("./catalogue/orphans").then((m) => ({ default: m.Orphans })));
const Tags = lazy(() => import("./catalogue/tags").then((m) => ({ default: m.Tags })));

function CatalogueTab({ tab }: { tab: string }) {
  if (tab === "duplicates") return <Duplicates />;
  if (tab === "browse") return <Browse />;
  if (tab === "orphans") return <Orphans />;
  return <Tags />;
}

export function Catalogue() {
  const [sp, set] = useQuery();
  const tab = sp.get("tab") || "duplicates";
  useTitle(t("admin.navCatalogue"));
  return (
    <>
      <div className={TOOLBAR}>
        <nav className="tabs sub">
          {(
            [
              ["duplicates", "admin.tabDuplicates"],
              ["browse", "admin.tabBrowse"],
              ["orphans", "admin.tabOrphans"],
              ["tags", "admin.tabTags"],
            ] as const
          ).map(([k, l]) => (
            <button
              key={k}
              type="button"
              className={tab === k ? "active" : ""}
              onClick={() => set({ tab: k === "duplicates" ? "" : k, kind: "", q: "" })}
            >
              {t(l)}
            </button>
          ))}
        </nav>
      </div>
      <Suspense fallback={<p className="muted small">{t("admin.loading")}</p>}>
        <CatalogueTab tab={tab} />
      </Suspense>
    </>
  );
}
