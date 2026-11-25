package main

import (
	"bufio"
	"context"
	"encoding/json"
	"errors"
	"time"

	sdk "github.com/openimsdk/openim-sdk-core/v3/pkg/sdk_params_callback"
	"github.com/openimsdk/protocol/constant"
)

func readRecoveryCommands(ctx context.Context, reader *bufio.Reader, out *output, history recoveryHistory, recipient string) {
	scanner := bufio.NewScanner(reader)
	for scanner.Scan() {
		var cmd command
		if json.Unmarshal(scanner.Bytes(), &cmd) != nil || cmd.Type != "recover" || cmd.RequestID == "" || cmd.TimeoutMS <= 0 {
			continue
		}
		lookupCtx, cancel := context.WithTimeout(ctx, time.Duration(cmd.TimeoutMS)*time.Millisecond)
		event, err := findRecoveryMessage(lookupCtx, history, recipient, cmd.SenderOpenIMUserID, cmd.ClientMsgID, cmd.CorrelationID)
		cancel()
		if err != nil {
			_ = out.write(map[string]string{"type": "receiver.recovery", "requestId": cmd.RequestID, "status": "unconfirmed"})
			continue
		}
		_ = out.write(map[string]any{"type": "receiver.recovery", "requestId": cmd.RequestID, "status": "found", "message": event})
	}
}

type recoveryHistory interface {
	GetConversationIDBySessionType(context.Context, string, int) string
	FindMessageList(context.Context, []*sdk.ConversationArgs) (*sdk.FindMessageListCallback, error)
}

// An empty SDK result is unconfirmed: FindMessageList can suppress local read errors.
func findRecoveryMessage(ctx context.Context, history recoveryHistory, recipient, sender, clientID, correlationID string) (*directMessageEvent, error) {
	if recipient == "" || sender == "" || recipient == sender || clientID == "" || correlationID == "" {
		return nil, errors.New("OPENIM_RECOVERY_INVALID_SELECTOR")
	}
	conversationID := history.GetConversationIDBySessionType(ctx, sender, constant.SingleChatType)
	if conversationID == "" {
		return nil, errors.New("OPENIM_RECOVERY_UNCONFIRMED")
	}
	result, err := history.FindMessageList(ctx, []*sdk.ConversationArgs{{
		ConversationID: conversationID, ClientMsgIDList: []string{clientID},
	}})
	if err != nil || result == nil {
		return nil, errors.New("OPENIM_RECOVERY_UNCONFIRMED")
	}
	var found *directMessageEvent
	for _, item := range result.FindResultItems {
		if item == nil || item.ConversationID != conversationID {
			continue
		}
		for _, message := range item.MessageList {
			if message == nil || message.ClientMsgID != clientID {
				continue
			}
			raw, err := json.Marshal(message)
			if err != nil {
				return nil, errors.New("OPENIM_RECOVERY_UNCONFIRMED")
			}
			event, _, ok := parseDirectTextMessage(recipient, string(raw), "offline")
			if !ok || event.SenderOpenIMUserID != sender || event.ClientMsgID != clientID || event.CorrelationID != correlationID || event.ServerMsgID == "" || found != nil {
				return nil, errors.New("OPENIM_RECOVERY_UNCONFIRMED")
			}
			found = &event
		}
	}
	if found == nil {
		return nil, errors.New("OPENIM_RECOVERY_UNCONFIRMED")
	}
	return found, nil
}
