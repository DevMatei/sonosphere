import { Suspense, useState, type FormEvent } from "react";
import { api, invalidateMatching, qs, useApi, userUrl } from "../lib";
import { Link } from "react-router-dom";
import { Spinner } from "../icons";
import { Button, Input, Select, useConfirm } from "../kit";
import { Async, useAction } from "../ui/base";
import { t as common } from "../i18n";
import { t } from "./i18n";
import { permissionLabel } from "./permission-labels";
import { AccessProvenance } from "./access-provenance";
import {
  CONTRIBUTION_LIMITS,
  type AccessOverview,
  type AccessRole,
  type Permission,
  type RoleImpact,
  type RoleMembers,
  type UserAccess,
} from "../../shared/access";

export function AccessSettings() {
  const q = useApi<AccessOverview>("/admin/access");
  const [name, setName] = useState("");
  const [username, setUsername] = useState("");
  const [selectedUser, setSelectedUser] = useState("");
  const act = useAction({ immediate: true });
  const create = (event: FormEvent) => {
    event.preventDefault();
    act.run(async () => {
      await api("/admin/access/roles", { body: { name } });
      setName("");
      q.reload();
    });
  };
  return (
    <Async q={q}>
      {(data) => (
        <div className="access-workspace">
          <header className="access-header">
            <h2>{t("admin.accessTitle")}</h2>
            <p>{t("admin.accessHelp")}</p>
          </header>
          <section className="access-section" aria-labelledby="access-role-heading">
            <h3 id="access-role-heading">{t("admin.accessRoleDirectory")}</h3>
            <form className="access-inline-form" onSubmit={create}>
              <label>
                {t("admin.accessRoleName")}
                <Input
                  aria-label={t("admin.accessRoleName")}
                  disabled={act.busy}
                  required
                  maxLength={80}
                  value={name}
                  onChange={(e) => setName(e.target.value)}
                />
              </label>
              <Button type="submit" disabled={act.busy || !name.trim()}>
                {t("admin.accessCreate")}
              </Button>
              {act.note}
            </form>
            <div className="access-role-list">
              {data.roles.map((role) => (
                <details className="access-role" key={role.id}>
                  <summary>
                    <h4>{role.name}</h4>
                    <span className="access-role-meta">
                      {t(role.system ? "admin.accessBuiltInRole" : "admin.accessCustomRole")}
                    </span>
                  </summary>
                  <RoleMemberList role={role} />
                  <RoleEditor key={JSON.stringify(role)} role={role} data={data} reload={q.reload} />
                </details>
              ))}
            </div>
          </section>
          <section className="access-section" aria-labelledby="access-user-heading">
            <h3 id="access-user-heading">{t("admin.accessUser")}</h3>
            <form
              className="access-inline-form"
              onSubmit={(e) => {
                e.preventDefault();
                setSelectedUser(username.trim());
              }}
            >
              <label>
                {t("admin.accessUsername")}
                <Input
                  aria-label={t("admin.accessUsername")}
                  required
                  value={username}
                  onChange={(e) => setUsername(e.target.value)}
                />
              </label>
              <Button type="submit" disabled={!username.trim()}>
                {t("admin.accessLoad")}
              </Button>
            </form>
            {selectedUser && (
              <Suspense key={selectedUser} fallback={<p role="status">{common("common.loading")}</p>}>
                <UserEditor username={selectedUser} data={data} />
              </Suspense>
            )}
          </section>
        </div>
      )}
    </Async>
  );
}

function PermissionChecks({
  permissions,
  selected,
  change,
}: {
  permissions: Permission[];
  selected: Permission[];
  change: (permissions: Permission[]) => void;
}) {
  return (
    <div className="access-grid">
      {permissions.map((permission) => (
        <label key={permission} className="check access-option">
          <Input
            type="checkbox"
            aria-label={permissionLabel(permission)}
            checked={selected.includes(permission)}
            onChange={(e) =>
              change(e.target.checked ? [...selected, permission] : selected.filter((p) => p !== permission))
            }
          />{" "}
          <span>{permissionLabel(permission)}</span>
        </label>
      ))}
    </div>
  );
}

