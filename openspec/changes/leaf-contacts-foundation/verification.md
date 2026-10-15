# Contacts verification plan

## Success criteria

- All current local WhatsApp contacts can be traversed with bounded pages.
- Name priority and provenance agree across contact, conversation and group views.
- Private contacts never appear under another owner/account/session generation.
- Groups remain separate from person records; unmapped LIDs have no guessed phone.
- Exact contact opens the correct authorized conversation, including after refresh.
- Contacts navigation/search feedback is visible within 500ms; network and ready
  times are measured separately and not represented as guaranteed 500ms completion.

## Required automated tests

Real temporary SQLite database: name fields/aliases, missing names, unsupported
schema, malformed rows, account-scoped cursor, search, >100 contacts and full
traversal. Scoped HTTP: unauthorized/account mismatch, query rejection and source
failures. Frontend: loading/error/retry/empty states, search, more pages,
late responses after account/session switches, exact-contact navigation.

## Required integration checks

Verify the real configured local source without printing customer records or
credentials. Verify deployed source/build identities before browser acceptance.
Inspect actual published PMS responses and Wiki paths before persisting identity
links. A provider's bounded response is not evidence of a complete community.

## Visible browser checks

Contacts -> search -> detail -> WhatsApp -> Contacts; reload and repeat. Check
desktop/mobile, scrollbar/keyboard, no forced login, no blank-page retry, no
unintended send. Close any agent-created browser process before ending the turn.

## Regression and rollback

Keep original message payloads and existing WhatsApp source. Roll back a candidate
if account leakage, source corruption, new auth loops, wrong recipient or startup
pin mismatches occur. Never overwrite another window's runtime or shared artifacts.
