# LEAF native namespace authority

## Database authority and transition

LEAF authenticated requests use `LeafNativeScopeStore` through the runtime's shared
Foundation PostgreSQL pool. `leaf_foundation.native_scope_bindings` is the canonical
native content scope relationship; `native_scope_events` records provenance and
changes. The reader verifies the loaded native principal against the registered
Foundation identity and Login Bridge binding. Identity tenant and native content
scope are distinct. A missing row is a denial, and a database failure is unavailable;
neither condition falls back to the JSON authority described below.

The provisioning adapter registers only newly created verified named accounts before login completes.
Existing accounts require an already resolved DB registration; their current User tenant
does not prove their historical content namespace and cannot trigger automatic registration.
An interrupted first login may resume only through a provisioning-only read assertion of
the exact persisted newly-provisioned registration, current verified principal and login
binding. This assertion returns no data scope and performs no registration or audit writes;
the JWT reader remains closed until Foundation identity persistence completes.
Existing tenantless content requires a reviewed legacy import, not inference from a
failed conversation lookup. Registration must complete before an existing User's
identity tenant is bound. This preserves the original content scope across re-login.

Before activating DB-only resolution, the operator must dry-run and populate mappings
for existing active identities, including reviewed legacy content scopes. Creating an
empty registry and activating strict reads would deny their current JWT sessions.
Unresolved identities must be listed explicitly; do not guess their scope. Deployment
and migration receipts must record the source version, affected row counts, evidence,
operator authorization, and rollback. Source code or a passing test is not proof that
the live migration has occurred.

The file authority below remains a bounded parser for previously issued evidence and
migration review. It is not the formal Project, Company, User, Contact or authorization
registry. Do not issue new per-user JSON exceptions as the production repair path.

This server-only authority determines a native **data** namespace for an already
verified and loaded JWT principal. It does not verify JWTs, change the User or
Session identity tenant, rewrite users/messages, query historical results, or
perform MongoDB/PostgreSQL reads. The middleware owner projects the real native
user ID, original provider/subject, original creation time, and tenant property
presence from loaded authentication data. Never fill missing values with a
business tenant, a provider label, a time, or request body/header values.

`createLeafNativeNamespaceAuthority` accepts `businessTenantId`, `loadConfig`, and
an injected `readAuthority`. Production must inject
`readLeafNativeNamespaceAuthorityFile`, rather than an unconstrained `readFile`.
All exported factories and readers declare their return types explicitly.

## Configuration and trust

`leafNativeNamespaces` is an optional top-level server configuration object with
exactly `authorityFile` and `authoritySha256`. There is no default authority.
The SHA is lowercase SHA-256 of the entire original UTF-8 file bytes. Keep this
configuration operator-only; do not expose its fields through startup/public
configuration, HTTP error payloads, or logs.

The preferred path is an operator-issued JSON file directly inside
`/app/data/.native-namespace/`, reusing the existing data bind. The alternative
`/app/native-namespace/` root is also accepted. The filename contains only ASCII
letters, digits, underscores or hyphens and ends in `.json`. Subdirectories,
traversal, backslashes, encoded aliases, symlinks and noncanonical real paths are
rejected. Do not place the file in user upload locations or create a new mount
without integration review. The operator owns directory access and backup of
this configuration artifact; this batch does not alter existing backup fences
or account-store inventory rules.

The manifest is not a secret or a self-issued grant. The trust anchor is the
operator-private configuration's exact whole-byte SHA pin, issued only after
independent source evidence review. Runtime deliberately does not hard-code
real user IDs, source subjects, or the reviewed source receipt hashes. The
operator writes a new authority artifact referring to those independently
verified pins; never modify the original source receipts into an authority file.