function RoleMemberList({ role }: { role: AccessRole }) {
  const [shown, setShown] = useState(false);
  return (
    <div className="access-group">
      <Button type="button" kind="btn ghost" aria-expanded={shown} onClick={() => setShown(!shown)}>
        {t(shown ? "admin.accessHideMembers" : "admin.accessViewMembers")}
      </Button>
      {shown && (
        <Suspense fallback={<Spinner />}>
          <RoleMemberPage role={role} />
        </Suspense>
      )}
    </div>
  );
}

function RoleMemberPage({ role }: { role: AccessRole }) {
  const [page, setPage] = useState(1);
  const q = useApi<RoleMembers>(`/admin/access/roles/${role.id}/members${qs({ page })}`);
  return (
    <Async q={q}>
      {({ items, hasMore }) => (
        <>
          <p>{t(role.system === "default" ? "admin.accessDefaultMembers" : "admin.accessAssignedMembers")}</p>
          {items.length ? (
            <ul>
              {items.map((user) => (
                <li key={user.id}>
                  <Link to={userUrl(user.username)}>{user.username}</Link>
                </li>
              ))}
            </ul>
          ) : (
            <p>{t("admin.accessNoMembers")}</p>
          )}
          <div className="access-actions">
            <Button type="button" kind="btn ghost" disabled={page === 1 || q.loading} onClick={() => setPage(page - 1)}>
              {t("admin.accessPreviousMembers")}
            </Button>
            <Button type="button" kind="btn ghost" disabled={!hasMore || q.loading} onClick={() => setPage(page + 1)}>
              {t("admin.accessNextMembers")}
            </Button>
          </div>
        </>
      )}
    </Async>
  );
}

