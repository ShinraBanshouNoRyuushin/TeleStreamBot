package config

import (
	"encoding/json"
	"fmt"
	"os"
	"path/filepath"
	"strconv"
	"strings"
	"sync"

	"go.uber.org/zap"
)

const userbotRuntimeSettingsFile = "telestreambot.settings.json"

// UserbotRuntimeSettings stores web-editable runtime tuning values.
// Values are persisted to telestreambot.settings.json and override env defaults.
type UserbotRuntimeSettings struct {
	UserbotRateMode          string   `json:"userbot_rate_mode"`
	UserbotAbsoluteInterval  int      `json:"userbot_absolute_interval_ms"`
	UserbotRateRPS           float64  `json:"userbot_rate_rps"`
	UserbotBurst             int      `json:"userbot_burst"`
	UserbotUploadWorkers     int      `json:"userbot_upload_workers"`
	UserbotUploadSessions    int      `json:"userbot_upload_sessions"`
	UserbotUploadThreads     int      `json:"userbot_upload_threads"`
	UserbotUploadConnections int      `json:"userbot_upload_connections"`
	UserbotAllowedChats      string   `json:"userbot_allowed_chats"`
	ChannelMultiUploadMode   string   `json:"channel_multi_upload_mode"`
	WorkerBotTokens          []string `json:"worker_bot_tokens"`
	BotRateRPS               float64  `json:"bot_rate_rps"`
	BotRateBurst             int      `json:"bot_rate_burst"`
	StreamPrefetchChunks     int      `json:"stream_prefetch_chunks"`
	StreamChunkSizeKB        int      `json:"stream_chunk_size_kb"`
	StreamAdaptiveFallback   bool     `json:"stream_adaptive_fallback"`
}

var (
	userbotRuntimeSettingsMu    sync.RWMutex
	userbotRuntimeSettingsCache UserbotRuntimeSettings
)

func runtimeSettingsPath() string {
	return filepath.Clean(userbotRuntimeSettingsFile)
}

func allowedUsersToCSV(users allowedUsers) string {
	if len(users) == 0 {
		return ""
	}
	parts := make([]string, 0, len(users))
	for _, id := range users {
		parts = append(parts, strconv.FormatInt(id, 10))
	}
	return strings.Join(parts, ",")
}

func normalizeAllowedChatsCSV(raw string) string {
	tokens := strings.FieldsFunc(raw, func(r rune) bool {
		switch r {
		case ',', '\n', '\r', '\t', ' ':
			return true
		default:
			return false
		}
	})
	if len(tokens) == 0 {
		return ""
	}
	out := make([]string, 0, len(tokens))
	seen := make(map[string]struct{}, len(tokens))
	for _, token := range tokens {
		t := strings.TrimSpace(token)
		if t == "" {
			continue
		}
		if _, ok := seen[t]; ok {
			continue
		}
		seen[t] = struct{}{}
		out = append(out, t)
	}
	return strings.Join(out, ",")
}

// NormalizeWorkerBotTokens splits, trims, deduplicates, and filters worker bot tokens.
// Any token matching primaryToken is excluded to avoid duplicating the main bot.
func NormalizeWorkerBotTokens(raw []string, primaryToken string) []string {
	primary := strings.TrimSpace(primaryToken)
	out := make([]string, 0, len(raw))
	seen := make(map[string]struct{}, len(raw))

	for _, entry := range raw {
		lines := strings.FieldsFunc(entry, func(r rune) bool {
			return r == '\n' || r == '\r' || r == ',' || r == ';'
		})
		for _, line := range lines {
			tok := strings.TrimSpace(line)
			if tok == "" || strings.HasPrefix(tok, "#") {
				continue
			}
			// Support pasting "MULTI_TOKEN1=12345:ABC..." directly
			if idx := strings.Index(tok, "="); idx > 0 && strings.HasPrefix(strings.ToUpper(strings.TrimSpace(tok[:idx])), "MULTI_TOKEN") {
				tok = strings.TrimSpace(tok[idx+1:])
			}
			tok = strings.Trim(tok, `"'`)
			if tok == "" || tok == primary {
				continue
			}
			if _, ok := seen[tok]; ok {
				continue
			}
			seen[tok] = struct{}{}
			out = append(out, tok)
		}
	}
	return out
}

