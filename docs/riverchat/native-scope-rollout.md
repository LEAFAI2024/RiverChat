# Native scope DB rollout boundary

The identity tenant and native content scope are separate. A DB registration binds the current
server-loaded LEAF principal to its verified native content scope; it does not grant Agent access.
No user, ACL, content, or mapping is migrated by the reader.

## Server mode

`LEAF_NATIVE_SCOPE_ROLLOUT` is server configuration, never a client request field.

- Unset or `strict`: every LEAF request and Notebook background owner requires a complete DB
  registration. Missing or incomplete registration is denied.
- `registered-first`: a complete DB registration takes precedence over legacy authority. Only a
  principal with neither a mapping nor a recorded registration event may use the existing pinned
  namespace authority. An unlisted named identity retains its original named tenant; the existing
  authority retains its existing validation and tenantless-principal semantics. This is a bounded
  transition, not proof that every legacy identity has been registered in the DB.
- Any other value prevents runtime creation.

JWT middleware resolves through the LEAF runtime. The normal and clustered server startup,
Notebook scheduler, To-Do wake producer, and erasure subject resolver use the same production
composition for LEAF principals; non-LEAF principals keep their existing authority. Erasure still
checks the persisted subject and expected identity tenant before resolving; To-Do wake still rejects
a changed saved content scope before publishing. No deletion or task execution is performed by this
composition.

During registered-first transition the existing legacy config sources are deliberately preserved:
erasure selects the YAML/base-only reader; other LEAF consumers select their existing normal
config reader, which may include tenant overrides. Both go through the same DB-first policy,
and neither source is consulted for registered principals or on DB failure. The source selector is
fixed by server composition, never forwarded from an HTTP request. This transitional source
difference is not a unified legacy registry; remove it only after the remaining users have reviewed
DB registrations. No claim is made that normal and base-only config are equivalent.

Both modes propagate DB failures. Identity conflicts and incomplete identity/login joins never
fall back. Legacy authority is checked only for genuinely unregistered principals, then DB lookup
is repeated after authority I/O so an intervening registration supersedes the legacy result.
No new JSON exception should be introduced: reviewed legacy scope belongs in the DB through the
reviewed-import contract. This candidate does not authorize that import or enable a live mode.

Existing-user provisioning in `registered-first` preserves prior behavior for genuine nonregistration;
it does not infer a content mapping from the identity tenant. A pending DB registration must pass
the existing interrupted-new-account assertion. New native users still require DB registration.

## Deletion and concurrency limits

Mapping and registration-event existence are read in one PostgreSQL statement snapshot. A mapping
removed while its event remains is denied rather than treated as unregistered. The event table has
no database enforcement preventing UPDATE/DELETE by a privileged DB operator. Removing both rows
can erase that distinction; this code cannot claim tamper-proof registration history.

The second lookup does not make Mongo content access atomic with PostgreSQL import. Requests or
Notebook generation already executing under a prior scope can continue across a registration
change. Before enabling a scope-changing import, the operator must establish a controlled quiesce
or an equivalent verified fencing mechanism covering affected foreground/background work. Without
that operational boundary, activation remains blocked. No such live boundary is established here.

Existing legacy authority pins must remain unchanged during a registered-first transition.
Changing a pin can change unregistered principals' scope; DB registration does not fence that
external authority. Standard DB backup/recovery and operator privilege controls remain required.

## Rollback

This change writes no rollout configuration. Returning to `strict` denies genuinely unregistered
principals; it is not an availability-neutral rollback. DB mapping rollback must retain reviewed
history and must not replace a scope with an inferred identity tenant. Preserve the prechange
configuration and validate the affected owners before any controlled activation or rollback.
