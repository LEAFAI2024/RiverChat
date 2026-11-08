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
	if _, err := db.sql.Exec("DROP TABLE message_identity_migrations"); err != nil {
		t.Fatal(err)
	}
	if err := db.MigrateLIDToPN(lid, pn); err == nil {
		t.Fatal("expected migration to fail without evidence table")
	}
	if got := countRows(t, db.sql, `SELECT count(*) FROM messages WHERE chat_jid=? AND msg_id='id'`, lid); got != 1 {
		t.Fatalf("original message count = %d; want 1", got)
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
