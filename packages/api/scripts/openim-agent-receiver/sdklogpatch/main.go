package main

import (
	"crypto/sha256"
	"encoding/hex"
	"errors"
	"fmt"
	"os"
	"path/filepath"
	"strings"
)

type replacement struct{ old, new string }
type patchSpec struct {
	name, hash   string
	replacements []replacement
}

var patches = []patchSpec{
	{"api.go", "6863219d1a9de1b1adb3a007091aadb27879ce0d3dee126b83c5736d9f9a53f6", []replacement{
		{`log.ZError(ctx, "GetConversation err", err, "conversationsArgs", conversationsArgs)`, `log.ZError(ctx, "OpenIM recovery conversation lookup failed", nil)`},
		{`log.ZError(ctx, "GetMessagesByClientMsgIDs err", err, "conversationID", v.conversation.ConversationID, "msgIDList", v.msgIDList)`, `log.ZError(ctx, "OpenIM recovery message lookup failed", nil)`},
	}},
	{"conversion.go", "204f1df4b9680378d7d81b947df59bb94f4dc0b070eb61129195ed072b8404c6", []replacement{
		{`log.ZWarn(context.Background(), "JsonStringToStruct error", err, "localMessage.AttachedInfo", localMessage.AttachedInfo)`, `log.ZWarn(context.Background(), "OpenIM attached information parsing failed", nil)`},
		{`log.ZWarn(context.Background(), "Parsing data error", err, "messageContent", message.Content)`, `log.ZWarn(context.Background(), "OpenIM message content parsing failed", nil)`},
	}},
}

func patchSource(data []byte, spec patchSpec) ([]byte, error) {
	hash := sha256.Sum256(data)
	if hex.EncodeToString(hash[:]) != spec.hash {
		return nil, errors.New("unexpected SDK source hash")
	}
	text := string(data)
	for _, r := range spec.replacements {
		if strings.Count(text, r.old) != 1 {
			return nil, errors.New("SDK log statement mismatch")
		}
		text = strings.Replace(text, r.old, r.new, 1)
	}
	return []byte(text), nil
}

func run(moduleDir, outputDir string) error {
	if err := os.MkdirAll(outputDir, 0700); err != nil {
		return err
	}
	for _, spec := range patches {
		source := filepath.Join(moduleDir, "internal", "conversation_msg", spec.name)
		data, err := os.ReadFile(source)
		if err != nil {
			return err
		}
		patched, err := patchSource(data, spec)
		if err != nil {
			return fmt.Errorf("%s: %w", spec.name, err)
		}
		target := filepath.Join(outputDir, spec.name)
		if err := os.WriteFile(target, patched, 0600); err != nil {
			return err
		}
	}
	return nil
}

func main() {
	if len(os.Args) != 3 {
		fmt.Fprintln(os.Stderr, "usage: sdklogpatch SDK_MODULE_DIR OUTPUT_DIR")
		os.Exit(2)
	}
	if err := run(os.Args[1], os.Args[2]); err != nil {
		fmt.Fprintln(os.Stderr, "SDK log patch failed:", err)
		os.Exit(1)
	}
}