func normalizeStreamChunkSizeKB(kb int) int {
	switch {
	case kb <= 256 && kb > 0:
		return 256
	case kb <= 512 && kb > 256:
		return 512
	default:
		return 1024
	}
}

func defaultUserbotRuntimeSettingsFromConfig() UserbotRuntimeSettings {
	tokens := make([]string, len(ValueOf.MultiTokens))
	copy(tokens, ValueOf.MultiTokens)
	return UserbotRuntimeSettings{
		UserbotRateMode:          strings.ToLower(strings.TrimSpace(ValueOf.UserbotRateMode)),
		UserbotAbsoluteInterval:  ValueOf.UserbotAbsoluteInterval,
		UserbotRateRPS:           ValueOf.UserbotRateRPS,
		UserbotBurst:             ValueOf.UserbotBurst,
		UserbotUploadWorkers:     ValueOf.UserbotUploadWorkers,
		UserbotUploadSessions:    ValueOf.UserbotUploadSessions,
		UserbotUploadThreads:     ValueOf.UserbotUploadThreads,
		UserbotUploadConnections: ValueOf.UserbotUploadConnections,
		UserbotAllowedChats:      allowedUsersToCSV(ValueOf.UserbotAllowed),
		ChannelMultiUploadMode:   "queue",
		WorkerBotTokens:          NormalizeWorkerBotTokens(tokens, ValueOf.BotToken),
		BotRateRPS:               ValueOf.BotRateRPS,
		BotRateBurst:             ValueOf.BotRateBurst,
		StreamPrefetchChunks:     ValueOf.StreamPrefetchChunks,
		StreamChunkSizeKB:        ValueOf.StreamChunkSizeKB,
		StreamAdaptiveFallback:   ValueOf.StreamAdaptiveFallback,
	}
}

func normalizeRuntimeSettings(in UserbotRuntimeSettings) UserbotRuntimeSettings {
	out := in
	out.UserbotRateMode = strings.ToLower(strings.TrimSpace(out.UserbotRateMode))
	if out.UserbotRateMode != "absolute" {
		out.UserbotRateMode = "rps"
	}

	if out.UserbotAbsoluteInterval < 0 {
		out.UserbotAbsoluteInterval = 0
	}
	if out.UserbotBurst < 0 {
		out.UserbotBurst = 0
	}
	if out.UserbotUploadWorkers < 0 {
		out.UserbotUploadWorkers = 0
	}
	if out.UserbotUploadSessions < 0 {
		out.UserbotUploadSessions = 0
	}
	if out.UserbotUploadThreads < 0 {
		out.UserbotUploadThreads = 0
	}
	if out.UserbotUploadConnections < 0 {
		out.UserbotUploadConnections = 0
	}

	if out.UserbotUploadWorkers > 128 {
		out.UserbotUploadWorkers = 128
	}
	if out.UserbotUploadThreads > 128 {
		out.UserbotUploadThreads = 128
	}
	if out.UserbotUploadSessions > 24 {
		out.UserbotUploadSessions = 24
	}
	if out.UserbotUploadConnections > 24 {
		out.UserbotUploadConnections = 24
	}

	out.UserbotAllowedChats = normalizeAllowedChatsCSV(out.UserbotAllowedChats)

	mode := strings.ToLower(strings.TrimSpace(out.ChannelMultiUploadMode))
	switch mode {
	case "parallel2", "parallel-2", "dual", "simultaneous":
		out.ChannelMultiUploadMode = "parallel2"
	default:
		out.ChannelMultiUploadMode = "queue"
	}

	out.WorkerBotTokens = NormalizeWorkerBotTokens(out.WorkerBotTokens, ValueOf.BotToken)
	if out.BotRateRPS < 0 {
		out.BotRateRPS = 0
	}
	if out.BotRateRPS > 200 {
		out.BotRateRPS = 200
	}
	if out.BotRateBurst < 1 {
		out.BotRateBurst = 1
	}
	if out.BotRateBurst > 200 {
		out.BotRateBurst = 200
	}
	if out.StreamPrefetchChunks < 1 {
		out.StreamPrefetchChunks = 1
	}
	if out.StreamPrefetchChunks > 16 {
		out.StreamPrefetchChunks = 16
	}
	out.StreamChunkSizeKB = normalizeStreamChunkSizeKB(out.StreamChunkSizeKB)

	return out
}

