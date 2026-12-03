import { lazy, Suspense } from "react";
import { hasFlag } from "country-flag-icons";
import { countryCode } from "../../shared/countries";

const Flag = lazy(() => import("./flag").then((m) => ({ default: m.Flag })));

export function CountryLabel({ country, label = country }: { country: string; label?: string }) {
  const code = countryCode(country) ?? country.trim().toUpperCase();
  if (!hasFlag(code)) return label;
  return (
    <>
      <span className="country-flag" aria-hidden="true">
        <Suspense fallback={null}>
          <Flag code={code} />
        </Suspense>
      </span>
      {label}
    </>
  );
}
