package main

import (
	"crypto/sha256"
	"encoding/hex"
	"os"
	"path/filepath"
	"strings"
	"testing"
)

func TestPatchSourceRemovesSensitiveFieldsAndRetainsDiagnostic(t *testing.T) {
	source := `log.ZError(ctx, "GetConversation err", err, "conversationsArgs", conversationsArgs)`
	hash := sha256.Sum256([]byte(source))
	spec := patchSpec{name: "api.go", hash: hex.EncodeToString(hash[:]), replacements: patches[0].replacements[:1]}
	result, err := patchSource([]byte(source), spec)
	if err != nil {
		t.Fatal(err)
	}
	if strings.Contains(string(result), "conversationsArgs") || strings.Contains(string(result), " err,") || !strings.Contains(string(result), "OpenIM recovery conversation lookup failed") {
		t.Fatal("unsafe or missing diagnostic")
	}
}

func TestPinnedSDKSource(t *testing.T) {
	moduleDir := os.Getenv("OPENIM_SDK_SOURCE")
	if moduleDir == "" {
		t.Skip("OPENIM_SDK_SOURCE not set")
	}
	for _, spec := range patches {
		source, err := os.ReadFile(filepath.Join(moduleDir, "internal", "conversation_msg", spec.name))
		if err != nil {
			t.Fatal(err)
		}
		patched, err := patchSource(source, spec)
		if err != nil {
			t.Fatal(err)
		}
		for _, replacement := range spec.replacements {
			if strings.Contains(string(patched), replacement.old) || strings.Count(string(patched), replacement.new) != 1 {
				t.Fatal("unsafe diagnostic or missing sanitized diagnostic")
			}
		}
	}
}

func TestPatchSourceRejectsUnexpectedSDK(t *testing.T) {
	if _, err := patchSource([]byte("changed SDK"), patches[0]); err == nil {
		t.Fatal("modified SDK must fail closed")
	}
}

func TestPatchSourceRejectsMissingStatement(t *testing.T) {
	source := "unexpected log"
	hash := sha256.Sum256([]byte(source))
	spec := patchSpec{name: "api.go", hash: hex.EncodeToString(hash[:]), replacements: patches[0].replacements}
	if _, err := patchSource([]byte(source), spec); err == nil {
		t.Fatal("missing statement must fail closed")
	}
}
