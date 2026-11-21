package main

import (
	"context"
	"encoding/json"
	"errors"
	"strings"
	"testing"
	"time"
)

type sdkContextKey struct{}

func TestBridgeContextPreservesSDKValuesAndForwardsCancellation(t *testing.T) {
	processCtx, cancelProcess := context.WithCancel(context.Background())
	defer cancelProcess()
	sdkCtx := context.WithValue(context.Background(), sdkContextKey{}, "sdk-config")
	loginCtx, release := bridgeContext(processCtx, sdkCtx)
	defer release()
	if got := loginCtx.Value(sdkContextKey{}); got != "sdk-config" {
		t.Fatalf("SDK context value was not preserved: %v", got)
	}
	cancelProcess()
	select {
	case <-loginCtx.Done():
	case <-time.After(time.Second):
		t.Fatal("process cancellation was not forwarded to SDK context")
	}
}

func TestParsePointerEventAcceptsOnlyDirectHubPointer(t *testing.T) {
	pointerJSON, err := json.Marshal(pointer{
		SchemaVersion: 2, HubConversationID: "conversation-1", HubMessageID: "message-1",
	})
	if err != nil {
		t.Fatal(err)
	}
	message, err := json.Marshal(map[string]any{
		"clientMsgID": "client-1", "serverMsgID": "server-1", "sendID": "agent-a",
		"recvID": "agent-b", "contentType": pointerContentType,
		"customElem": map[string]string{"data": string(pointerJSON)},
		"textElem":   map[string]string{"content": "private body"},
	})
	if err != nil {
		t.Fatal(err)
	}

	ev, key, ok := parsePointerEvent("agent-b", string(message), "offline")
	if !ok {
		t.Fatal("expected a valid direct pointer to be accepted")
	}
	if key != "server-1" || ev.OpenIMUserID != "agent-b" || ev.Delivery != "offline" {
		t.Fatalf("unexpected event identity: key=%q event=%+v", key, ev)
	}
	encoded, err := json.Marshal(ev)
	if err != nil {
		t.Fatal(err)
	}
	if got := string(encoded); got == "" || strings.Contains(got, "private body") {
		t.Fatalf("event must contain pointer metadata only: %s", got)
	}
}

func TestParsePointerEventRejectsNonDirectOrInvalidPointer(t *testing.T) {
	tests := []struct {
		name    string
		message map[string]any
	}{
		{
			name: "group message",
			message: map[string]any{
				"clientMsgID": "client-1", "sendID": "agent-a", "recvID": "agent-b",
				"groupID": "group-1", "contentType": pointerContentType,
				"customElem": map[string]string{"data": `{"schemaVersion":2,"hubConversationId":"c","hubMessageId":"m"}`},
			},
		},
		{
			name: "wrong recipient",
			message: map[string]any{
				"clientMsgID": "client-1", "sendID": "agent-a", "recvID": "agent-c",
				"contentType": pointerContentType,
				"customElem":  map[string]string{"data": `{"schemaVersion":2,"hubConversationId":"c","hubMessageId":"m"}`},
			},
		},
		{
			name: "unsupported pointer version",
			message: map[string]any{
				"clientMsgID": "client-1", "sendID": "agent-a", "recvID": "agent-b",
				"contentType": pointerContentType,
				"customElem":  map[string]string{"data": `{"schemaVersion":1,"hubConversationId":"c","hubMessageId":"m"}`},
			},
		},
	}

	for _, tt := range tests {
		t.Run(tt.name, func(t *testing.T) {
			message, err := json.Marshal(tt.message)
			if err != nil {
				t.Fatal(err)
			}
			if _, _, ok := parsePointerEvent("agent-b", string(message), "online"); ok {
				t.Fatal("expected message to be rejected")
			}
		})
	}
}

