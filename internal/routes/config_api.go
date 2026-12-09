package routes

import (
	"Eien/TeleStreamBot/config"
	"Eien/TeleStreamBot/internal/bot"
	"Eien/TeleStreamBot/internal/userbot"
	"Eien/TeleStreamBot/internal/utils"
	"errors"
	"net/http"
	"strconv"
	"strings"

	"github.com/gin-gonic/gin"
	"github.com/gotd/td/tg"
)

func (e *allRoutes) LoadConfigAPI(r *Route) {
	log := e.log.Named("ConfigAPI")
	defer log.Info("Loaded config API routes")

	// Playback config endpoint
	r.Engine.GET("/api/config/playback", apiGetPlaybackConfig)
	r.Engine.GET("/api/config/userbot-settings", apiGetUserbotSettings)
	r.Engine.PUT("/api/config/userbot-settings", apiUpdateUserbotSettings)
	r.Engine.POST("/api/config/userbot-allowed-chats/resolve", apiResolveUserbotAllowedChats)
}

// apiGetPlaybackConfig returns the current playback configuration
func apiGetPlaybackConfig(ctx *gin.Context) {
	// Check if FFmpeg is available for transcoding
	transcodeAvailable := isFFmpegAvailable()

	ctx.JSON(http.StatusOK, gin.H{
		"mode":               config.ValueOf.WebPlayback,
		"transcodeAvailable": transcodeAvailable,
		"modes": gin.H{
			"auto":      0,
			"native":    1,
			"transcode": 2,
			"wasm":      3,
		},
	})
}

// isFFmpegAvailable checks if FFmpeg is installed and accessible
func isFFmpegAvailable() bool {
	return utils.IsFFmpegAvailable()
}

type allowedChatResolveRequest struct {
	Value string `json:"value"`
}

type allowedChatResolveResult struct {
	Input    string `json:"input"`
	ChatID   int64  `json:"chat_id,omitempty"`
	Name     string `json:"name,omitempty"`
	Username string `json:"username,omitempty"`
	Kind     string `json:"kind,omitempty"`
	Error    string `json:"error,omitempty"`
}

func apiGetUserbotSettings(ctx *gin.Context) {
	svc := userbot.Get()
	workers := bot.GetWorkerStatus()
	ctx.JSON(http.StatusOK, gin.H{
		"settings":               config.GetUserbotRuntimeSettings(),
		"username_resolve_ready": svc != nil && svc.Enabled(),
		"workers":                workers,
		"worker_count":           len(workers),
	})
}

func apiUpdateUserbotSettings(ctx *gin.Context) {
	var payload config.UserbotRuntimeSettings
	if err := ctx.BindJSON(&payload); err != nil {
		ctx.JSON(http.StatusBadRequest, gin.H{"error": err.Error()})
		return
	}

	previous := config.GetUserbotRuntimeSettings()
	resolvedCSV, resolvedItems, resolveErr := resolveAllowedChatCSV(payload.UserbotAllowedChats)
	if resolveErr != nil {
		ctx.JSON(http.StatusBadRequest, gin.H{
			"error":            resolveErr.Error(),
			"resolved_preview": resolvedItems,
		})
		return
	}
	payload.UserbotAllowedChats = resolvedCSV

	updated, err := config.SetUserbotRuntimeSettings(payload)
	if err != nil {
		ctx.JSON(http.StatusBadRequest, gin.H{"error": err.Error()})
		return
	}

	if svc := userbot.Get(); svc != nil {
		svc.ReloadRuntimeSettings()
	}

	// Apply live bot/stream RPS limiter and hot-reload worker bots without restart.
	bot.UpdateBotRateLimit(updated.BotRateRPS, updated.BotRateBurst)
	workerSync := bot.SyncWorkerTokens(updated.WorkerBotTokens)
	workers := bot.GetWorkerStatus()

	restartRequired := strings.TrimSpace(previous.UserbotAllowedChats) != strings.TrimSpace(updated.UserbotAllowedChats)
	ctx.JSON(http.StatusOK, gin.H{
		"ok":                         true,
		"settings":                   updated,
		"workers":                    workers,
		"worker_count":               len(workers),
		"worker_sync":                workerSync,
		"resolved_allowed_chats":     resolvedItems,
		"restart_required":           restartRequired,
		"restart_required_for_field": "USERBOT_ALLOWED_CHATS",
	})
}

