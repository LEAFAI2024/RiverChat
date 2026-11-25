package main

import (
	"bufio"
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"os"
	"os/signal"
	"path/filepath"
	"runtime"
	"strings"
	"sync"
	"syscall"
	"time"

	"github.com/openimsdk/openim-sdk-core/v3/open_im_sdk"
	"github.com/openimsdk/openim-sdk-core/v3/open_im_sdk_callback"
	"github.com/openimsdk/openim-sdk-core/v3/sdk_struct"
	"github.com/openimsdk/protocol/constant"
)

const pointerContentType = 110

type command struct {
	Type               string `json:"type"`
	UserID             string `json:"userID"`
	Token              string `json:"token"`
	APIAddr            string `json:"apiAddr"`
	WSAddr             string `json:"wsAddr"`
	DataDir            string `json:"dataDir"`
	RequestID          string `json:"requestId"`
	SenderOpenIMUserID string `json:"senderOpenIMUserId"`
	ClientMsgID        string `json:"clientMsgID"`
	CorrelationID      string `json:"correlationId"`
	TimeoutMS          int64  `json:"timeoutMs"`
}

type pointer struct {
	SchemaVersion     int    `json:"schemaVersion"`
	HubConversationID string `json:"hubConversationId"`
	HubMessageID      string `json:"hubMessageId"`
}

type event struct {
	Type         string  `json:"type"`
	Delivery     string  `json:"delivery"`
	OpenIMUserID string  `json:"openIMUserId"`
	ClientMsgID  string  `json:"clientMsgID"`
	ServerMsgID  string  `json:"serverMsgID"`
	Pointer      pointer `json:"pointer"`
}

type directMessageEvent struct {
	Type               string `json:"type"`
	Delivery           string `json:"delivery"`
	OpenIMUserID       string `json:"openIMUserId"`
	SenderOpenIMUserID string `json:"senderOpenIMUserId"`
	ClientMsgID        string `json:"clientMsgID"`
	CorrelationID      string `json:"correlationId"`
	ServerMsgID        string `json:"serverMsgID"`
	SendTime           int64  `json:"sendTime"`
	Text               string `json:"text"`
}

type output struct {
	mu sync.Mutex
	w  *bufio.Writer
}

func (o *output) write(value any) error {
	o.mu.Lock()
	defer o.mu.Unlock()
	if err := json.NewEncoder(o.w).Encode(value); err != nil {
		return err
	}
	return o.w.Flush()
}

func (o *output) stage(name string) error {
	return o.write(map[string]string{"type": "receiver.stage", "stage": name})
}

type connListener struct {
	out       *output
	connected chan error
	once      *sync.Once
}

func (l connListener) signalConnected(err error) {
	l.once.Do(func() { l.connected <- err })
}

func (l connListener) OnConnecting() { _ = l.out.write(map[string]string{"type": "openim.connecting"}) }
func (l connListener) OnConnectSuccess() {
	_ = l.out.write(map[string]string{"type": "openim.connected"})
	l.signalConnected(nil)
}
func (l connListener) OnConnectFailed(code int32, _ string) {
	_ = l.out.write(map[string]any{"type": "openim.connect_failed", "code": code})
	l.signalConnected(errors.New("OpenIM connection failed"))
}
func (l connListener) OnKickedOffline() {
	_ = l.out.write(map[string]string{"type": "openim.kicked_offline"})
}
func (l connListener) OnUserTokenExpired() {
	_ = l.out.write(map[string]string{"type": "openim.token_expired"})
}
func (l connListener) OnUserTokenInvalid(_ string) {
	_ = l.out.write(map[string]string{"type": "openim.token_invalid"})
}

type messageListener struct {
	userID string
	out    *output
	seen   sync.Map
}

