# Confirming an existing paired WhatsApp account

The administrator's existing `POST /lines/:lineId/identity/confirm` contract can
now connect a pending registered Number to its actual previously paired provider
account. Its request remains `providerAccountId`, `confirmedPhoneNumber` and
`reason`; the browser never supplies a session path, authentication flag or trusted
identity evidence. The server reads the provider's authenticated phone identity.

Confirmation verifies the pending generation and the exact observed phone, then
checks the administrator's persisted `line.confirm_identity` intent against the
same tenant, Number and actor. The existing enrollment phone must match. The
selected provider account must already be registered, authenticated and stopped
without a live lease. A different authenticated or busy pending account prevents
replacement. Prior enrollment attempts and all historical provider reservations,
including retired identity generations, prevent cross-Number or cross-generation
reuse.

The Number's enrollment and verified identity commit in one transaction. Failure
rolls both changes back. The old pending attempt is retained, and provider
connection rows, session stores, historical message records and send states are
not edited. The existing provider account ID is reused; no QR reset or pairing is
performed. The original employee remains historical provider metadata; company
reception authorization already follows the verified Number, not that employee.

Successful confirmation makes the Number active. **If its existing receiving
policy is enabled, the existing background reconciliation may then resume the
receiver and capture messages.** Confirmation does not directly launch a receiver
or send a message. This policy effect must be included when applying a live
confirmation; it must not be described as a no-sync operation.

Before a live confirmation, retain the target's current enrollment, identity,
policy and assignment records as the rollback reference. Its previous enrollment
attempt remains in the append-only history. If confirmation fails, no enrollment
or identity change should persist. If the response is interrupted, read back the
Number and enrollment before retrying; do not reset the already paired phone.
User/Project access is still configured independently through the existing
administrator APIs. This change does not grant data access or enable sending.

Verification uses the actual current API and database-method sources against an
isolated PostgreSQL database containing synthetic records, without a WhatsApp
provider or application worker. Cases cover successful adoption, unchanged
provider rows, tenant/actor/audit/phone/authentication failures, running/leased
sessions, historical reservations, strict automatic-pairing evidence and rollback
when the final identity write fails. Scoped API and data-schemas typechecks use
current source contracts; full workspace checks remain blocked by unrelated
missing or mismatched cached dependencies and are not reported as passing.
