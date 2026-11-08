package wa

import (
	"testing"
	"time"

	waProto "go.mau.fi/whatsmeow/binary/proto"
	"go.mau.fi/whatsmeow/types"
	"go.mau.fi/whatsmeow/types/events"
	"google.golang.org/protobuf/proto"
)

// The synthetic protocol key describes the sender's view, not the receiver's.
func TestRiverChatProtocolMutationPerspective(t *testing.T) {
	owner := types.NewJID("15550100001", types.DefaultUserServer)
	contact := types.NewJID("15550100002", types.DefaultUserServer)
	lid := types.NewJID("123456789012", types.HiddenUserServer)
	ownerLID := types.NewJID("210987654321", types.HiddenUserServer)
	group := types.NewJID("120363001234567890", types.GroupServer)

	for _, tc := range []struct {
		name          string
		chat, sender  types.JID
		carrierFromMe bool
		keyRemote     types.JID
		keyFromMe     bool
		omitFromMe    bool
		participant   string
		mutation      waProto.ProtocolMessage_Type
		wantFromMe    bool
	}{
		{"incoming revoke", contact, contact, false, owner, true, false, "", waProto.ProtocolMessage_REVOKE, false},
		{"incoming LID revoke", lid, lid, false, owner, true, false, "", waProto.ProtocolMessage_REVOKE, false},
		{"own revoke", contact, owner, true, contact, true, false, "", waProto.ProtocolMessage_REVOKE, true},
		{"own revoke without direction", contact, owner, true, contact, false, true, "", waProto.ProtocolMessage_REVOKE, true},
		{"incoming group revoke", group, contact, false, group, false, false, contact.String(), waProto.ProtocolMessage_REVOKE, false},
		{"own admin group revoke", group, owner, true, group, false, false, contact.String(), waProto.ProtocolMessage_REVOKE, false},
		{"own LID admin group revoke", group, ownerLID, true, group, false, false, contact.String(), waProto.ProtocolMessage_REVOKE, false},
		{"own LID group revoke", group, ownerLID, true, group, true, false, owner.String(), waProto.ProtocolMessage_REVOKE, true},
		{"incoming edit", contact, contact, false, owner, true, false, "", waProto.ProtocolMessage_MESSAGE_EDIT, false},
	} {
		t.Run(tc.name, func(t *testing.T) {
			key := &waProto.MessageKey{ID: proto.String("original"), RemoteJID: proto.String(tc.keyRemote.String()), FromMe: proto.Bool(tc.keyFromMe)}
			if tc.omitFromMe {
				key.FromMe = nil
			}
			if tc.participant != "" {
				key.Participant = proto.String(tc.participant)
			}
			mutation := &waProto.ProtocolMessage{Type: tc.mutation.Enum(), Key: key}
			if tc.mutation == waProto.ProtocolMessage_MESSAGE_EDIT {
				mutation.EditedMessage = &waProto.Message{Conversation: proto.String("changed")}
			}
			event := &events.Message{
				Info:    types.MessageInfo{MessageSource: types.MessageSource{Chat: tc.chat, Sender: tc.sender, IsFromMe: tc.carrierFromMe, IsGroup: tc.chat.Server == types.GroupServer}, ID: "carrier", Timestamp: time.Date(2024, 1, 1, 0, 0, 0, 0, time.UTC)},
				Message: &waProto.Message{ProtocolMessage: mutation},
			}
			parsed := ParseLiveMessage(event)
			if parsed.Chat != tc.chat || parsed.FromMe != tc.wantFromMe || parsed.ID != "original" {
				t.Fatalf("wrong target identity: chat=%v fromMe=%v id=%q", parsed.Chat, parsed.FromMe, parsed.ID)
			}
			wantSender := tc.sender.String()
			if tc.participant != "" {
				wantSender = tc.participant
			}
			if parsed.SenderJID != wantSender {
				t.Fatalf("wrong sender: got %q want %q", parsed.SenderJID, wantSender)
			}
			if tc.mutation == waProto.ProtocolMessage_REVOKE && !parsed.Revoked {
				t.Fatal("revoke not recorded")
			}
			if tc.mutation == waProto.ProtocolMessage_MESSAGE_EDIT && (!parsed.Edited || parsed.Text != "changed") {
				t.Fatal("edit not recorded")
			}
		})
	}
}