func (l *messageListener) OnRecvNewMessage(raw string)        { l.accept(raw, "online") }
func (l *messageListener) OnRecvOfflineNewMessage(raw string) { l.accept(raw, "offline") }
func (l *messageListener) OnRecvC2CReadReceipt(string)        {}
func (l *messageListener) OnNewRecvMessageRevoked(string)     {}
func (l *messageListener) OnMsgDeleted(string)                {}

func (l *messageListener) OnRecvOnlineOnlyMessage(string)                {}
func (l *messageListener) OnRecvMessageExtensionsAdded(string, string)   {}
func (l *messageListener) OnRecvMessageExtensionsChanged(string, string) {}
func (l *messageListener) OnRecvMessageExtensionsDeleted(string, string) {}
func (l *messageListener) OnRecvGroupReadReceipt(string)                 {}

type batchListener struct{ messages *messageListener }

func (l batchListener) OnRecvNewMessages(raw string)        { l.messages.acceptBatch(raw, "online") }
func (l batchListener) OnRecvOfflineNewMessages(raw string) { l.messages.acceptBatch(raw, "offline") }

type conversationListener struct{ out *output }

func (l conversationListener) OnSyncServerStart(bool) {
	_ = l.out.write(map[string]string{"type": "openim.sync_started"})
}
func (l conversationListener) OnSyncServerFinish(bool) {
	_ = l.out.write(map[string]string{"type": "openim.sync_finished"})
}
func (l conversationListener) OnSyncServerProgress(int) {}
func (l conversationListener) OnSyncServerFailed(bool) {
	_ = l.out.write(map[string]string{"type": "openim.sync_failed"})
}
func (l conversationListener) OnNewConversation(string)                    {}
func (l conversationListener) OnConversationChanged(string)                {}
func (l conversationListener) OnTotalUnreadMessageCountChanged(int32)      {}
func (l conversationListener) OnConversationUserInputStatusChanged(string) {}

func (l *messageListener) acceptBatch(raw, delivery string) {
	messages, err := decodeBatchMessages(raw)
	if err != nil {
		_ = l.out.write(map[string]string{"type": "openim.invalid_batch"})
		return
	}
	for _, message := range messages {
		l.accept(message, delivery)
	}
}

func decodeBatchMessages(raw string) ([]string, error) {
	var values []json.RawMessage
	if err := json.Unmarshal([]byte(raw), &values); err != nil {
		return nil, err
	}
	messages := make([]string, 0, len(values))
	for _, value := range values {
		var encoded string
		if err := json.Unmarshal(value, &encoded); err == nil {
			messages = append(messages, encoded)
			continue
		}
		messages = append(messages, string(value))
	}
	return messages, nil
}

func (l *messageListener) accept(raw, delivery string) {
	if message, key, ok := parseDirectTextMessage(l.userID, raw, delivery); ok {
		if _, loaded := l.seen.LoadOrStore("dm:"+key, struct{}{}); !loaded {
			if err := l.out.write(message); err != nil {
				l.seen.Delete("dm:" + key)
			}
		}
	}
	ev, key, ok := parsePointerEvent(l.userID, raw, delivery)
	if !ok {
		return
	}
	if _, loaded := l.seen.LoadOrStore(key, struct{}{}); loaded {
		return
	}
	if err := l.out.write(ev); err != nil {
		l.seen.Delete(key)
	}
}

func parseDirectTextMessage(userID, raw, delivery string) (directMessageEvent, string, bool) {
	var message sdk_struct.MsgStruct
	if err := json.Unmarshal([]byte(raw), &message); err != nil ||
		message.ContentType != 101 || message.SessionType != 1 || message.GroupID != "" ||
		message.SendID == "" || message.SendID == userID || message.RecvID != userID ||
		message.TextElem == nil || strings.TrimSpace(message.TextElem.Content) == "" ||
		!strings.HasPrefix(message.Ex, "riverchat-dm:") || len(strings.TrimPrefix(message.Ex, "riverchat-dm:")) != 36 ||
		len(message.TextElem.Content) > 4096 || message.SendTime <= 0 ||
		(delivery != "online" && delivery != "offline") {
		return directMessageEvent{}, "", false
	}
	key := message.ServerMsgID
	if key == "" {
		key = message.ClientMsgID
	}
	if key == "" {
		return directMessageEvent{}, "", false
	}
	return directMessageEvent{
		Type: "openim.direct_message.received", Delivery: delivery, OpenIMUserID: userID,
		SenderOpenIMUserID: message.SendID, ClientMsgID: message.ClientMsgID,
		CorrelationID: strings.TrimPrefix(message.Ex, "riverchat-dm:"),
		ServerMsgID:   message.ServerMsgID, SendTime: message.SendTime,
		Text: message.TextElem.Content,
	}, key, true
}

