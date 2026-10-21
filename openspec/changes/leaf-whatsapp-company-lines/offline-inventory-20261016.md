# Offline SQLite inventory preparation — 2026-10-16

The user deferred actual isolated phone pairing until an authorized number/operator is available.
The user also deferred continuous-analysis product requirements and implementation until its
model, output and unresolved-matter source are discussed. Neither release requirement is completed
or silently removed. Continue the remaining work without inventing either contract.

## Source change

`packages/api/src/leaf/whatsapp-company-lines/snapshot.ts` inventories the known message,
purge-ledger and contact schemas/counts from a hash-pinned offline SQLite artifact. It does not
invoke a provider, authenticate, query production PostgreSQL, derive a company identity from
contacts, or authorize migration. The supplied receipt reference identifies the artifact only;
it is not verified source-to-line evidence.

The original artifact is never opened with SQLite. It must be a regular, rollback-journal-mode
SQLite file with no WAL, SHM or journal sidecars. An operator must produce a coherent offline
snapshot using the approved snapshot/writer-fence process; copying an active database alone or
deleting its sidecars is not an acceptable preparation step. The tool hashes the artifact,
copies it to a disposable local directory, checks both copies, and opens only the temporary copy
read-only with query-only mode and extension loading disabled. It runs quick_check, inspects fixed
table schemas and counts matching tables, closes the database, verifies both hashes again, and
removes its temporary copy. Hashing uses bounded buffers rather than loading the database into
memory. Treat the tool as an offline operator utility, not a request/startup handler.

Missing tables/columns produce explicit gaps with null counts, never invented zeros. Existing
empty tables produce verified zero counts. A view substituted for a table is rejected. Errors
exit nonzero with a fixed code; raw SQLite/filesystem errors and private paths are not printed
by the CLI. The output always retains `inventoryComplete=false` and
`migrationWriteAuthorized=false`: media files, attachment files and source identity remain
unverified. This artifact alone cannot close the full legacy inventory gate.

## Build and invoke

Run the repository TypeScript compiler against
`packages/api/src/leaf/whatsapp-company-lines/offline/cli.ts`, with `--strict --skipLibCheck
--target es2020 --module commonjs --moduleResolution node` and an explicit external `--outDir`.
The takeover check compiled it to
`D:/LIN_RD/_tmp/LibreChat/whatsapp-company-lines-takeover-20261016/offline-dist` using the
active installation's Node type declarations. No dependencies were installed into the candidate.
This is a focused utility build, not a full clean-checkout API build.

Invoke the compiled `offline/cli.js` with exactly these ordered pairs:

```text
--snapshot <absolute-offline-sqlite-path> --sha256 <lowercase-64-character-receipt-hash> --reference <artifact-receipt-reference>
```

The existing Node runtime is 24.14.0; project guidance requests 24.16.0. Preserve that discrepancy
in release evidence. `node:sqlite` emits its experimental warning in this runtime. Do not suppress
the warning or describe this focused check as acceptance on the required release runtime.

## Original PostgreSQL source fingerprints

`fingerprintWhatsAppLegacyScope` in `fingerprints.ts` adds an operator primitive for the nine
known legacy PostgreSQL tables. It requires the exact tenant/user/account scope, opens and
verifies a repeatable-read read-only transaction, and always rolls it back. Only sorted SHA-256
row digests cross the database boundary, fetched in pages of 1,000. The final digest includes
the table's column order, type and nullability metadata, and retains duplicate multiplicity.
The receipt returns the hash of the scope identifiers, table counts and digests; it does not
return message bodies or raw scope identifiers. Missing tables/scope columns have null counts
and hashes with explicit schema-gap status. Views cannot substitute for source tables.

Compare receipts only for the same source scope and version. Serialization settings are fixed
locally within the read-only transaction and restored when it rolls back.
`compareWhatsAppLegacyFingerprints` checks the exact nine known tables, validates the receipt
structure and completeness flags, and rejects a changed scope. A count or digest difference is
listed by table. A schema gap prevents `knownTablesUnchanged=true`, even when all other tables match.
Its result always states `inventoryComplete=false`, `migrationEquivalenceVerified=false`, and
`migrationWriteAuthorized=false`. The function compares supplied receipts; it does not establish
their provenance or replace an operator-approved, coherent snapshot.
They fingerprint the full original rows, including their original ownership fields. A migrated
target with changed ownership fields requires a separate validated source-to-target projection;
these digests cannot be used as a claim that source and target are equivalent. The primitive
does not acquire a production writer fence, create a backup, run a migration or restore, or
prove that production rollback occurred. Additional/unknown source tables and external stores
are outside its fixed nine-table plan, so `inventoryComplete` and `migrationWriteAuthorized`
remain false even when `knownTablesComplete` is true.

Five real PostgreSQL tests on a task-owned loopback-only PostgreSQL 17 container verify schema
gaps versus observed empty tables, no raw private output, same-count payload changes,
restoration of a synthetic source row, tenant collisions, duplicate multiplicity and column-type
changes on an empty table, and stable results across different session time zones. They are isolated synthetic regression evidence, not production
migration or rollback acceptance.

## Remaining work

This change supplies an offline inspection path only. Actual snapshot acquisition, live-store
schema/media inventory, verified ownership mapping, non-destructive migration, complete
tenant/line/generation reads/writes, paired source freeze/release, production-fenced restore and
per-line migration/rollback proofs remain open. No production service, provider session or
database was accessed by its implementation tests. No browser was created.