POSIX permission bits are not used as the authority proof: Windows readonly
Docker binds may report `0777`. There is no fake chmod or write probe. The secure
reader checks every path component with `lstat` and `realpath`, requires regular
files/directories, uses `O_NOFOLLOW` for the final open, compares exact bigint
file device/inode identity, reads at most 1 MiB plus one detection byte, and
closes the descriptor on success and failure. An unsupported `O_NOFOLLOW`
platform fails unavailable. Actual permission/IO failures remain unavailable.
The application must not substitute an ordinary filesystem reader. These
Windows-bind/secure-path/operator-pin boundaries require the coordinator's
independent security review before deployment.

## Manifest contract

Write the UTF-8 bytes with `JSON.stringify(manifest)` and no BOM, indentation,
trailing newline or duplicate keys. Object key order may follow the operator's
serializer; arrays retain their order. The parser requires the original bytes
to equal `JSON.stringify(JSON.parse(text))`, then validates the strict schema.
The whole file must be at most 1 MiB.

The exact top-level fields are:

- `version`: integer literal `1`.
- `kind`: literal `leaf-native-namespace-authority`.
- `businessTenantId`: exact configured nonempty business tenant.
- `entries`: at most 1,000 entries with unique lowercase 24-hex `nativeUserId`.

Each entry contains exactly `nativeUserId`, `expectedIdentityTenantId`,
`bindingDigest`, `originalUserCreatedAt`, `dataScope`, and `sourceProofPins`.
`dataScope` is exactly the object whose `kind` is `absent`.
`sourceProofPins` contains exactly `receiptSha256` and
`sourceUserProofSha256`, both lowercase 64-hex SHA-256 references to the reviewed
source evidence. `originalUserCreatedAt` is the exact canonical millisecond UTC
ISO timestamp of the original native user. `bindingDigest` is SHA-256 of the
UTF-8 bytes of `JSON.stringify([nativeUserId, provider, idOnTheSource])`, using
the original source subject **without trimming or normalization**.

## Resolution and failures

A matching recovery entry requires the current principal to have provider
`leaf`, a valid native ID and actual nonblank source subject, exact subject
binding digest, exact current named identity tenant, and exact creation time.
Changing or omitting any matching binding denies; it never falls back to a
historical result or a current-document absence path.

An unlisted named principal has no override (`undefined`), preserving its
existing exact named scope. Ordinary non-Leaf/local principals may genuinely
lack provider, source or creation metadata; the authority invents none.

Independently of a proof file, a verified current Leaf document which genuinely
**lacks** the tenant property can return explicit `absent`, but only with its
actual valid Leaf/native/source/creation identity. This is a current loaded
record fact, not a query-based inference. A present null, empty or undefined
tenant is rejected, not treated as missing. A scope consumer must implement
`absent` as an explicit database predicate; it is never a wildcard or a business
tenant fallback.

Configured authority paths/pins, malformed files, unknown keys, duplicate user
IDs, incorrect business binding, invalid proof structure, and matching identity
mismatches throw `NATIVE_NAMESPACE_AUTHORITY_INVALID`. Config/file operational
failures throw `NATIVE_NAMESPACE_AUTHORITY_UNAVAILABLE`. Error messages contain
only these stable safe codes, never subjects, paths, proof pins or raw errors.
The HTTP boundary owns mapping these to its fixed safe 403/503 response.

Loading is singleflight per file plus SHA. A failed promise is removed and the
next call can retry; errors are still thrown. One completed document is cached
at a time, with no unbounded archive of prior authority versions. A changed path
or pin reloads and never silently reuses an earlier successful grant. Pinned
files are operator-issued immutable artifacts; rotation changes the server pin.

## Verification boundary

Focused tests exercise the real shared `configSchema` field, real parser and
resolver, singleflight/retry, and bounded real file-handle reads. On a Windows
test host, only the canonical container-path metadata and Linux `O_NOFOLLOW`
flag are supplied at the OS boundary; bytes are read from an isolated real
temporary file. Tests do not read an operator authority file, historical user
data, a live database, a browser or a running service.
