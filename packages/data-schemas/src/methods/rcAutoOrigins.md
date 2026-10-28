# RC automatic-origin migration

`rcAutoOrigins.sql` is an additive, operator-run migration. It creates the origin
table only; it does not infer origins for existing accounts or modify assignments.
It must not be applied by application startup.

Before applying it to a service database, verify a recoverable backup and the
existing `rc_accounts` schema, then run the complete SQL file with a tool that
stops on errors. The SQL runs in one transaction under the foundation migration
lock. Verify the table and constraints before enabling the dependent endpoint.
An existing table is not proof of a compatible schema: inspect its columns,
primary key, unique constraint and foreign key explicitly.

To roll back the application, restore the prior release and leave this additive
table intact. If database recovery is necessary, use the verified backup and the
established recovery procedure; do not drop a table that may contain origin data.
Existing accounts without trustworthy origin evidence remain blocked for manual
resolution; the migration does not automatically create replacement accounts.
