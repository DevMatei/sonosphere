import { explainAccess, type AccessRole, type PermissionOverride } from "../../shared/access";
import { t } from "./i18n";
import { permissionLabel } from "./permission-labels";

export function AccessProvenance({
  roles,
  assigned,
  overrides,
  owner,
}: {
  roles: AccessRole[];
  assigned: number[];
  overrides: PermissionOverride[];
  owner: boolean;
}) {
  const decisions = explainAccess(roles, assigned, overrides, owner).filter(
    ({ allowed, override }) => allowed || override !== undefined
  );
  return (
    <section aria-label={t("admin.accessEffective")}>
      <p className="muted small">{t("admin.accessProvenancePreview")}</p>
      <ul className="access-provenance-grid">
        {decisions.map(({ permission, allowed, owner, override, grants }) => (
          <li key={permission}>
            <strong>{permissionLabel(permission)}</strong>
            <span>{t(allowed ? "admin.accessGranted" : "admin.accessNotGranted")}</span>
            {owner && <span>{t("admin.accessOwnerGrant")}</span>}
            {override !== undefined && (
              <span>{t(override ? "admin.accessOverrideAllow" : "admin.accessOverrideDeny")}</span>
            )}
            {grants.map(({ kind, path }) => (
              <span key={`${kind}:${path[0].id}:${path.at(-1)?.id}`}>
                {t(kind === "default" ? "admin.accessDefaultSource" : "admin.accessAssignedSource", {
                  path: path.map((role) => role.name).join(t("admin.accessInheritanceSeparator")),
                })}
              </span>
            ))}
            {!owner && override === undefined && !grants.length && <span>{t("admin.accessNoGrant")}</span>}
          </li>
        ))}
      </ul>
    </section>
  );
}