func applyRuntimeSettingsToConfig(settings UserbotRuntimeSettings) error {
	settings = normalizeRuntimeSettings(settings)

	parsedAllowed := allowedUsers{}
	if err := parsedAllowed.Decode(settings.UserbotAllowedChats); err != nil {
		return fmt.Errorf("invalid USERBOT_ALLOWED_CHATS: %w", err)
	}

	ValueOf.UserbotRateMode = settings.UserbotRateMode
	ValueOf.UserbotAbsoluteInterval = settings.UserbotAbsoluteInterval
	ValueOf.UserbotRateRPS = settings.UserbotRateRPS
	ValueOf.UserbotBurst = settings.UserbotBurst
	ValueOf.UserbotUploadWorkers = settings.UserbotUploadWorkers
	ValueOf.UserbotUploadSessions = settings.UserbotUploadSessions
	ValueOf.UserbotUploadThreads = settings.UserbotUploadThreads
	ValueOf.UserbotUploadConnections = settings.UserbotUploadConnections
	ValueOf.UserbotAllowed = parsedAllowed
	ValueOf.MultiTokens = append([]string(nil), settings.WorkerBotTokens...)
	ValueOf.BotRateRPS = settings.BotRateRPS
	ValueOf.BotRateBurst = settings.BotRateBurst
	ValueOf.StreamPrefetchChunks = settings.StreamPrefetchChunks
	ValueOf.StreamChunkSizeKB = settings.StreamChunkSizeKB
	ValueOf.StreamAdaptiveFallback = settings.StreamAdaptiveFallback
	return nil
}

func loadRuntimeSettingsFile() (UserbotRuntimeSettings, map[string]json.RawMessage, error) {
	path := runtimeSettingsPath()
	data, err := os.ReadFile(path)
	if err != nil {
		return UserbotRuntimeSettings{}, nil, err
	}
	settings := UserbotRuntimeSettings{}
	if err := json.Unmarshal(data, &settings); err != nil {
		return UserbotRuntimeSettings{}, nil, err
	}
	rawFields := make(map[string]json.RawMessage)
	_ = json.Unmarshal(data, &rawFields)
	return settings, rawFields, nil
}

func saveRuntimeSettingsFile(settings UserbotRuntimeSettings) error {
	settings = normalizeRuntimeSettings(settings)
	data, err := json.MarshalIndent(settings, "", "  ")
	if err != nil {
		return err
	}
	data = append(data, '\n')
	return os.WriteFile(runtimeSettingsPath(), data, 0644)
}

