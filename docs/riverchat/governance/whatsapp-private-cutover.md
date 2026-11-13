# Local WhatsApp private cutover

Use this maintenance procedure for a verified company registration with an authenticated,
stopped connection, an explicitly authorized holder and a stale legacy account. The normal
registry edit remains unchanged. Historical company rows stay in their historical scope;
the new private account starts with no messages. No WhatsApp device logout or QR is needed.

1. Use the coordinator's local integration build containing the capture cutoff. Confirm startup
   created `leaf_whatsapp.accounts.capture_not_before`. Verify the local database, tenant,
   registry line ID, provider account ID, normalized phone, holder ID, prior storage owner and
   number type revision by read-only queries. Record the image and take a local backup of the
   affected database and pairing store using the existing backup procedure.
2. Stop the RiverChat API and any separate capture/summary workers. Confirm the affected
   receiver was disabled before stopping the API and has no live lease or child process.
   Leave the pairing files untouched.
3. Run `scripts/whatsapp-private-cutover.sql` against the verified **local** database, using
   `psql -X -v ON_ERROR_STOP=1` and the eight variables named at the top of the script.
   If it aborts, investigate the guard; do not rerun with different IDs to force the switch.
4. Start the same candidate API. Check the registry displays one entry with type **Private**
   and the same holder. Check receiving is stopped and authentication is still present.
   Check the previous personal storage records have no connection or canonical claim;
   the new account has the exact prior provider ID and canonical claim, with a non-null cutoff.

With the existing local user sessions, sign in as the holder and as a separate company
administrator. In the holder's Settings → Connections, confirm the private number is
available and shows Receiving stopped. Open WhatsApp and confirm old messages do not appear.
In the administrator's RiverChat session, check that the same number is absent from the
WhatsApp account list. Using the holder's account ID, try the existing WhatsApp API routes
for chat list, messages, attachments, contacts, calls and summaries in the administrator
session: they must return access denied/not found and must not return content. The admin
registry may still show registration metadata, which is needed for number management.
Check both accounts with normal authentication; do not modify auth, pair, enable receiving,
or send a message for these checks.

The isolated capture regression supplies pre- and post-cutover events in the same source batch,
including a new reply quoting old content. It verifies only new content is retained and a
different account is unaffected. An empty live inbox alone is not proof of that behavior.

If rollout verification fails, keep receiving off. After a committed cutover, do not revert
only the number type or deploy a build that ignores the cutoff with receiving enabled.
Use the pre-cutover backup for a coordinated rollback before enabling any receiver.
