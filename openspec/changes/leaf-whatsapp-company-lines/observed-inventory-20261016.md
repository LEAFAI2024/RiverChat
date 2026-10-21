# Read-only legacy inventory observation — 2026-10-16

This supersedes the 2026-10-14 metadata-only observations where they differ. It is an unfenced
observation of existing sources, not a backup, complete inventory, phone pairing, migration
authorization or proof of company ownership. All seven release gates remain open; pairing and
continuous-analysis specification/implementation are deferred by the user.

## Method and boundaries

The current API image was pinned to
`sha256:2a7c2fe3d822511705d98651ce432637a0e841d5aa017faff1f9b49b1fa4b046`.
SQLite was inspected only in temporary nonroot, network-disabled, read-only containers using
that exact image, with **every inherited mount forced read-only**. Before starting, Docker
inspection verified the mount/root/network restrictions. The helper also checks Linux mountinfo
before inspecting `/app/data/whatsapp`. No browser was launched. Each helper was removed.

The helper reads known SQLite table schemas/counts, filesystem media metadata and local-path/
length references; it never selects message text, contact values, QR material or session secrets.
It invokes only the provider's read-only auth-status command, with a verified executable digest
and no network, and reports authentication/linked-identity-presence booleans only. No JID or
phone number is persisted in the receipt, and identity verification remains false.

Registry enumeration ran inside the existing API container as an independent Node process,
using its existing database configuration without printing it. PostgreSQL connection defaults
and the repeatable-read transaction are read-only; the transaction is rolled back. Output uses
SHA-256 references in place of tenant/user/account identifiers and paths. No user document or
source data was updated. The two helpers did not share a cross-store snapshot.

## Observed scopes

Aliases below refer to SHA-256 prefixes, not account IDs or phone identities.

| Source                                                     |                          A (`d7584dca`) |                                B (`7933fb7b`) |
| ---------------------------------------------------------- | --------------------------------------: | --------------------------------------------: |
| PostgreSQL account rows                                    |                                       1 |                                             1 |
| PostgreSQL chats                                           |                                     560 |                                           470 |
| PostgreSQL messages                                        |                                   1,982 |                                         3,296 |
| PostgreSQL chat preferences                                |                                       0 |                                            19 |
| PostgreSQL manual sends                                    |                                       0 |                                            13 |
| PostgreSQL connection rows                                 |                                       1 |                                             1 |
| Summary preferences / daily summaries / staged upload rows |                               0 / 0 / 0 |                                     0 / 0 / 0 |
| SQLite message rows                                        |                  **not read: error 14** |                                         3,296 |
| SQLite contacts                                            |                            **not read** |                                         3,564 |
| SQLite purge / contact-alias rows                          |                            **not read** |                                         0 / 0 |
| Media directory                                            |             missing; no zero-file claim |                   24 files / 15,244,167 bytes |
| SQLite local media references                              |                            **not read** | 24 distinct files; all present, lengths match |
| WAL / SHM observed                                         |                                 no / no |                                     yes / yes |
| Session artifact observed                                  |                                     yes |                                           yes |
| Lock files observed                                        |                                       1 |                                             1 |
| Read-only provider status                                  | authenticated=false, no linked identity |   authenticated=true, linked identity present |
| Registry desired-running flag                              |                                   false |                                          true |

All nine known PostgreSQL legacy tables exist with scope columns. No additional tables were
found in `leaf_whatsapp` by this catalog query. Both account records' source/canonical paths,
and both connection records' store paths, exactly match their expected container store roots.
Both scopes share the same hashed registry owner; this does not prove company ownership or a
phone-to-generation association. The two enumerated store entries correspond to these registry
account-directory references in this observation; the older unreferenced-entry report must not
be carried forward as current fact without further evidence.

For B, the observed `messages`, `message_payload_purges`, `contacts`, and `contact_aliases`
schemas include the columns required by the current readers. The checksum fields are present,
but media bytes/checksums have not been verified. Schema names/columns and counts are in the
sanitized receipts; no row payload is included.

For A, SQLite returned extended error number 14 (`SQLITE_CANTOPEN`) under the enforced read-only
constraints. The cause is not established. Do not remove journals, change permissions, open it
writable or treat its missing media directory as proof of no attachments. Obtain a coherent
operator-approved snapshot for further diagnosis.

## Evidence and verification

External receipt directory:
`D:/LIN_RD/_tmp/LibreChat/whatsapp-company-lines-takeover-20261016/`.

- `actual-registry-inspection-v2.json`: current scope counts, schemas and exact-root-match flags.
- `actual-store-inspection-v3.json`: schemas/counts, provider booleans and media-reference checks.
- `inspection-smoke.json`: a synthetic SQLite fixture remained byte-identical after inspection;
  its private payload was excluded, and a writable mount was rejected before inspection.
- `inspection-dist/`: focused TypeScript output used for the diagnostics, separate from source.

The diagnostic source is `offline/inspect.ts` and `offline/registry.ts` in the company-line module.
The registry command is an operator utility requiring the intended API environment, not a
startup script or public endpoint. The filesystem helper requires the enforced read-only Linux
mount and an explicit provider executable SHA-256. Neither command authorizes migration.

## Required next input / operation

Complete inventory still requires a coherent snapshot of A, source media/attachment integrity
and complete source references, a verified phone/source/tenant/line/generation mapping, and an
administrator's classification of which archives are company-managed. B has a currently
authenticated provider identity available for a later authorized confirmation; that observation
does not replace the deferred isolated-pairing test or authorize migration of the live account.

A production-writer fence must cover capture, manual sends, downloads and other external writers
before the formal paired snapshot/restore/migration operations. No fence was established here,
and B's desired-running state makes it especially unsafe to infer quiescence from an earlier
report. Preserve all original records until the verified migration and rollback gates pass.
