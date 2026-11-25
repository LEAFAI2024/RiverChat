package main

import (
	"bufio"
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"strings"
	"testing"

	sdk "github.com/openimsdk/openim-sdk-core/v3/pkg/sdk_params_callback"
	"github.com/openimsdk/openim-sdk-core/v3/sdk_struct"
)

func TestRecoveryCommandReportsEmptyLookupAsUnconfirmed(t *testing.T) {
	var buffer bytes.Buffer
	out := &output{w: bufio.NewWriter(&buffer)}
	reader := bufio.NewReader(strings.NewReader(`{"type":"recover","requestId":"request-1","senderOpenIMUserId":"sender","clientMsgID":"client","correlationId":"correlation","timeoutMs":1000}` + "\n"))
	readRecoveryCommands(context.Background(), reader, out, fakeRecoveryHistory{result: &sdk.FindMessageListCallback{}}, "recipient")
	if !strings.Contains(buffer.String(), `"status":"unconfirmed"`) || !strings.Contains(buffer.String(), `"requestId":"request-1"`) {
		t.Fatal("empty result must remain unconfirmed")
	}
}

type fakeRecoveryHistory struct {
	result       *sdk.FindMessageListCallback
	err          error
	wantClientID string
}

func TestRecoveryCommandReturnsSeparateSDKAndCorrelationIDs(t *testing.T) {
	correlation := "47d66fb3-78ad-4582-bbc6-0c1f427d0240"
	message := &sdk_struct.MsgStruct{ClientMsgID: "sdk-id", ServerMsgID: "server", SendID: "sender", RecvID: "recipient", SessionType: 1, ContentType: 101, SendTime: 1, Ex: "riverchat-dm:" + correlation, TextElem: &sdk_struct.TextElem{Content: "hello"}}
	history := fakeRecoveryHistory{wantClientID: "sdk-id", result: &sdk.FindMessageListCallback{FindResultItems: []*sdk.SearchByConversationResult{{ConversationID: "conversation", MessageList: []*sdk_struct.MsgStruct{message}}}}}
	var buffer bytes.Buffer
	out := &output{w: bufio.NewWriter(&buffer)}
	reader := bufio.NewReader(strings.NewReader(`{"type":"recover","requestId":"request-1","senderOpenIMUserId":"sender","clientMsgID":"sdk-id","correlationId":"` + correlation + `","timeoutMs":1000}` + "\n"))
	readRecoveryCommands(context.Background(), reader, out, history, "recipient")
	var result struct {
		Status  string             `json:"status"`
		Message directMessageEvent `json:"message"`
	}
	if err := json.Unmarshal(buffer.Bytes(), &result); err != nil || result.Status != "found" || result.Message.ClientMsgID != "sdk-id" || result.Message.CorrelationID != correlation {
		t.Fatal("expected the exact separately identified message")
	}
}

type blockedRecoveryHistory struct{}

func (blockedRecoveryHistory) GetConversationIDBySessionType(context.Context, string, int) string {
	return "conversation"
}
func (blockedRecoveryHistory) FindMessageList(ctx context.Context, _ []*sdk.ConversationArgs) (*sdk.FindMessageListCallback, error) {
	<-ctx.Done()
	return nil, ctx.Err()
}

func TestRecoveryCommandTimesOutWithoutClaimingDelivery(t *testing.T) {
	var buffer bytes.Buffer
	out := &output{w: bufio.NewWriter(&buffer)}
	reader := bufio.NewReader(strings.NewReader(`{"type":"recover","requestId":"request-1","senderOpenIMUserId":"sender","clientMsgID":"client","correlationId":"correlation","timeoutMs":10}` + "\n"))
	readRecoveryCommands(context.Background(), reader, out, blockedRecoveryHistory{}, "recipient")
	if !strings.Contains(buffer.String(), `"status":"unconfirmed"`) {
		t.Fatal("timed out lookup must remain unconfirmed")
	}
}

func (f fakeRecoveryHistory) GetConversationIDBySessionType(context.Context, string, int) string {
	return "conversation"
}
func (f fakeRecoveryHistory) FindMessageList(_ context.Context, req []*sdk.ConversationArgs) (*sdk.FindMessageListCallback, error) {
	if len(req) != 1 || req[0].ConversationID != "conversation" || len(req[0].ClientMsgIDList) != 1 {
		return nil, errors.New("unexpected query")
	}
	if f.wantClientID != "" && req[0].ClientMsgIDList[0] != f.wantClientID {
		return nil, errors.New("unexpected client ID")
	}
	return f.result, f.err
}

func TestFindRecoveryMessageRequiresExactVerifiedMessage(t *testing.T) {
	clientID := "47d66fb3-78ad-4582-bbc6-0c1f427d0240"
	message := &sdk_struct.MsgStruct{ClientMsgID: clientID, ServerMsgID: "server", SendID: "sender", RecvID: "recipient", SessionType: 1, ContentType: 101, SendTime: 1, Ex: "riverchat-dm:" + clientID, TextElem: &sdk_struct.TextElem{Content: "hello"}}
	item := &sdk.SearchByConversationResult{ConversationID: "conversation", MessageList: []*sdk_struct.MsgStruct{message}}
	history := fakeRecoveryHistory{result: &sdk.FindMessageListCallback{FindResultItems: []*sdk.SearchByConversationResult{item}}}
	event, err := findRecoveryMessage(context.Background(), history, "recipient", "sender", clientID, clientID)
	if err != nil || event == nil || event.Text != "hello" {
		t.Fatal("expected exact message")
	}
	item.MessageList = []*sdk_struct.MsgStruct{message, message}
	if _, err = findRecoveryMessage(context.Background(), history, "recipient", "sender", clientID, clientID); err == nil {
		t.Fatal("duplicate must be unconfirmed")
	}
	item.MessageList = nil
	if _, err = findRecoveryMessage(context.Background(), history, "recipient", "sender", clientID, clientID); err == nil {
		t.Fatal("empty lookup must be unconfirmed")
	}
	item.MessageList = []*sdk_struct.MsgStruct{message}
	message.ClientMsgID = "sdk-other-id"
	if event, err = findRecoveryMessage(context.Background(), history, "recipient", "sender", "sdk-other-id", clientID); err != nil || event == nil {
		t.Fatal("expected SDK ID distinct from the authenticated correlation ID")
	}
	message.ClientMsgID = clientID
	message.SendID = "other"
	if _, err = findRecoveryMessage(context.Background(), history, "recipient", "sender", clientID, clientID); err == nil {
		t.Fatal("wrong sender must be unconfirmed")
	}
}
