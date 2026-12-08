package config

import (
	"os"
	"path/filepath"
	"reflect"
	"testing"

	"go.uber.org/zap"
)

func TestNormalizeWorkerBotTokens(t *testing.T) {
	in := []string{
		"  111:AAA  \n# comment\nMULTI_TOKEN1=222:BBB,333:CCC;222:BBB",
		"999:PRIMARY",
		"\"444:DDD\"",
	}
	got := NormalizeWorkerBotTokens(in, "999:PRIMARY")
	want := []string{"111:AAA", "222:BBB", "333:CCC", "444:DDD"}
	if !reflect.DeepEqual(got, want) {
		t.Fatalf("NormalizeWorkerBotTokens() = %v, want %v", got, want)
	}
}

func TestNormalizeRuntimeSettingsAndBackwardCompat(t *testing.T) {
	tmp := t.TempDir()
	origWD, _ := os.Getwd()
	if err := os.Chdir(tmp); err != nil {
		t.Fatal(err)
	}
	defer func() { _ = os.Chdir(origWD) }()

	// Simulate an older telestreambot.settings.json without the new fields.
	oldJSON := `{"userbot_rate_mode":"rps","userbot_rate_rps":1.0,"userbot_burst":2,"channel_multi_upload_mode":"queue"}`
	if err := os.WriteFile(filepath.Join(tmp, userbotRuntimeSettingsFile), []byte(oldJSON), 0644); err != nil {
		t.Fatal(err)
	}

	ValueOf.BotToken = "999:MAIN"
	ValueOf.BotRateRPS = 10
	ValueOf.BotRateBurst = 10
	ValueOf.StreamPrefetchChunks = 4
	ValueOf.StreamChunkSizeKB = 1024
	ValueOf.StreamAdaptiveFallback = true
	ValueOf.MultiTokens = nil

	bootstrapUserbotRuntimeSettings(zap.NewNop())
	got := GetUserbotRuntimeSettings()
	if got.BotRateRPS != 10 || got.BotRateBurst != 10 || got.StreamPrefetchChunks != 4 || got.StreamChunkSizeKB != 1024 || !got.StreamAdaptiveFallback {
		t.Fatalf("backward-compat defaults broken: %+v", got)
	}

	// Save updated settings with worker tokens and custom RPS.
	got.WorkerBotTokens = []string{"111:AAA", "222:BBB", "999:MAIN"}
	got.BotRateRPS = 25.5
	got.BotRateBurst = 30
	got.StreamPrefetchChunks = 8
	got.StreamChunkSizeKB = 512
	got.StreamAdaptiveFallback = false

	saved, err := SetUserbotRuntimeSettings(got)
	if err != nil {
		t.Fatalf("SetUserbotRuntimeSettings failed: %v", err)
	}
	if !reflect.DeepEqual(saved.WorkerBotTokens, []string{"111:AAA", "222:BBB"}) {
		t.Fatalf("unexpected saved tokens: %v", saved.WorkerBotTokens)
	}
	if saved.BotRateRPS != 25.5 || saved.StreamChunkSizeKB != 512 || saved.StreamPrefetchChunks != 8 || saved.StreamAdaptiveFallback {
		t.Fatalf("unexpected saved settings: %+v", saved)
	}
}
