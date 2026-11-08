package app

import (
	"context"
	"database/sql"
	"errors"
	"sync/atomic"
	"testing"
	"time"

	"github.com/openclaw/wacli/internal/store"
	waProto "go.mau.fi/whatsmeow/binary/proto"
	"go.mau.fi/whatsmeow/types"
	"go.mau.fi/whatsmeow/types/events"
	"google.golang.org/protobuf/proto"
)

func TestRiverChatIncomingRevokeStoredInReceiverChat(t *testing.T) {
	a := newTestApp(t)
	a.wa = newFakeWA()
	owner := types.NewJID("15550100001", types.DefaultUserServer)
	contact := types.NewJID("15550100002", types.DefaultUserServer)
	when := time.Date(2026, 1, 1, 12, 0, 0, 0, time.UTC)
	info := types.MessageInfo{MessageSource: types.MessageSource{Chat: contact, Sender: contact}, ID: "original", Timestamp: when}
	var count atomic.Int64
	handle := func(event *events.Message) {
		a.handleLiveSyncMessage(context.Background(), SyncOptions{}, event, &count, func(string, string) {}, nil)
	}
	handle(&events.Message{Info: info, Message: &waProto.Message{ImageMessage: &waProto.ImageMessage{Mimetype: proto.String("image/jpeg")}}})
	original, err := a.db.GetMessage(contact.String(), "original")
	if err != nil || original.MediaType != "image" || original.DeletedAt != nil {
		t.Fatalf("original image was not stored correctly: message=%+v err=%v", original, err)
	}
	info.ID = "carrier"
	info.Timestamp = when.Add(time.Minute)
	handle(&events.Message{Info: info, Message: &waProto.Message{ProtocolMessage: &waProto.ProtocolMessage{
		Type: waProto.ProtocolMessage_REVOKE.Enum(),
		Key: &waProto.MessageKey{ID: proto.String("original"), RemoteJID: proto.String(owner.String()), FromMe: proto.Bool(true)},
	}}})
	deleted, err := a.db.GetMessage(contact.String(), "original")
	if err != nil || !deleted.Revoked || deleted.DeletedAt == nil || deleted.DeletionReason != store.MessageDeletionReasonWhatsAppRevoke || deleted.FromMe {
		t.Fatalf("receiver image was not tombstoned correctly: message=%+v err=%v", deleted, err)
	}
	if _, err := a.db.GetMessage(owner.String(), "original"); !errors.Is(err, sql.ErrNoRows) {
		t.Fatalf("revoke created a self-chat record: %v", err)
	}
}
