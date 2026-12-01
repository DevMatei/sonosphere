import { useState, type FormEvent } from "react";
import { api, useApi } from "../lib";
import { Button, Input, Select, useConfirm } from "../kit";
import { Async, useAction } from "../ui/base";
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
        <>
          <h2>{t("admin.accessTitle")}</h2>
          <p>{t("admin.accessHelp")}</p>
          <form className="form" onSubmit={create}>
            <label>
              {t("admin.accessRoleName")}
              <Input required maxLength={80} value={name} onChange={(e) => setName(e.target.value)} />
            </label>
            <Button type="submit" disabled={act.busy}>
              {t("admin.accessCreate")}
            </Button>
            {act.note}
          </form>
          {data.roles.map((role) => (
            <RoleEditor key={JSON.stringify(role)} role={role} data={data} reload={q.reload} />
          ))}
          <h3>{t("admin.accessUser")}</h3>
          <form
            className="form"
            onSubmit={(e) => {
              e.preventDefault();
              setSelectedUser(username.trim());
            }}
          >
            <label>
              {t("admin.accessUsername")}
              <Input required value={username} onChange={(e) => setUsername(e.target.value)} />
            </label>
            <Button type="submit">{t("admin.accessLoad")}</Button>
          </form>
          {selectedUser && <UserEditor key={selectedUser} username={selectedUser} data={data} />}
        </>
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
    <div className="form">
      {permissions.map((permission) => (
        <label key={permission} className="check">
          <Input
            type="checkbox"
            checked={selected.includes(permission)}
            onChange={(e) =>
              change(e.target.checked ? [...selected, permission] : selected.filter((p) => p !== permission))
            }
          />{" "}
          {permissionLabel(permission)}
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
    <details className="section">
      <summary>{role.name}</summary>
      <form
        className="form"
        onSubmit={(e) => {
          e.preventDefault();
          act.run(async () => {
            await api(`/admin/access/roles/${role.id}`, { method: "PATCH", body: { name, permissions, inherits } });
            reload();
          });
        }}
      >
        <fieldset disabled={act.busy}>
          <label>
            {t("admin.accessRoleName")}
            <Input required maxLength={80} value={name} onChange={(e) => setName(e.target.value)} />
          </label>
          <h4>{t("admin.accessInherits")}</h4>
          {data.roles
            .filter((r) => r.id !== role.id)
            .map((parent) => (
              <label className="check" key={parent.id}>
                <Input
                  type="checkbox"
                  checked={inherits.includes(parent.id)}
                  onChange={(e) =>
                    setInherits(e.target.checked ? [...inherits, parent.id] : inherits.filter((id) => id !== parent.id))
                  }
                />{" "}
                {parent.name}
              </label>
            ))}
          <h4>{t("admin.accessPermissions")}</h4>
          <PermissionChecks permissions={data.permissions} selected={permissions} change={setPermissions} />
          <Button type="submit">{t("admin.accessSave")}</Button>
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
        </fieldset>
        {act.note}
      </form>
      {confirm.dialog}
    </details>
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
      className="form"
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
      <h3>{user.username}</h3>
      {user.owner && <p>{t("admin.accessOwner")}</p>}
      <fieldset disabled={user.owner || act.busy}>
        <h4>{t("admin.accessRoles")}</h4>
        {data.roles
          .filter((r) => r.system !== "default")
          .map((role) => (
            <label className="check" key={role.id}>
              <Input
                type="checkbox"
                checked={roles.includes(role.id)}
                onChange={(e) =>
                  setRoles(e.target.checked ? [...roles, role.id] : roles.filter((id) => id !== role.id))
                }
              />{" "}
              {role.name}
            </label>
          ))}
        <h4>{t("admin.accessOverrides")}</h4>
        {data.permissions.map((permission) => (
          <label key={permission}>
            {permissionLabel(permission)}
            <Select
              label={permissionLabel(permission)}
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
          </label>
        ))}
        <Button type="submit">{t("admin.accessSave")}</Button>
      </fieldset>
      {act.note}
      <h4>{t("admin.accessEffective")}</h4>
      <ul>
        {user.effective.map((permission) => (
          <li key={permission}>{permissionLabel(permission)}</li>
        ))}
      </ul>
    </form>
  );
}