func apiResolveUserbotAllowedChats(ctx *gin.Context) {
	var payload allowedChatResolveRequest
	if err := ctx.BindJSON(&payload); err != nil {
		ctx.JSON(http.StatusBadRequest, gin.H{"error": err.Error()})
		return
	}

	resolvedCSV, items, err := resolveAllowedChatCSV(payload.Value)
	if err != nil {
		ctx.JSON(http.StatusBadRequest, gin.H{
			"error":      err.Error(),
			"items":      items,
			"normalized": resolvedCSV,
		})
		return
	}

	ctx.JSON(http.StatusOK, gin.H{
		"ok":               true,
		"items":            items,
		"normalized":       resolvedCSV,
		"restart_required": true,
		"restart_note":     "USERBOT_ALLOWED_CHATS is applied on next restart.",
	})
}

func splitAllowedChatTokens(raw string) []string {
	tokens := strings.FieldsFunc(raw, func(r rune) bool {
		switch r {
		case ',', '\n', '\r', '\t', ' ':
			return true
		default:
			return false
		}
	})
	out := make([]string, 0, len(tokens))
	for _, token := range tokens {
		t := strings.TrimSpace(token)
		if t == "" {
			continue
		}
		out = append(out, t)
	}
	return out
}

func normalizeChatIDForLookup(id int64) int64 {
	if id < 0 {
		id = -id
	}
	s := strconv.FormatInt(id, 10)
	if strings.HasPrefix(s, "100") && len(s) > 3 {
		if v, err := strconv.ParseInt(s[3:], 10, 64); err == nil {
			return v
		}
	}
	return id
}

func channelIDWithPrefix(id int64) int64 {
	if id < 0 {
		id = -id
	}
	s := strconv.FormatInt(id, 10)
	if strings.HasPrefix(s, "100") {
		if v, err := strconv.ParseInt("-"+s, 10, 64); err == nil {
			return v
		}
	}
	if v, err := strconv.ParseInt("-100"+s, 10, 64); err == nil {
		return v
	}
	return -id
}

func userDisplayName(u *tg.User) string {
	if u == nil {
		return ""
	}
	name := strings.TrimSpace(strings.TrimSpace(u.FirstName + " " + u.LastName))
	if name != "" {
		return name
	}
	if strings.TrimSpace(u.Username) != "" {
		return "@" + strings.TrimSpace(u.Username)
	}
	return strconv.FormatInt(u.ID, 10)
}

