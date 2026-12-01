import { Children, isValidElement, type ReactElement, type ReactNode } from "react";
import { t } from "../i18n";
import { useTitle } from "../lib";

const UPDATED = "November 24, 2026";
const CONTACT = "legal@sonosphere.fm";
export const Mail = () => <a href={`mailto:${CONTACT}`}>{CONTACT}</a>;
export const D = ({ children }: { children: ReactNode }) => <b>"{children}"</b>;

export function Legal({ title, children }: { title: string; children: ReactNode }) {
  useTitle(title);
  const headings = Children.toArray(children).filter(
    (child): child is ReactElement<{ id: string; children: ReactNode }> =>
      isValidElement<{ id?: string }>(child) && child.type === "h2" && typeof child.props.id === "string"
  );
  return (
    <div className="wrap page">
      <div className="docs legal" dir="ltr" lang="en">
        <h1 className="page-title">{title}</h1>
        <p className="muted">Effective and last updated {UPDATED}</p>
        {headings.length > 0 && (
          <details className="legal-contents">
            <summary>{t("common.policyContents")}</summary>
            <ul>
              {headings.map(({ props: { id, children: label } }) => (
                <li key={id}>
                  <a href={`#${id}`}>{label}</a>
                </li>
              ))}
            </ul>
          </details>
        )}
        {children}
      </div>
    </div>
  );
}
