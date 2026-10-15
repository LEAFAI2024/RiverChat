# Contacts foundation

## Approved objective

Expose one English Contacts workspace using existing WhatsApp contacts first,
then authorized PMS community contacts and verified Wiki User Profile references.
Google Contacts is a later connection, not an invented source in this release.
Contacts does not replace WhatsApp conversations, Task, Notebook or permissions.

## Identity and source ownership

- Preserve each original name and use one explicit display-name selection policy.
- WhatsApp identity is bound to tenant, RiverChat owner, WhatsApp account and JID.
- Same names or phone numbers alone do not establish a LEAF user identity.
- LIDs are opaque identifiers, never phone numbers.
- Community contacts require the existing LEAF Group authorization.
- Wiki references require a verified Group and LEAF user ID and a discovered file
  path. Personal WhatsApp messages are not automatically shared with a community.

## Delivery order

1. Read existing local WhatsApp contacts with cursor paging and search, retain
   name provenance, unify contact names at display time without rewriting history.
2. Add /contacts and sidebar navigation. Open exact, owner-scoped WhatsApp
   conversations without sending messages or choosing a similarly named person.
3. Add local contact/source links, community relationships and interaction records;
   connect PMS and Wiki using published MCP/API contracts and real responses.
4. Add Google OAuth contacts independently; it is not the complete phonebook.

## Performance and safety

Render navigation/search feedback within 500ms; distinguish UI response from
network completion. Local cursor paging must allow traversal of the entire source,
not impose a 100-contact total cap. No remote resynchronization on each click.
No hidden browser, direct PMS SQL, alternate-project environment, name-based merge,
fabricated profile/phone, automatic outbound message or blind Wiki overwrite.

## Acceptance evidence

Actual local store, scoped HTTP, frontend and visible-browser evidence must be
recorded separately. Tests passing does not mean an undeployed feature is live.