func resolveAllowedChatToken(token string) (allowedChatResolveResult, string, bool) {
	result := allowedChatResolveResult{Input: token}
	value := strings.TrimSpace(token)
	if value == "" {
		result.Error = "empty token"
		return result, "", false
	}

	svc := userbot.Get()
	client := svc.Client()

	if id, err := strconv.ParseInt(value, 10, 64); err == nil {
		result.ChatID = id
		result.Kind = "id"
		lookupID := normalizeChatIDForLookup(id)

		if client != nil {
			ctx := client.CreateContext().Context
			peer := client.PeerStorage.GetInputPeerById(lookupID)
			switch p := peer.(type) {
			case *tg.InputPeerChannel:
				chats, chErr := client.API().ChannelsGetChannels(ctx, []tg.InputChannelClass{&tg.InputChannel{ChannelID: p.ChannelID, AccessHash: p.AccessHash}})
				if chErr == nil {
					for _, chat := range chats.GetChats() {
						if ch, ok := chat.(*tg.Channel); ok {
							result.Name = ch.Title
							result.Username = ch.Username
							result.Kind = "channel"
							resolvedID := channelIDWithPrefix(ch.ID)
							result.ChatID = resolvedID
							return result, strconv.FormatInt(resolvedID, 10), true
						}
					}
				}
			case *tg.InputPeerUser:
				users, userErr := client.API().UsersGetUsers(ctx, []tg.InputUserClass{&tg.InputUser{UserID: p.UserID, AccessHash: p.AccessHash}})
				if userErr == nil {
					for _, user := range users {
						if u, ok := user.(*tg.User); ok {
							result.Name = userDisplayName(u)
							result.Username = u.Username
							result.Kind = "user"
							result.ChatID = u.ID
							return result, strconv.FormatInt(u.ID, 10), true
						}
					}
				}
			case *tg.InputPeerChat:
				chats, chatErr := client.API().MessagesGetChats(ctx, []int64{p.ChatID})
				if chatErr == nil {
					for _, chat := range chats.GetChats() {
						if g, ok := chat.(*tg.Chat); ok {
							result.Name = g.Title
							result.Kind = "group"
							resolvedID := -g.ID
							result.ChatID = resolvedID
							return result, strconv.FormatInt(resolvedID, 10), true
						}
					}
				}
			}
		}

		result.Error = "name lookup unavailable for this ID in current session"
		return result, strconv.FormatInt(id, 10), true
	}

	username := strings.TrimPrefix(value, "@")
	if username == "" {
		result.Error = "invalid username"
		return result, "", false
	}
	result.Username = username

	if client == nil {
		result.Error = "userbot is not connected; username resolution is unavailable"
		return result, "", false
	}

	resolved, err := client.API().ContactsResolveUsername(client.CreateContext().Context, username)
	if err != nil {
		result.Error = err.Error()
		return result, "", false
	}

	switch peer := resolved.GetPeer().(type) {
	case *tg.PeerChannel:
		for _, chat := range resolved.GetChats() {
			if ch, ok := chat.(*tg.Channel); ok && ch.ID == peer.ChannelID {
				resolvedID := channelIDWithPrefix(ch.ID)
				result.ChatID = resolvedID
				result.Name = ch.Title
				result.Username = ch.Username
				result.Kind = "channel"
				return result, strconv.FormatInt(resolvedID, 10), true
			}
		}
	case *tg.PeerUser:
		for _, user := range resolved.GetUsers() {
			if u, ok := user.(*tg.User); ok && u.ID == peer.UserID {
				result.ChatID = u.ID
				result.Name = userDisplayName(u)
				result.Username = u.Username
				result.Kind = "user"
				return result, strconv.FormatInt(u.ID, 10), true
			}
		}
	case *tg.PeerChat:
		for _, chat := range resolved.GetChats() {
			if g, ok := chat.(*tg.Chat); ok && g.ID == peer.ChatID {
				resolvedID := -g.ID
				result.ChatID = resolvedID
				result.Name = g.Title
				result.Kind = "group"
				return result, strconv.FormatInt(resolvedID, 10), true
			}
		}
	}

	result.Error = "unable to resolve username"
	return result, "", false
}

func resolveAllowedChatCSV(raw string) (string, []allowedChatResolveResult, error) {
	tokens := splitAllowedChatTokens(raw)
	if len(tokens) == 0 {
		return "", []allowedChatResolveResult{}, nil
	}

	resolvedItems := make([]allowedChatResolveResult, 0, len(tokens))
	out := make([]string, 0, len(tokens))
	seen := make(map[string]struct{}, len(tokens))
	errMsgs := make([]string, 0)

	for _, token := range tokens {
		item, normalizedID, ok := resolveAllowedChatToken(token)
		resolvedItems = append(resolvedItems, item)
		if ok {
			if _, exists := seen[normalizedID]; !exists {
				seen[normalizedID] = struct{}{}
				out = append(out, normalizedID)
			}
			continue
		}
		if strings.TrimSpace(item.Error) != "" {
			errMsgs = append(errMsgs, token+": "+item.Error)
		}
	}

	if len(errMsgs) > 0 {
		return strings.Join(out, ","), resolvedItems, errors.New(strings.Join(errMsgs, " | "))
	}

	return strings.Join(out, ","), resolvedItems, nil
}