func bootstrapUserbotRuntimeSettings(log *zap.Logger) {
	userbotRuntimeSettingsMu.Lock()
	defer userbotRuntimeSettingsMu.Unlock()

	settings := defaultUserbotRuntimeSettingsFromConfig()
	fromFile, rawFields, err := loadRuntimeSettingsFile()
	if err == nil {
		// File values override env-derived defaults when present in JSON.
		if strings.TrimSpace(fromFile.UserbotRateMode) != "" {
			settings.UserbotRateMode = fromFile.UserbotRateMode
		}
		settings.UserbotAbsoluteInterval = fromFile.UserbotAbsoluteInterval
		settings.UserbotRateRPS = fromFile.UserbotRateRPS
		settings.UserbotBurst = fromFile.UserbotBurst
		settings.UserbotUploadWorkers = fromFile.UserbotUploadWorkers
		settings.UserbotUploadSessions = fromFile.UserbotUploadSessions
		settings.UserbotUploadThreads = fromFile.UserbotUploadThreads
		settings.UserbotUploadConnections = fromFile.UserbotUploadConnections
		settings.UserbotAllowedChats = fromFile.UserbotAllowedChats
		if strings.TrimSpace(fromFile.ChannelMultiUploadMode) != "" {
			settings.ChannelMultiUploadMode = fromFile.ChannelMultiUploadMode
		}
		if _, ok := rawFields["worker_bot_tokens"]; ok {
			merged := append([]string{}, fromFile.WorkerBotTokens...)
			merged = append(merged, settings.WorkerBotTokens...)
			settings.WorkerBotTokens = NormalizeWorkerBotTokens(merged, ValueOf.BotToken)
		}
		if _, ok := rawFields["bot_rate_rps"]; ok {
			settings.BotRateRPS = fromFile.BotRateRPS
		}
		if _, ok := rawFields["bot_rate_burst"]; ok {
			settings.BotRateBurst = fromFile.BotRateBurst
		}
		if _, ok := rawFields["stream_prefetch_chunks"]; ok {
			settings.StreamPrefetchChunks = fromFile.StreamPrefetchChunks
		}
		if _, ok := rawFields["stream_chunk_size_kb"]; ok {
			settings.StreamChunkSizeKB = fromFile.StreamChunkSizeKB
		}
		if _, ok := rawFields["stream_adaptive_fallback"]; ok {
			settings.StreamAdaptiveFallback = fromFile.StreamAdaptiveFallback
		}
	} else if !os.IsNotExist(err) {
		log.Warn("Failed to load runtime settings file; using env/default values", zap.String("path", runtimeSettingsPath()), zap.Error(err))
	}

	settings = normalizeRuntimeSettings(settings)
	if err := applyRuntimeSettingsToConfig(settings); err != nil {
		log.Warn("Failed to apply runtime settings from file; falling back to env/default values", zap.Error(err))
		settings = normalizeRuntimeSettings(defaultUserbotRuntimeSettingsFromConfig())
		_ = applyRuntimeSettingsToConfig(settings)
	}

	userbotRuntimeSettingsCache = settings
}

// GetUserbotRuntimeSettings returns the currently active runtime settings.
func GetUserbotRuntimeSettings() UserbotRuntimeSettings {
	userbotRuntimeSettingsMu.RLock()
	defer userbotRuntimeSettingsMu.RUnlock()
	out := userbotRuntimeSettingsCache
	out.WorkerBotTokens = append([]string(nil), userbotRuntimeSettingsCache.WorkerBotTokens...)
	return out
}

// SetUserbotRuntimeSettings validates, applies and persists runtime settings.
func SetUserbotRuntimeSettings(next UserbotRuntimeSettings) (UserbotRuntimeSettings, error) {
	userbotRuntimeSettingsMu.Lock()
	defer userbotRuntimeSettingsMu.Unlock()

	next = normalizeRuntimeSettings(next)
	if err := applyRuntimeSettingsToConfig(next); err != nil {
		return UserbotRuntimeSettings{}, err
	}
	if err := saveRuntimeSettingsFile(next); err != nil {
		return UserbotRuntimeSettings{}, err
	}
	userbotRuntimeSettingsCache = next
	out := userbotRuntimeSettingsCache
	out.WorkerBotTokens = append([]string(nil), userbotRuntimeSettingsCache.WorkerBotTokens...)
	return out, nil
}