func parsePointerEvent(userID, raw, delivery string) (event, string, bool) {
	var message sdk_struct.MsgStruct
	if err := json.Unmarshal([]byte(raw), &message); err != nil ||
		message.ContentType != pointerContentType ||
		message.CustomElem == nil || message.SendID == userID ||
		message.RecvID != userID || message.GroupID != "" {
		return event{}, "", false
	}
	var p pointer
	if err := json.Unmarshal([]byte(message.CustomElem.Data), &p); err != nil ||
		p.SchemaVersion != 2 || strings.TrimSpace(p.HubMessageID) == "" ||
		strings.TrimSpace(p.HubConversationID) == "" {
		return event{}, "", false
	}
	key := message.ServerMsgID
	if key == "" {
		key = message.ClientMsgID
	}
	if key == "" {
		return event{}, "", false
	}
	return event{
		Type: "openim.pointer.received", Delivery: delivery, OpenIMUserID: userID,
		ClientMsgID: message.ClientMsgID, ServerMsgID: message.ServerMsgID, Pointer: p,
	}, key, true
}

func readStart(reader *bufio.Reader) (command, error) {
	line, err := reader.ReadBytes('\n')
	if err != nil {
		return command{}, err
	}
	var cmd command
	if err := json.Unmarshal(line, &cmd); err != nil {
		return command{}, err
	}
	if cmd.Type != "start" || cmd.UserID == "" || cmd.Token == "" || cmd.APIAddr == "" ||
		cmd.WSAddr == "" || cmd.DataDir == "" {
		return command{}, errors.New("invalid start command")
	}
	return cmd, nil
}

func bridgeContext(parent context.Context, sdkContext context.Context) (context.Context, func()) {
	ctx, cancel := context.WithCancel(sdkContext)
	stop := context.AfterFunc(parent, cancel)
	return ctx, func() {
		stop()
		cancel()
	}
}

