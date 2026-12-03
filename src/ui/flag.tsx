import type { ComponentType, SVGProps } from "react";
import * as Flags from "country-flag-icons/react/3x2";

const FLAGS = Flags as Record<string, ComponentType<SVGProps<SVGSVGElement>>>;

export function Flag({ code }: { code: string }) {
  const Icon = FLAGS[code];
  return Icon ? <Icon className="flag" aria-hidden="true" /> : null;
}
