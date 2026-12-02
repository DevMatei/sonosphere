INSERT INTO access_role_permissions (role_id, permission)
SELECT id, permission
FROM access_roles
CROSS JOIN (VALUES ('tags.higherLimit'), ('images.higherLimit')) AS grants(permission)
WHERE system = 'admin'
ON CONFLICT DO NOTHING;
