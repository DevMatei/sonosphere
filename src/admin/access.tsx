import { Suspense, useState, type FormEvent } from "react";
import { api, useApi } from "../lib";
import { Button, Input, Select, useConfirm } from "../kit";
import { Async, useAction } from "../ui/base";
import { t as common } from "../i18n";
import { t } from "./i18n";
import { permissionLabel } from "./permission-labels";
import type { AccessOverview, AccessRole, Permission, UserAccess } from "../../shared/access";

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

function RoleEditor({ role, data, reload }: { role: AccessRole; data: AccessOverview; reload: () => void }) {
  const [name, setName] = useState(role.name);
  const [permissions, setPermissions] = useState(role.permissions);
  const [inherits, setInherits] = useState(role.inherits);
  const act = useAction({ immediate: true });
  const confirm = useConfirm();
  return (
    <>
      <form
        className="access-editor"
        onSubmit={(e) => {
          e.preventDefault();
          act.run(async () => {
            await api(`/admin/access/roles/${role.id}`, { method: "PATCH", body: { name, permissions, inherits } });
            reload();
          });
        }}
      >
        <fieldset className="access-fields" disabled={act.busy}>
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
          <div className="access-actions">
            <Button type="submit" loading={act.busy} disabled={act.busy || !name.trim()}>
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
                      await api(`/admin/access/roles/${role.id}`, { method: "DELETE" });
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
      </form>
      {confirm.dialog}
    </>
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
      <section className="access-group" aria-labelledby="access-effective-heading">
        <h5 id="access-effective-heading">{t("admin.accessEffective")}</h5>
        <ul className="access-grid">
          {user.effective.map((permission) => (
            <li className="access-option" key={permission}>
              {permissionLabel(permission)}
            </li>
          ))}
        </ul>
      </section>
    </form>
  );
}
