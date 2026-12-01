# Roles and permissions

Manage access at `/admin/access`. Every account inherits the built-in Default
role, then receives the union of its assigned roles and their inherited roles.
Direct user overrides apply last. A denial overrides all role grants; removing
an override returns that permission to inheritance.

Permissions supplement existing verification, suspension, ban, ownership,
privacy, and impersonation checks. They do not bypass them. Bans are not roles.
`staff.access` opens the staff portal; individual permissions authorize its
operations. The default Moderator role does not grant banning.

The migration assigns existing admins the editable Administrator role and
existing moderators the Moderator role, without granting ownership. Configured
bootstrap admins are recorded as persistent owners when synchronized. Owners receive every
permission and cannot have their ownership removed through these endpoints.
Ownership is separate from the editable Administrator role.

Access writes take a shared transaction-level advisory lock, recheck the
manager's permissions, and record an audit entry. Delegates cannot edit a role
or user whose relevant grants exceed their own permissions. Built-in role edits
require an owner; built-in roles cannot be deleted. Inheritance cycles are
rejected. Role deletion cascades assignments and inheritance edges.

Authenticated requests resolve access from a single database snapshot rather
than session-caching it. Revocations therefore apply on the next request,
including existing sessions. The legacy single-role write endpoint is disabled
for migrated viewers.

Run isolated database coverage with:

```sh
ACCESS_TEST_DATABASE_URL=postgres://USER:PASS@127.0.0.1:PORT/sonosphere_rbac_test bun --no-env-file test server/access/integration.test.ts
```

The database must be disposable and empty. CI runs this suite alongside auth
regressions in a separate database.
