package store

import (
	"testing"
	"time"
)

func TestRiverChatMigrationPreservesExactMessageIdentities(t *testing.T) {
	db := openTestDB(t)
	now := time.Date(2024, 1, 1, 0, 0, 0, 0, time.UTC)
	lid := "999123456789@lid"
	pn := "15551234567@s.whatsapp.net"
	other := "888123456789@lid"
	for _, jid := range []string{lid, pn, other} {
		if err := db.UpsertChat(jid, "dm", jid, now); err != nil {
			t.Fatal(err)
		}
	}
	for _, jid := range []string{lid, other} {
		if err := db.UpsertMessage(UpsertMessageParams{ChatJID: jid, MsgID: "same-id", Timestamp: now, Text: "test"}); err != nil {
			t.Fatal(err)
		}
	}
	if _, err := db.sql.Exec(`INSERT INTO message_payload_purges(chat_jid,msg_id,purged_at,deleted_at,deletion_reason)
		VALUES (?, 'purged-id', 3, 2, 'whatsapp-revoke')`, lid); err != nil {
		t.Fatal(err)
	}
	for i := 0; i < 2; i++ {
		if err := db.MigrateLIDToPN(lid, pn); err != nil {
			t.Fatal(err)
		}
	}
	if got := countRows(t, db.sql, `SELECT count(*) FROM message_identity_migrations
		WHERE original_chat_jid=? AND canonical_chat_jid=? AND msg_id IN ('same-id','purged-id')`, lid, pn); got != 2 {
		t.Fatalf("recorded identities = %d; want 2", got)
	}
	if got := countRows(t, db.sql, `SELECT count(*) FROM message_identity_migrations WHERE original_chat_jid=?`, other); got != 0 {
		t.Fatalf("unrelated identities = %d; want 0", got)
	}
	if got := countRows(t, db.sql, `SELECT count(*) FROM message_payload_purges WHERE chat_jid=? AND msg_id='purged-id'`, pn); got != 1 {
		t.Fatalf("migrated purge = %d; want 1", got)
	}
}

func TestRiverChatMigrationFailsClosedWhenEvidenceCannotBeSaved(t *testing.T) {
	db := openTestDB(t)
	now := time.Date(2024, 1, 1, 0, 0, 0, 0, time.UTC)
	lid, pn := "999123456789@lid", "15551234567@s.whatsapp.net"
	if err := db.UpsertChat(lid, "dm", lid, now); err != nil {
		t.Fatal(err)
	}
	if err := db.UpsertMessage(UpsertMessageParams{ChatJID: lid, MsgID: "id", Timestamp: now, Text: "test"}); err != nil {
		t.Fatal(err)
	}
	if _, err := db.sql.Exec("CREATE TABLE message_identity_migrations (msg_id TEXT)"); err != nil {
		t.Fatal(err)
	}
	if err := db.MigrateLIDToPN(lid, pn); err == nil {
		t.Fatal("expected migration to fail without evidence table")
	}
	if got := countRows(t, db.sql, `SELECT count(*) FROM messages WHERE chat_jid=? AND msg_id='id'`, lid); got != 1 {
		t.Fatalf("original message count = %d; want 1", got)
	}
}

func TestRiverChatMigrationCreatesEvidenceWithoutClaimingUpstreamVersion(t *testing.T) {
	db := openTestDB(t)
	if got := countRows(t, db.sql, `SELECT count(*) FROM sqlite_master WHERE type='table' AND name='message_identity_migrations'`); got != 0 {
		t.Fatalf("unexpected evidence table before migration: %d", got)
	}
	now := time.Date(2024, 1, 1, 0, 0, 0, 0, time.UTC)
	lid, pn := "999123456789@lid", "15551234567@s.whatsapp.net"
	if err := db.UpsertChat(lid, "dm", lid, now); err != nil {
		t.Fatal(err)
	}
	if err := db.UpsertMessage(UpsertMessageParams{ChatJID: lid, MsgID: "new-id", Timestamp: now, Text: "test"}); err != nil {
		t.Fatal(err)
	}
	if err := db.MigrateLIDToPN(lid, pn); err != nil {
		t.Fatal(err)
	}
	if got := countRows(t, db.sql, `SELECT count(*) FROM message_identity_migrations WHERE original_chat_jid=? AND canonical_chat_jid=? AND msg_id='new-id'`, lid, pn); got != 1 {
		t.Fatalf("evidence rows = %d; want 1", got)
	}
	if got := countRows(t, db.sql, `SELECT count(*) FROM schema_migrations WHERE version >= 29`); got != 0 {
		t.Fatalf("upstream migration slots claimed = %d; want 0", got)
	}
}

