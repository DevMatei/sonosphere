import { useLayoutEffect, useRef, type CSSProperties, type ReactNode } from "react";
import { Link } from "react-router-dom";
import { Arrow } from "../../icons";

export type Step = "hello" | "origin" | "import" | "scrobble" | "connect" | "done";

export function Stage({ leaving, children }: { leaving: boolean; children: ReactNode }) {
  const stage = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    const heading = stage.current?.querySelector<HTMLElement>("h1, h2");
    if (!heading) return;
    heading.tabIndex = -1;
    heading.focus({ preventScroll: true });
  }, []);
  return (
    <div ref={stage} className={`ob-stage${leaving ? " leaving" : ""}`}>
      <div className="ob-content">{children}</div>
    </div>
  );
}

export function Rise({ i, children, className = "" }: { i: number; children: ReactNode; className?: string }) {
  return (
    <div className={`ob-rise ${className}`} style={{ "--i": i } as CSSProperties}>
      {children}
    </div>
  );
}

export function Card({
  icon,
  title,
  sub,
  to,
  onClick,
}: {
  icon: ReactNode;
  title: string;
  sub: string;
  to?: string;
  onClick?: () => void;
}) {
  const body = (
    <>
      {icon}
      <span className="ob-card-text">
        <b>{title}</b>
        <span className="ob-card-sub">{sub}</span>
      </span>
    </>
  );
  if (to)
    return (
      <Link className="ob-card" to={to}>
        {body}
      </Link>
    );
  return (
    <button type="button" className="ob-card" onClick={onClick}>
      {body}
      <Arrow />
    </button>
  );
}