function RoleEditor({ role, data, reload }: { role: AccessRole; data: AccessOverview; reload: () => void }) {
  const [name, setName] = useState(role.name);
  const [permissions, setPermissions] = useState(role.permissions);
  const [inherits, setInherits] = useState(role.inherits);
  const [badge, setBadge] = useState(role.badgeId?.toString() ?? "");
  const [tagLimit, setTagLimit] = useState(role.tagLimit?.toString() ?? "");
  const [imageUploadMb, setImageUploadMb] = useState(role.imageUploadMb?.toString() ?? "");
  const [imageLimit, setImageLimit] = useState(role.imageLimit?.toString() ?? "");
  const [preview, setPreview] = useState<{ draft: string; impact: RoleImpact }>();
  const [previewing, setPreviewing] = useState(false);
  const act = useAction({ immediate: true });
  const confirm = useConfirm();
  const body = {
    name,
    permissions,
    inherits,
    ...(data.canEditLimits && {
      tagLimit: tagLimit ? Number(tagLimit) : null,
      imageLimit: imageLimit ? Number(imageLimit) : null,
      imageUploadMb: imageUploadMb ? Number(imageUploadMb) : null,
    }),
  };
  const draft = JSON.stringify([data.roles, body]);
  const impact = preview?.draft === draft ? preview.impact : undefined;
  const url = `/admin/access/roles/${role.id}`;
  return (
    <>
      <form
        className="access-editor"
        onSubmit={(e) => {
          e.preventDefault();
          act.run(async () => {
            const badgeId = badge ? Number(badge) : null;
            const changes = data.badges && badgeId !== (role.badgeId ?? null) ? { ...body, badgeId } : body;
            await api(url, { method: "PATCH", body: changes });
            invalidateMatching((path) => path === "/user-labels");
            setPreview(undefined);
            reload();
          });
        }}
      >
        <fieldset className="access-fields" disabled={act.busy} onChange={() => setPreview(undefined)}>
          <div className="access-group">
            <h5>{t("admin.accessRoleDetails")}</h5>
            <label>
              {t("admin.accessRoleName")}
              <Input
                aria-label={t("admin.accessRoleName")}
                required
                maxLength={80}
                value={name}
                onChange={(e) => setName(e.target.value)}
              />
            </label>
            {data.badges && (
              <label>
                {t("admin.accessRoleBadge")}
                <Select
                  label={t("admin.accessRoleBadge")}
                  value={badge}
                  onChange={setBadge}
                  options={[
                    ["", t("admin.accessNoRoleBadge")],
                    ...data.badges.map(({ id, text }): [string, string] => [String(id), text]),
                  ]}
                />
              </label>
            )}
          </div>
          <fieldset className="access-group">
            <legend>{t("admin.accessInherits")}</legend>
            <div className="access-grid">
              {data.roles
                .filter((r) => r.id !== role.id)
                .map((parent) => (
                  <label className="check access-option" key={parent.id}>
                    <Input
                      type="checkbox"
                      aria-label={parent.name}
                      checked={inherits.includes(parent.id)}
                      onChange={(e) =>
                        setInherits(
                          e.target.checked ? [...inherits, parent.id] : inherits.filter((id) => id !== parent.id)
                        )
                      }
                    />{" "}
                    <span>{parent.name}</span>
                  </label>
                ))}
            </div>
          </fieldset>
          <fieldset className="access-group">
            <legend>{t("admin.accessPermissions")}</legend>
            <PermissionChecks permissions={data.permissions} selected={permissions} change={setPermissions} />
          </fieldset>
          {data.canEditLimits && (
            <fieldset className="access-group">
              <legend>{t("admin.accessContributionLimitsHeading")}</legend>
              <p>{t("admin.accessContributionLimitsHelp")}</p>
              {(
                [
                  ["tagLimit", "admin.accessTagLimit", tagLimit, setTagLimit],
                  ["imageLimit", "admin.accessImageLimit", imageLimit, setImageLimit],
                  ["imageUploadMb", "admin.accessImageUploadMb", imageUploadMb, setImageUploadMb],
                ] as const
              ).map(([key, label, value, setValue]) => (
                <label key={key}>
                  {t(label)}
                  <Input
                    type="number"
                    min={CONTRIBUTION_LIMITS[key].standard}
                    max={CONTRIBUTION_LIMITS[key].max}
                    placeholder={String(CONTRIBUTION_LIMITS[key].standard)}
                    value={value}
                    onChange={(e) => setValue(e.target.value)}
                  />
                </label>
              ))}
            </fieldset>
          )}
          <div className="access-actions">
            <Button
              type="button"
              kind="btn ghost"
              loading={previewing}
              disabled={act.busy || !name.trim()}
              onClick={() => {
                setPreview(undefined);
                act.run(async () => {
                  setPreviewing(true);
                  try {
                    const impact = await api<RoleImpact>(`${url}/preview`, { body });
                    setPreview({ draft, impact });
                  } finally {
                    setPreviewing(false);
                  }
                });
              }}
            >
              {t("admin.accessPreviewImpact")}
            </Button>
            <Button type="submit" loading={act.busy && !previewing} disabled={act.busy || !name.trim()}>
              {t("admin.accessSaveRole")}
            </Button>
            {!role.system && (
              <Button
                type="button"
                kind="btn danger"
                onClick={() =>
                  confirm.ask({
                    title: t("admin.accessDelete"),
                    action: t("admin.accessDelete"),
                    danger: true,
                    run: async () => {
                      await api(url, { method: "DELETE" });
                      invalidateMatching((path) => path === "/user-labels");
                      reload();
                    },
                  })
                }
              >
                {t("admin.accessDelete")}
              </Button>
            )}
          </div>
        </fieldset>
        {act.note}
        {impact && <RoleImpactSummary impact={impact} />}
      </form>
      {confirm.dialog}
    </>
  );
}

