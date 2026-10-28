# RC automatic-origin migration

`rcAutoOrigins.sql` is an additive, operator-run migration. It creates the origin
table only; it does not infer origins for existing accounts or modify assignments.
It must not be applied by application startup.

Before applying it to a service database, verify a recoverable backup and the
existing `rc_accounts` schema, then run the complete SQL file with a tool that
stops on errors. The SQL runs in one transaction under the foundation migration
lock. Verify the table and constraints before enabling the dependent endpoint.
An existing table is not proof of a compatible schema: inspect its columns,
primary key, owner index and foreign key explicitly. An origin is keyed by RC,
so a replacement account does not overwrite the old account's history.

Before rollout, verify the exact rollback release does not depend on a different
origin-table schema. Earlier development versions used a unique owner key and
cannot provision against this schema; they are not valid rollback targets without
an independently verified compatibility procedure. If the rollback release does
not use this table, restore that release and leave the table intact. If database
recovery is necessary, use the verified backup and established recovery procedure;
do not drop a table that may contain origin data.
Existing accounts without trustworthy origin evidence remain blocked for manual
resolution; the migration does not automatically create replacement accounts.
An assignment event alone does not establish origin, including when the previous
holder is null. Treat a received RC as known to originate with someone else only
when a matching origin record and a current-version handover event both exist.
Do not infer or backfill origin from a holder name or an assignment event alone.