func run(ctx context.Context, stdin io.Reader, stdout io.Writer) error {
	out := &output{w: bufio.NewWriter(stdout)}
	if err := out.stage("awaiting_start_command"); err != nil {
		return err
	}
	reader := bufio.NewReader(stdin)
	cmd, err := readStart(reader)
	if err != nil {
		return fmt.Errorf("read start command: %w", err)
	}
	if err := out.stage("preparing_data_directory"); err != nil {
		return err
	}
	if err := os.MkdirAll(filepath.Clean(cmd.DataDir), 0o700); err != nil {
		return fmt.Errorf("prepare sdk data directory: %w", err)
	}
	if err := out.stage("initializing_sdk"); err != nil {
		return err
	}
	sdk := open_im_sdk.NewLoginMgr()
	config := sdk_struct.IMConfig{
		// Hub issues these server-side Agent sessions for OpenIM's Linux platform.
		SystemType: runtime.GOOS, PlatformID: int32(constant.LinuxPlatformID), ApiAddr: cmd.APIAddr,
		WsAddr: cmd.WSAddr, DataDir: cmd.DataDir, LogLevel: 2, IsLogStandardOutput: false,
		LogFilePath: filepath.Join(cmd.DataDir, "openim-sdk.log"), IsExternalExtensions: true,
	}
	connectResult := make(chan error, 1)
	if !sdk.InitSDK(config, connListener{out: out, connected: connectResult, once: &sync.Once{}}) {
		return errors.New("OpenIM SDK initialization failed")
	}
	defer sdk.UnInitSDK()
	sdkContext, releaseSDKContext := bridgeContext(ctx, sdk.Context())
	defer releaseSDKContext()
	messages := &messageListener{userID: cmd.UserID, out: out}
	sdk.SetAdvancedMsgListener(messages)
	sdk.SetBatchMsgListener(batchListener{messages: messages})
	sdk.SetConversationListener(conversationListener{out: out})
	if err := out.stage("logging_in"); err != nil {
		return err
	}
	if err := sdk.Login(sdkContext, cmd.UserID, cmd.Token); err != nil {
		return fmt.Errorf("OpenIM SDK login failed: %w", err)
	}
	if err := out.stage("waiting_for_websocket"); err != nil {
		return err
	}
	connectTimer := time.NewTimer(30 * time.Second)
	defer connectTimer.Stop()
	select {
	case err := <-connectResult:
		if err != nil {
			return errors.New("OpenIM websocket connection failed")
		}
	case <-sdkContext.Done():
		return sdkContext.Err()
	case <-connectTimer.C:
		return errors.New("OpenIM websocket connection timed out")
	}
	if err := out.stage("reporting_ready"); err != nil {
		return err
	}
	if err := out.write(map[string]string{"type": "receiver.ready", "userId": cmd.UserID}); err != nil {
		return err
	}
	go readRecoveryCommands(sdkContext, reader, out, sdk.Conversation(), cmd.UserID)
	<-sdkContext.Done()
	logoutCtx, cancel := context.WithTimeout(sdk.Context(), 10*time.Second)
	defer cancel()
	if err := sdk.Logout(logoutCtx); err != nil {
		return fmt.Errorf("OpenIM SDK logout failed: %w", err)
	}
	return nil
}

func failureCode(err error) string {
	message := err.Error()
	switch {
	case strings.Contains(message, "read start command"):
		return "OPENIM_RECEIVER_INPUT_FAILED"
	case strings.Contains(message, "prepare sdk data directory"):
		return "OPENIM_RECEIVER_DATA_DIRECTORY_FAILED"
	case strings.Contains(message, "OpenIM SDK initialization failed"):
		return "OPENIM_RECEIVER_SDK_INIT_FAILED"
	case strings.Contains(message, "OpenIM SDK login failed"):
		return "OPENIM_RECEIVER_LOGIN_FAILED"
	case strings.Contains(message, "OpenIM websocket connection failed"):
		return "OPENIM_RECEIVER_WEBSOCKET_FAILED"
	case strings.Contains(message, "OpenIM websocket connection timed out"):
		return "OPENIM_RECEIVER_WEBSOCKET_TIMEOUT"
	case strings.Contains(message, "OpenIM SDK logout failed"):
		return "OPENIM_RECEIVER_LOGOUT_FAILED"
	default:
		return "OPENIM_RECEIVER_FAILED"
	}
}

func main() {
	ctx, cancel := signal.NotifyContext(context.Background(), os.Interrupt, syscall.SIGTERM)
	defer cancel()
	protocol := os.NewFile(3, "openim-agent-protocol")
	if protocol == nil {
		fmt.Fprintln(os.Stderr, "openim receiver stopped: OPENIM_RECEIVER_PROTOCOL_PIPE_MISSING")
		os.Exit(1)
	}
	defer protocol.Close()
	if err := run(ctx, os.Stdin, protocol); err != nil {
		_ = json.NewEncoder(protocol).Encode(map[string]string{
			"type": "receiver.failed", "code": failureCode(err),
		})
		os.Exit(1)
	}
}

var _ open_im_sdk_callback.OnConnListener = connListener{}
var _ open_im_sdk_callback.OnAdvancedMsgListener = (*messageListener)(nil)
var _ open_im_sdk_callback.OnBatchMsgListener = batchListener{}
