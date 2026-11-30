import type { ReactNode } from "react";
import { useTitle } from "../lib";

const UPDATED = "November 24, 2026";
const CONTACT = "legal@sonosphere.fm";
export const Mail = () => <a href={`mailto:${CONTACT}`}>{CONTACT}</a>;
export const D = ({ children }: { children: ReactNode }) => <b>"{children}"</b>;

export function Legal({ title, children }: { title: string; children: ReactNode }) {
  useTitle(title);
  return (
    <div className="wrap page">
      <div className="docs legal" dir="ltr" lang="en">
        <h1 className="page-title">{title}</h1>
        <p className="muted">Effective and last updated {UPDATED}</p>
        {children}
      </div>
    </div>
  );
}