function RoleImpactSummary({ impact }: { impact: RoleImpact }) {
  return (
    <section className="access-group" aria-live="polite">
      <h5>{t("admin.accessImpact")}</h5>
      <dl>
        <dt>{t("admin.accessImpactAdded")}</dt>
        <dd>{impact.added.map(permissionLabel).join(", ") || t("admin.accessImpactNone")}</dd>
        <dt>{t("admin.accessImpactRemoved")}</dt>
        <dd>{impact.removed.map(permissionLabel).join(", ") || t("admin.accessImpactNone")}</dd>
        <dt>{t("admin.accessImpactUsers")}</dt>
        <dd>{impact.affectedUsers.toLocaleString()}</dd>
        <dt>{t("admin.accessImpactRoles")}</dt>
        <dd>{impact.inheritingRoles.map((role) => role.name).join(", ") || t("admin.accessImpactNone")}</dd>
      </dl>
    </section>
  );
}

function UserEditor({ username, data }: { username: string; data: AccessOverview }) {
  const q = useApi<UserAccess>(`/admin/access/users/${encodeURIComponent(username)}`);
  return (
    <Async q={q}>{(user) => <UserForm key={JSON.stringify(user)} user={user} data={data} reload={q.reload} />}</Async>
  );
}

function UserForm({ user, data, reload }: { user: UserAccess; data: AccessOverview; reload: () => void }) {
  const [roles, setRoles] = useState(user.roles);
  const [overrides, setOverrides] = useState(user.overrides);
  const act = useAction({ immediate: true });
  const change = (permission: Permission, value: string) => {
    const next = overrides.filter((p) => p.permission !== permission);
    if (value !== "inherit") next.push({ permission, allow: value === "allow" });
    setOverrides(next);
  };
  return (
    <form
      className="access-editor access-user-editor"
      onSubmit={(e) => {
        e.preventDefault();
        act.run(async () => {
          await api(`/admin/access/users/${encodeURIComponent(user.username)}`, {
            method: "PATCH",
            body: { roles, overrides },
          });
          invalidateMatching((path) => path === "/user-labels" || /^\/admin\/access\/roles\/\d+\/members\?/.test(path));
          reload();
        });
      }}
    >
      <header>
        <h4>{user.username}</h4>
        {user.owner && <p>{t("admin.accessOwner")}</p>}
      </header>
      <fieldset className="access-fields" disabled={user.owner || act.busy}>
        <fieldset className="access-group">
          <legend>{t("admin.accessRoles")}</legend>
          <div className="access-grid">
            {data.roles
              .filter((r) => r.system !== "default")
              .map((role) => (
                <label className="check access-option" key={role.id}>
                  <Input
                    type="checkbox"
                    aria-label={role.name}
                    checked={roles.includes(role.id)}
                    onChange={(e) =>
                      setRoles(e.target.checked ? [...roles, role.id] : roles.filter((id) => id !== role.id))
                    }
                  />{" "}
                  <span>{role.name}</span>
                </label>
              ))}
          </div>
        </fieldset>
        <fieldset className="access-group">
          <legend>{t("admin.accessOverrides")}</legend>
          <div className="access-grid access-override-grid">
            {data.permissions.map((permission) => (
              <div className="access-option" key={permission}>
                <span>{permissionLabel(permission)}</span>
                <Select
                  label={permissionLabel(permission)}
                  disabled={user.owner || act.busy}
                  value={
                    overrides.find((p) => p.permission === permission)?.allow === true
                      ? "allow"
                      : overrides.some((p) => p.permission === permission)
                        ? "deny"
                        : "inherit"
                  }
                  onChange={(value) => change(permission, value)}
                  options={[
                    ["inherit", t("admin.accessInherit")],
                    ["allow", t("admin.accessAllow")],
                    ["deny", t("admin.accessDeny")],
                  ]}
                />
              </div>
            ))}
          </div>
        </fieldset>
        <div className="access-actions">
          <Button type="submit" loading={act.busy} disabled={user.owner || act.busy}>
            {t("admin.accessSave")}
          </Button>
        </div>
      </fieldset>
      {act.note}
      <AccessProvenance roles={data.roles} assigned={roles} overrides={overrides} owner={user.owner} />
    </form>
  );
}
