import type { ReactNode } from "react";
import { t } from "../i18n";
import { useTitle } from "../lib";
import { LegalDocument } from "./legal-document";

export { D, Mail } from "./legal-document";

export function Legal({ title, children }: { title: string; children: ReactNode }) {
  useTitle(title);
  return (
    <LegalDocument title={title} contentsLabel={t("common.policyContents")}>
      {children}
    </LegalDocument>
  );
}