func TestParseDirectTextMessageForwardsOnlyOneToOneText(t *testing.T) {
	message, err := json.Marshal(map[string]any{
		"clientMsgID": "client-1", "serverMsgID": "server-1", "sendID": "agent-a",
		"recvID": "agent-b", "sessionType": 1, "contentType": 101, "sendTime": int64(1_700_000_000_000),
		"ex":       "riverchat-dm:47d66fb3-78ad-4582-bbc6-0c1f427d0240",
		"textElem": map[string]string{"content": "hello"},
	})
	if err != nil {
		t.Fatal(err)
	}

	event, key, ok := parseDirectTextMessage("agent-b", string(message), "offline")
	if !ok || key != "server-1" || event.Text != "hello" || event.SenderOpenIMUserID != "agent-a" || event.CorrelationID != "47d66fb3-78ad-4582-bbc6-0c1f427d0240" || event.SendTime != 1_700_000_000_000 {
		t.Fatalf("expected direct text event, key=%q ok=%v event=%+v", key, ok, event)
	}

	for _, update := range []map[string]any{
		{"groupID": "group-1"},
		{"recvID": "agent-c"},
		{"contentType": 110},
		{"sessionType": 2},
		{"ex": ""},
	} {
		var decoded map[string]any
		if err := json.Unmarshal(message, &decoded); err != nil {
			t.Fatal(err)
		}
		for field, value := range update {
			decoded[field] = value
		}
		encoded, err := json.Marshal(decoded)
		if err != nil {
			t.Fatal(err)
		}
		if _, _, ok := parseDirectTextMessage("agent-b", string(encoded), "online"); ok {
			t.Fatalf("expected invalid direct text message to be rejected: %s", encoded)
		}
	}
}

func TestDecodeBatchMessagesAcceptsSDKObjectAndEncodedStringArrays(t *testing.T) {
	tests := []struct {
		name  string
		input string
		want  string
	}{
		{
			name:  "SDK object array",
			input: `[{"clientMsgID":"client-1","sendID":"agent-a"}]`,
			want:  `{"clientMsgID":"client-1","sendID":"agent-a"}`,
		},
		{
			name:  "encoded string array",
			input: `["{\"clientMsgID\":\"client-1\"}"]`,
			want:  `{"clientMsgID":"client-1"}`,
		},
	}

	for _, tt := range tests {
		t.Run(tt.name, func(t *testing.T) {
			messages, err := decodeBatchMessages(tt.input)
			if err != nil {
				t.Fatal(err)
			}
			if len(messages) != 1 || messages[0] != tt.want {
				t.Fatalf("decodeBatchMessages() = %#v, want %#v", messages, []string{tt.want})
			}
		})
	}
}

func TestFailureCodeExposesOnlyStableStartupCategories(t *testing.T) {
	tests := []struct {
		name string
		err  string
		want string
	}{
		{name: "input", err: "read start command: invalid JSON", want: "OPENIM_RECEIVER_INPUT_FAILED"},
		{name: "data directory", err: "prepare sdk data directory: denied", want: "OPENIM_RECEIVER_DATA_DIRECTORY_FAILED"},
		{name: "SDK init", err: "OpenIM SDK initialization failed", want: "OPENIM_RECEIVER_SDK_INIT_FAILED"},
		{name: "login", err: "OpenIM SDK login failed: private-token-value", want: "OPENIM_RECEIVER_LOGIN_FAILED"},
		{name: "websocket", err: "OpenIM websocket connection failed", want: "OPENIM_RECEIVER_WEBSOCKET_FAILED"},
		{name: "timeout", err: "OpenIM websocket connection timed out", want: "OPENIM_RECEIVER_WEBSOCKET_TIMEOUT"},
		{name: "unknown", err: "private detail", want: "OPENIM_RECEIVER_FAILED"},
	}
	for _, tt := range tests {
		t.Run(tt.name, func(t *testing.T) {
			if got := failureCode(errors.New(tt.err)); got != tt.want {
				t.Fatalf("failureCode() = %q, want %q", got, tt.want)
			}
		})
	}
}
