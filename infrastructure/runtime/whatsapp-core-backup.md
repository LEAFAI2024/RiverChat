# WhatsApp core approval and Action Log backup

This extends [the native backup contract](whatsapp-backup.md). New native backups
use **format 5**. The operator maintenance plan remains format 4; this change
does not authorize stopping a service or establish a writer fence. Historical
format-4 backups remain readable with their original coverage.

Format 5 adds `core_table_set_version` to both the manifest and its snapshot,
plus a `core_tables` map of ordered row counts and fingerprints. These versions
are independent of the company table-set versions:

| Core version | Exact extension tables |
| --- | --- |
| 0 | Neither extension table exists |
| 1 | `leaf_whatsapp.approved_replies` |
| 2 | `leaf_whatsapp.approved_replies`, `leaf_whatsapp.action_outbox` |
| 3 | `leaf_whatsapp.action_outbox` only, before approval bootstrap |

Discovery retains existing known core tables and rejects unknown table names;
it never drops tables to make backup pass. Absent extension tables are recorded
by their exact version, not initialized during backup. Every present extension
table is included. Source and isolated restored databases use the same UTC,
bounded repeatable-read query and declared key order. A missing table, unknown
set, count above 100000, or count/fingerprint mismatch fails verification.
Actual rows remain in the SHA-256-pinned paired logical PostgreSQL dump; the
native manifest contains only parity metadata.

Approval text, recipients and source evidence, and outbox immutable payloads,
pending delivery, retry time, lease nonce and delivery receipt are included in
restore parity. They must not be reset during restore. Restoring a pending
outbox event does not authorize re-sending its WhatsApp request.

Only successful format-5 isolated PostgreSQL comparison sets
`core_tables_restore_verified=true`. Hash-only checks return false. Historical
format-4 backups return false for this field even when their original restore
checks succeed: their core snapshots did not enumerate `approved_replies` or
`action_outbox`. Do not relabel old manifests as having new coverage. Existing
company V0–V7 contracts and their legacy `line_grants` variants remain unchanged;
these core tables do not introduce a company V8.

`scripts/native-whatsapp-core-backup.postgres.test.cjs` verifies all four sets by
actual `pg_dump`/`pg_restore` in an explicitly identified synthetic PostgreSQL
container with no published ports or host data binds. It uses production SQL
generation and parity validation, actual source table DDL, and deliberately
tests restored row drift, missing tables and unknown tables. It does not invoke
the live maintenance workflow or claim an operational backup has been taken.