func TestRiverChatMigrationWithExistingUpstreamVersion29(t *testing.T) {
	db := openTestDB(t)
	if _, err := db.sql.Exec(`INSERT INTO schema_migrations(version,name,applied_at) VALUES (29,'upstream 29',1)`); err != nil {
		t.Fatal(err)
	}
	path := db.path
	if err := db.Close(); err != nil {
		t.Fatal(err)
	}
	reopened, err := Open(path)
	if err != nil {
		t.Fatal(err)
	}
	defer reopened.Close()
	now := time.Date(2024, 1, 1, 0, 0, 0, 0, time.UTC)
	lid, pn := "999123456789@lid", "15551234567@s.whatsapp.net"
	if err := reopened.UpsertChat(lid, "dm", lid, now); err != nil {
		t.Fatal(err)
	}
	if err := reopened.UpsertMessage(UpsertMessageParams{ChatJID: lid, MsgID: "old-db-id", Timestamp: now, Text: "test"}); err != nil {
		t.Fatal(err)
	}
	if err := reopened.MigrateLIDToPN(lid, pn); err != nil {
		t.Fatal(err)
	}
	if got := countRows(t, reopened.sql, `SELECT count(*) FROM schema_migrations WHERE version=29 AND name='upstream 29'`); got != 1 {
		t.Fatalf("upstream version 29 rows = %d; want 1", got)
	}
	if got := countRows(t, reopened.sql, `SELECT count(*) FROM message_identity_migrations WHERE original_chat_jid=? AND msg_id='old-db-id'`, lid); got != 1 {
		t.Fatalf("evidence rows = %d; want 1", got)
	}
}

func TestRiverChatMigrationRollsBackEvidenceTableWithMessageFailure(t *testing.T) {
	db := openTestDB(t)
	now := time.Date(2024, 1, 1, 0, 0, 0, 0, time.UTC)
	lid, pn := "999123456789@lid", "15551234567@s.whatsapp.net"
	if err := db.UpsertChat(lid, "dm", lid, now); err != nil {
		t.Fatal(err)
	}
	if err := db.UpsertMessage(UpsertMessageParams{ChatJID: lid, MsgID: "id", Timestamp: now, Text: "test"}); err != nil {
		t.Fatal(err)
	}
	if _, err := db.sql.Exec(`CREATE TRIGGER refuse_identity_delete BEFORE DELETE ON messages
		BEGIN SELECT RAISE(ABORT, 'synthetic failure'); END`); err != nil {
		t.Fatal(err)
	}
	if err := db.MigrateLIDToPN(lid, pn); err == nil {
		t.Fatal("expected message migration failure")
	}
	if got := countRows(t, db.sql, `SELECT count(*) FROM messages WHERE chat_jid=? AND msg_id='id'`, lid); got != 1 {
		t.Fatalf("original messages = %d; want 1", got)
	}
	if got := countRows(t, db.sql, `SELECT count(*) FROM sqlite_master WHERE type='table' AND name='message_identity_migrations'`); got != 0 {
		t.Fatalf("evidence table after rollback = %d; want 0", got)
	}
}

func TestRiverChatMigrationRejectsConflictingDestinationIdentity(t *testing.T) {
	for _, conflict := range []string{"message", "purge"} {
		t.Run(conflict, func(t *testing.T) {
			db := openTestDB(t)
			now := time.Date(2024, 1, 1, 0, 0, 0, 0, time.UTC)
			lid, pn := "999123456789@lid", "15551234567@s.whatsapp.net"
			for _, jid := range []string{lid, pn} {
				if err := db.UpsertChat(jid, "dm", jid, now); err != nil {
					t.Fatal(err)
				}
			}
			if err := db.UpsertMessage(UpsertMessageParams{ChatJID: lid, MsgID: "same-id", Timestamp: now, Text: "original"}); err != nil {
				t.Fatal(err)
			}
			if conflict == "message" {
				if err := db.UpsertMessage(UpsertMessageParams{ChatJID: pn, MsgID: "same-id", Timestamp: now, Text: "different"}); err != nil {
					t.Fatal(err)
				}
			} else if _, err := db.sql.Exec(`INSERT INTO message_payload_purges(chat_jid,msg_id,purged_at,deleted_at,deletion_reason)
				VALUES (?, 'same-id', 3, 2, 'whatsapp-revoke')`, pn); err != nil {
				t.Fatal(err)
			}
			if err := db.MigrateLIDToPN(lid, pn); err != nil {
				t.Fatal(err)
			}
			if got := countRows(t, db.sql, `SELECT count(*) FROM message_identity_migrations WHERE original_chat_jid=? AND msg_id='same-id'`, lid); got != 0 {
				t.Fatalf("untrusted identities = %d; want 0", got)
			}
		})
	}
}

func TestRiverChatMigrationMarksReusedOriginalKeyAmbiguous(t *testing.T) {
	db := openTestDB(t)
	now := time.Date(2024, 1, 1, 0, 0, 0, 0, time.UTC)
	lid, pn1, pn2 := "999123456789@lid", "15551234567@s.whatsapp.net", "15551234568@s.whatsapp.net"
	for _, pn := range []string{pn1, pn2} {
		if err := db.UpsertChat(lid, "dm", lid, now); err != nil {
			t.Fatal(err)
		}
		if err := db.UpsertMessage(UpsertMessageParams{ChatJID: lid, MsgID: "same-id", Timestamp: now, Text: pn}); err != nil {
			t.Fatal(err)
		}
		if err := db.MigrateLIDToPN(lid, pn); err != nil {
			t.Fatal(err)
		}
	}
	if got := countRows(t, db.sql, `SELECT count(*) FROM message_identity_migrations WHERE original_chat_jid=? AND msg_id='same-id' AND ambiguous=0`, lid); got != 0 {
		t.Fatalf("trusted identities after key reuse = %d; want 0", got)
	}
}
