import { t } from "../i18n";
import { useTitle } from "../lib";
import GuidelinesDocument from "./guidelines-document";

export default function Guidelines() {
  const title = t("common.titleGuidelines");
  useTitle(title);
  return <GuidelinesDocument title={title} />;
}
