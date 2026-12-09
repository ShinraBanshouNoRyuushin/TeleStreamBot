package userbot

import (
	"context"
	"errors"
	"fmt"
	"io"
	"math/rand"
	"mime"
	"os"
	"os/exec"
	"path/filepath"
	"runtime"
	"sort"
	"strconv"
	"strings"
	"sync"
	"time"

	"Eien/TeleStreamBot/config"
	"Eien/TeleStreamBot/internal/bot"
	"Eien/TeleStreamBot/internal/trace"
	"Eien/TeleStreamBot/internal/types"
	"Eien/TeleStreamBot/internal/utils"

	"github.com/celestix/gotgproto"
	"github.com/celestix/gotgproto/sessionMaker"
	"github.com/glebarez/sqlite"
	"github.com/gotd/td/telegram/uploader"
	"github.com/gotd/td/tg"
	"go.uber.org/zap"
	"golang.org/x/time/rate"
)

// ChannelInfo describes a Telegram channel/supergroup visible in Channel Browser.
type ChannelInfo struct {
	ChatID    int64  `json:"chat_id"`
	Title     string `json:"title"`
	Username  string `json:"username,omitempty"`
	Broadcast bool   `json:"broadcast"`
	Megagroup bool   `json:"megagroup"`
}

// Item describes one message entry rendered in Channel Browser.
type Item struct {
	MessageID    int    `json:"message_id"`
	ChatID       int64  `json:"chat_id"`
	DateUnix     int    `json:"date_unix"`
	Text         string `json:"text"`
	HasMedia     bool   `json:"has_media"`
	FileName     string `json:"file_name,omitempty"`
	MimeType     string `json:"mime_type,omitempty"`
	FileSize     int64  `json:"file_size,omitempty"`
	ThumbnailURL string `json:"thumbnail_url,omitempty"`
	ThumbnailW   int    `json:"thumbnail_width,omitempty"`
	ThumbnailH   int    `json:"thumbnail_height,omitempty"`
	StreamURL    string `json:"stream_url,omitempty"`
	DownloadURL  string `json:"download_url,omitempty"`
}

// Service wraps MTProto userbot actions with safety controls.
type Service struct {
	log              *zap.Logger
	client           *gotgproto.Client
	enabled          bool
	mutationEnabled  bool
	reason           string
	allowedChats     map[int64]struct{}
	globalLimiter    *rate.Limiter
	chatLimiterMu    sync.Mutex
	chatLimiters     map[int64]*rate.Limiter
	cachedInputPeers map[int64]tg.InputPeerClass
	peerMu           sync.RWMutex
}

var (
	global *Service
)

const (
	defaultBotSessionFile = "telestreambot.session"
	defaultUserSessionOut = "user.session"
	userSessionGuideFile  = "user.session.guide.txt"
	userSessionSetupLock  = ".user-session-setup.lock"
)

var (
	setupLaunchMu    sync.Mutex
	lastSetupLaunch  time.Time
	setupLaunchDelay = 90 * time.Second
)

type sessionSource struct {
	Source string
	Kind   string // pyrogram-string | sqlite-file
	Value  string
}

func parseSessionStringFromFile(path string) string {
	if ext := strings.ToLower(filepath.Ext(path)); ext != ".txt" && ext != ".env" && ext != ".string" {
		return ""
	}
	data, err := os.ReadFile(path)
	if err != nil {
		return ""
	}
	for _, line := range strings.Split(string(data), "\n") {
		line = strings.TrimSpace(line)
		if line == "" || strings.HasPrefix(line, "#") || strings.HasPrefix(line, "//") {
			continue
		}
		if strings.HasPrefix(line, "USER_SESSION=") {
			line = strings.TrimSpace(strings.TrimPrefix(line, "USER_SESSION="))
		}
		line = strings.Trim(line, `"'`)
		if line != "" {
			return line
		}
	}
	return ""
}

func resolveUserbotSessionSource() (sessionSource, bool) {
	if s := strings.TrimSpace(config.ValueOf.UserSession); s != "" {
		return sessionSource{Source: "USER_SESSION", Kind: "pyrogram-string", Value: s}, true
	}

	// Prefer explicit user session files in project root.
	for _, file := range []string{
		defaultUserSessionOut,
		"userbot.session",
		"telestreambot.user.session",
		"telestreambot_user.session",
		"user_session.txt",
	} {
		if st, err := os.Stat(file); err == nil && !st.IsDir() {
			if st.Size() == 0 {
				continue
			}
			if sess := parseSessionStringFromFile(file); sess != "" {
				return sessionSource{Source: file, Kind: "pyrogram-string", Value: sess}, true
			}
			// If not parseable as plain string, treat it as sqlite session storage.
			return sessionSource{Source: file, Kind: "sqlite-file", Value: file}, true
		}
	}

	return sessionSource{}, false
}

func ensureUserSessionGuide(l *zap.Logger) string {
	guide := userSessionGuideFile
	content := strings.Join([]string{
		"TeleStreamBot - User Session Setup Guide",
		"",
		"Channel Browser userbot requires a USER account session file (not a bot session file).",
		"",
		"TeleStreamBot can generate this file itself.",
		"",
		"Automatic flow:",
		"- TeleStreamBot opens a Command Prompt setup window when user session is missing/invalid.",
		"- Follow the prompts (phone, code, and 2FA password if enabled).",
		"- Session will be saved as user.session in project root.",
		"",
		"Manual trigger (if needed):",
		"- Run: tsb.exe --mode=user-session",
		"",
		"After creating user.session, TeleStreamBot retries userbot init automatically every 20 seconds.",
	}, "\n")
	if err := os.WriteFile(guide, []byte(content), 0644); err != nil {
		l.Warn("Failed to write user session guide file", zap.String("path", guide), zap.Error(err))
	}
	return guide
}

func maybeLaunchUserSessionSetup(l *zap.Logger, reason string) {
	if runtime.GOOS != "windows" || !config.ValueOf.UserbotEnabled {
		return
	}
	if strings.Contains(strings.ToLower(reason), "userbot_enabled is false") {
		return
	}
	if _, err := os.Stat(userSessionSetupLock); err == nil {
		return
	}

	setupLaunchMu.Lock()
	defer setupLaunchMu.Unlock()
	if !lastSetupLaunch.IsZero() && time.Since(lastSetupLaunch) < setupLaunchDelay {
		return
	}

	exe, err := os.Executable()
	if err != nil {
		l.Warn("Cannot launch user session setup window", zap.Error(err))
		return
	}

	// Launch setup in a fresh console window and execute tsb directly.
	cmd := exec.Command("cmd.exe", "/c", "start", "", exe, "--mode=user-session")
	cmd.Dir = filepath.Dir(exe)
	if err := cmd.Start(); err != nil {
		l.Warn("Failed to open user session setup window", zap.Error(err))
		return
	}

	lastSetupLaunch = time.Now()
	l.Warn("Opened user session setup window", zap.String("reason", reason), zap.String("session_output", defaultUserSessionOut))
}

func configuredLimiterParams() (string, float64, int, int) {
	burst := config.ValueOf.UserbotBurst
	if burst < 1 {
		burst = 1
	}
	rps := config.ValueOf.UserbotRateRPS
	if rps <= 0 {
		rps = 0.7
	}
	rateMode := strings.ToLower(strings.TrimSpace(config.ValueOf.UserbotRateMode))
	if rateMode != "absolute" {
		rateMode = "rps"
	}
	absoluteInterval := config.ValueOf.UserbotAbsoluteInterval
	if rateMode == "absolute" && absoluteInterval > 0 {
		rps = 1000.0 / float64(absoluteInterval)
		if rps <= 0 {
			rps = 0.7
		}
		burst = 1
	}

	return rateMode, rps, burst, absoluteInterval
}

func buildAllowedChatSet() map[int64]struct{} {
	allowed := make(map[int64]struct{})
	defaultChat := normalizeChatID(config.ValueOf.LogChannelID)
	if defaultChat > 0 {
		allowed[defaultChat] = struct{}{}
	}
	for _, id := range config.ValueOf.UserbotAllowed {
		norm := normalizeChatID(id)
		if norm > 0 {
			allowed[norm] = struct{}{}
		}
	}
	return allowed
}

// Init starts the MTProto userbot service.
func Init(log *zap.Logger) (*Service, error) {
	l := log.Named("Userbot")

	s := &Service{
		log:              l,
		enabled:          false,
		mutationEnabled:  config.ValueOf.UserbotMutate,
		allowedChats:     buildAllowedChatSet(),
		chatLimiters:     make(map[int64]*rate.Limiter),
		cachedInputPeers: make(map[int64]tg.InputPeerClass),
	}

	rateMode, rps, burst, absoluteInterval := configuredLimiterParams()
	s.globalLimiter = rate.NewLimiter(rate.Limit(rps), burst)

	if !config.ValueOf.UserbotEnabled {
		s.reason = "USERBOT_ENABLED is false"
		global = s
		l.Info("MTProto userbot disabled", zap.String("reason", s.reason))
		return s, nil
	}

	if _, err := os.Stat(defaultBotSessionFile); err != nil {
		l.Warn("Bot session file missing/unreadable; bot runtime will regenerate using BOT_TOKEN",
			zap.String("session_file", defaultBotSessionFile),
			zap.Error(err),
		)
	}

	resolved, ok := resolveUserbotSessionSource()
	if !ok {
		guide := ensureUserSessionGuide(l)
		s.reason = fmt.Sprintf("no user session found; create %s or set USER_SESSION (see %s)", defaultUserSessionOut, guide)
		global = s
		l.Warn("MTProto userbot enabled but no session source found", zap.String("reason", s.reason))
		return s, nil
	}

	sessionSource := resolved.Source
	var sessionCtor sessionMaker.SessionConstructor
	if resolved.Kind == "pyrogram-string" {
		sessionCtor = sessionMaker.PyrogramSession(resolved.Value)
	} else {
		sessionCtor = sessionMaker.SqlSession(sqlite.Open(resolved.Value))
	}

	client, err := gotgproto.NewClient(
		int(config.ValueOf.ApiID),
		config.ValueOf.ApiHash,
		gotgproto.ClientTypePhone(""),
		bot.ApplyResilientMTProtoOpts(&gotgproto.ClientOpts{
			Session:          sessionCtor,
			DisableCopyright: true,
			Middlewares:      bot.GetUserbotFloodMiddleware(l),
			NoAutoAuth:       true,
		}),
	)
	if err != nil {
		guide := ensureUserSessionGuide(l)
		s.reason = fmt.Sprintf("session source %q is invalid or not authorized; run built-in setup (see %s)", sessionSource, guide)
		global = s
		l.Warn("Failed to start MTProto userbot from current session source",
			zap.String("session_source", sessionSource),
			zap.Error(err),
		)
		return s, nil
	}

	// Channel Browser requires a real user account session.
	// If a bot-authenticated session is provided (or auto-fallbacked),
	// methods like message history/search fail with BOT_METHOD_INVALID.
	if client.Self.Bot {
		guide := ensureUserSessionGuide(l)
		s.reason = fmt.Sprintf("session source %q is a bot account; create %s (see %s) or set USER_SESSION to a user-account Pyrogram session string", sessionSource, defaultUserSessionOut, guide)
		global = s
		l.Warn("MTProto userbot disabled: session belongs to bot account",
			zap.String("session_source", sessionSource),
			zap.String("username", client.Self.Username),
			zap.Int64("self_id", client.Self.ID),
		)
		return s, nil
	}

	s.client = client
	s.enabled = true
	s.reason = "ok"
	global = s

	l.Info("MTProto userbot started",
		zap.String("username", client.Self.Username),
		zap.Int64("self_id", client.Self.ID),
		zap.String("session_source", sessionSource),
		zap.Bool("mutations_enabled", s.mutationEnabled),
		zap.Int("allowed_chat_count", len(s.allowedChats)),
		zap.String("rate_mode", rateMode),
		zap.Int("absolute_interval_ms", absoluteInterval),
		zap.Float64("rate_rps", rps),
		zap.Int("rate_burst", burst),
	)

	return s, nil
}

func UserSessionOutputFile() string {
	return defaultUserSessionOut
}

func UserSessionSetupLockFile() string {
	return userSessionSetupLock
}

// GenerateUserSessionInteractive starts interactive Telegram auth in terminal
// and persists the resulting user session to user.session.
func GenerateUserSessionInteractive(log *zap.Logger) (string, error) {
	l := log.Named("UserSessionSetup")
	out := defaultUserSessionOut

	client, err := gotgproto.NewClient(
		int(config.ValueOf.ApiID),
		config.ValueOf.ApiHash,
		gotgproto.ClientTypePhone(""),
		&gotgproto.ClientOpts{
			Session:          sessionMaker.SqlSession(sqlite.Open(out)),
			DisableCopyright: true,
			AuthConversator:  gotgproto.BasicConversator(),
		},
	)
	if err != nil {
		return "", err
	}
	defer client.Stop()

	if client.Self != nil && client.Self.Bot {
		return "", errors.New("authenticated account is a bot; please login with a user account")
	}

	_ = os.Remove(userSessionGuideFile)
	l.Info("User session generated", zap.String("session_file", out), zap.String("username", client.Self.Username), zap.Int64("self_id", client.Self.ID))
	return out, nil
}

// StartAutoInit initializes userbot and keeps retrying in background when
// setup is incomplete (e.g. waiting for user.session file to appear).
func StartAutoInit(log *zap.Logger) {
	go func() {
		l := log.Named("UserbotAutoInit")
		lastReason := ""
		for {
			svc, err := Init(log)
			if err != nil {
				l.Warn("Userbot init attempt failed", zap.Error(err))
			}

			if !config.ValueOf.UserbotEnabled {
				return
			}
			if svc != nil && svc.Enabled() {
				return
			}

			reason := "userbot not ready"
			if svc != nil {
				reason = svc.DisabledReason()
			}
			if reason != lastReason {
				l.Warn("Userbot not ready; retry scheduled", zap.String("reason", reason), zap.Duration("retry_in", 20*time.Second))
				lastReason = reason
			}
			maybeLaunchUserSessionSetup(l, reason)

			time.Sleep(20 * time.Second)
		}
	}()
}

func Get() *Service {
	if global == nil {
		return &Service{enabled: false, reason: "not initialized"}
	}
	return global
}

func (s *Service) Enabled() bool {
	return s != nil && s.enabled && s.client != nil
}

func (s *Service) Client() *gotgproto.Client {
	if s == nil {
		return nil
	}
	return s.client
}

func (s *Service) MutationEnabled() bool {
	return s != nil && s.mutationEnabled
}

func (s *Service) DisabledReason() string {
	if s == nil {
		return "not initialized"
	}
	if s.reason == "" {
		return "disabled"
	}
	return s.reason
}

func (s *Service) SessionGuidePath() string {
	if _, err := os.Stat(userSessionGuideFile); err == nil {
		return userSessionGuideFile
	}
	return ""
}

func (s *Service) AllowedChatIDs() []int64 {
	ids := make([]int64, 0, len(s.allowedChats))
	for id := range s.allowedChats {
		ids = append(ids, id)
	}
	sort.Slice(ids, func(i, j int) bool { return ids[i] < ids[j] })
	return ids
}

// ReloadRuntimeSettings reapplies config-backed userbot tuning without
// requiring a full process restart.
func (s *Service) ReloadRuntimeSettings() {
	if s == nil {
		return
	}

	s.mutationEnabled = config.ValueOf.UserbotMutate

	rateMode, rps, burst, absoluteInterval := configuredLimiterParams()
	s.globalLimiter = rate.NewLimiter(rate.Limit(rps), burst)

	s.chatLimiterMu.Lock()
	s.chatLimiters = make(map[int64]*rate.Limiter)
	s.chatLimiterMu.Unlock()

	s.peerMu.Lock()
	s.cachedInputPeers = make(map[int64]tg.InputPeerClass)
	s.peerMu.Unlock()

	if s.log != nil {
		s.log.Info("Reloaded runtime userbot settings",
			zap.Bool("mutations_enabled", s.mutationEnabled),
			zap.Int("allowed_chat_count", len(s.allowedChats)),
			zap.String("rate_mode", rateMode),
			zap.Int("absolute_interval_ms", absoluteInterval),
			zap.Float64("rate_rps", rps),
			zap.Int("rate_burst", burst),
		)
	}
}

func (s *Service) acquire(chatID int64, mutating bool) error {
	if !s.Enabled() {
		return errors.New("userbot is disabled")
	}

	// Read-only calls (history/channels/search) should not consume write send budget.
	if !mutating {
		return nil
	}

	ctx, cancel := context.WithTimeout(context.Background(), 20*time.Second)
	defer cancel()

	globalWaitStart := time.Now()
	if err := s.globalLimiter.Wait(ctx); err != nil {
		return err
	}
	globalWait := time.Since(globalWaitStart)

	s.chatLimiterMu.Lock()
	limiter, ok := s.chatLimiters[chatID]
	if !ok {
		rps := config.ValueOf.UserbotRateRPS
		if rps <= 0 {
			rps = 1
		}
		limiter = rate.NewLimiter(rate.Limit(rps), max(1, config.ValueOf.UserbotBurst))
		s.chatLimiters[chatID] = limiter
	}
	s.chatLimiterMu.Unlock()

	chatWaitStart := time.Now()
	if err := limiter.Wait(ctx); err != nil {
		return err
	}
	chatWait := time.Since(chatWaitStart)

	if globalWait > 250*time.Millisecond || chatWait > 250*time.Millisecond {
		trace.Get().Debug("Userbot", "Mutation limiter wait", map[string]interface{}{
			"chat_id":          chatID,
			"global_wait_ms":   globalWait.Milliseconds(),
			"chat_wait_ms":     chatWait.Milliseconds(),
			"configured_rps":   config.ValueOf.UserbotRateRPS,
			"configured_burst": config.ValueOf.UserbotBurst,
		})
	}

	return nil
}

func normalizeChatID(id int64) int64 {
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

func (s *Service) isAllowed(chatID int64) bool {
	if len(s.allowedChats) == 0 {
		return true
	}
	_, ok := s.allowedChats[normalizeChatID(chatID)]
	return ok
}

func (s *Service) resolveInputPeer(chatID int64) (tg.InputPeerClass, error) {
	chatID = normalizeChatID(chatID)
	if !s.isAllowed(chatID) {
		return nil, fmt.Errorf("chat %d is not in USERBOT_ALLOWED_CHATS", chatID)
	}

	s.peerMu.RLock()
	if p, ok := s.cachedInputPeers[chatID]; ok {
		s.peerMu.RUnlock()
		return p, nil
	}
	s.peerMu.RUnlock()

	p := s.client.PeerStorage.GetInputPeerById(chatID)
	switch v := p.(type) {
	case *tg.InputPeerChannel, *tg.InputPeerChat, *tg.InputPeerUser:
		s.peerMu.Lock()
		s.cachedInputPeers[chatID] = v
		s.peerMu.Unlock()
		return v, nil
	}

	ctx := s.client.CreateContext().Context
	channels, err := s.client.API().ChannelsGetChannels(ctx, []tg.InputChannelClass{&tg.InputChannel{ChannelID: chatID}})
	if err == nil {
		for _, c := range channels.GetChats() {
			if ch, ok := c.(*tg.Channel); ok {
				peer := &tg.InputPeerChannel{ChannelID: ch.ID, AccessHash: ch.AccessHash}
				s.peerMu.Lock()
				s.cachedInputPeers[chatID] = peer
				s.peerMu.Unlock()
				return peer, nil
			}
		}
	}

	return nil, fmt.Errorf("failed to resolve input peer for chat %d", chatID)
}

func (s *Service) ListChannels(limit int) ([]ChannelInfo, error) {
	if !s.Enabled() {
		return []ChannelInfo{}, nil
	}
	if limit <= 0 {
		limit = 50
	}

	ids := s.AllowedChatIDs()
	if len(ids) > limit {
		ids = ids[:limit]
	}

	ctx := s.client.CreateContext().Context
	result := make([]ChannelInfo, 0, len(ids))
	for _, id := range ids {
		if err := s.acquire(id, false); err != nil {
			return nil, err
		}
		chats, err := s.client.API().ChannelsGetChannels(ctx, []tg.InputChannelClass{&tg.InputChannel{ChannelID: id}})
		if err != nil {
			s.log.Debug("Skipping unresolved allowed chat", zap.Int64("chat_id", id), zap.Error(err))
			continue
		}
		for _, c := range chats.GetChats() {
			if ch, ok := c.(*tg.Channel); ok {
				result = append(result, ChannelInfo{
					ChatID:    ch.ID,
					Title:     ch.Title,
					Username:  ch.Username,
					Broadcast: ch.Broadcast,
					Megagroup: ch.Megagroup,
				})
			}
		}
	}

	sort.Slice(result, func(i, j int) bool {
		return strings.ToLower(result[i].Title) < strings.ToLower(result[j].Title)
	})
	return result, nil
}

func extractMessages(raw tg.MessagesMessagesClass) []tg.MessageClass {
	switch v := raw.(type) {
	case *tg.MessagesMessages:
		return v.Messages
	case *tg.MessagesMessagesSlice:
		return v.Messages
	case *tg.MessagesChannelMessages:
		return v.Messages
	default:
		return nil
	}
}

func photoSizeType(size tg.PhotoSizeClass) string {
	if size == nil {
		return ""
	}

	if typed, ok := size.(interface{ GetType() string }); ok {
		if value := strings.TrimSpace(typed.GetType()); value != "" {
			return value
		}
	}

	if nonEmpty, ok := size.AsNotEmpty(); ok {
		if value := strings.TrimSpace(nonEmpty.GetType()); value != "" {
			return value
		}
	}

	return ""
}

func photoSizeDimensions(size tg.PhotoSizeClass) (int, int) {
	if size == nil {
		return 0, 0
	}

	type widthHeight interface {
		GetW() int
		GetH() int
	}

	if typed, ok := size.(widthHeight); ok {
		w, h := typed.GetW(), typed.GetH()
		if w > 0 && h > 0 {
			return w, h
		}
	}

	if nonEmpty, ok := size.AsNotEmpty(); ok {
		if typed, ok := nonEmpty.(widthHeight); ok {
			w, h := typed.GetW(), typed.GetH()
			if w > 0 && h > 0 {
				return w, h
			}
		}
	}

	return 0, 0
}

type thumbnailChoice struct {
	SizeType string
	Width    int
	Height   int
}

func chooseThumbnailChoice(sizes []tg.PhotoSizeClass) thumbnailChoice {
	if len(sizes) == 0 {
		return thumbnailChoice{}
	}

	preferred := []string{"m", "x", "y", "w", "a", "b", "c", "d", "s", "i"}
	available := make(map[string]thumbnailChoice, len(sizes))
	first := ""

	for _, size := range sizes {
		typeCode := photoSizeType(size)
		if typeCode == "" {
			continue
		}
		if first == "" {
			first = typeCode
		}

		w, h := photoSizeDimensions(size)
		prev, exists := available[typeCode]
		if !exists || ((prev.Width <= 0 || prev.Height <= 0) && w > 0 && h > 0) {
			available[typeCode] = thumbnailChoice{SizeType: typeCode, Width: w, Height: h}
		}
	}

	for _, p := range preferred {
		if choice, ok := available[p]; ok {
			return choice
		}
	}

	if first != "" {
		if choice, ok := available[first]; ok {
			return choice
		}
		return thumbnailChoice{SizeType: first}
	}

	return thumbnailChoice{}
}

func chooseThumbnailSize(sizes []tg.PhotoSizeClass) string {
	return chooseThumbnailChoice(sizes).SizeType
}

func thumbnailDimensionsFromMedia(media tg.MessageMediaClass) (int, int) {
	switch m := media.(type) {
	case *tg.MessageMediaPhoto:
		photo, ok := m.Photo.AsNotEmpty()
		if !ok {
			return 0, 0
		}
		choice := chooseThumbnailChoice(photo.Sizes)
		return choice.Width, choice.Height
	case *tg.MessageMediaDocument:
		doc, ok := m.Document.AsNotEmpty()
		if !ok {
			return 0, 0
		}
		choice := chooseThumbnailChoice(doc.Thumbs)
		return choice.Width, choice.Height
	default:
		return 0, 0
	}
}

func mediaLikelyHasThumbnail(media tg.MessageMediaClass) bool {
	switch m := media.(type) {
	case *tg.MessageMediaPhoto:
		photo, ok := m.Photo.AsNotEmpty()
		return ok && len(photo.Sizes) > 0
	case *tg.MessageMediaDocument:
		doc, ok := m.Document.AsNotEmpty()
		return ok && len(doc.Thumbs) > 0
	default:
		return false
	}
}

func thumbnailLocationFromMedia(media tg.MessageMediaClass) (tg.InputFileLocationClass, error) {
	switch m := media.(type) {
	case *tg.MessageMediaPhoto:
		photo, ok := m.Photo.AsNotEmpty()
		if !ok {
			return nil, errors.New("empty photo media")
		}
		if len(photo.Sizes) == 0 {
			return nil, errors.New("photo has no sizes")
		}

		thumbSize := chooseThumbnailSize(photo.Sizes)
		if thumbSize == "" {
			return nil, errors.New("photo has no valid size")
		}

		return &tg.InputPhotoFileLocation{
			ID:            photo.ID,
			AccessHash:    photo.AccessHash,
			FileReference: photo.FileReference,
			ThumbSize:     thumbSize,
		}, nil

	case *tg.MessageMediaDocument:
		doc, ok := m.Document.AsNotEmpty()
		if !ok {
			return nil, errors.New("empty document media")
		}
		if len(doc.Thumbs) == 0 {
			return nil, errors.New("document has no thumbnails")
		}

		thumbSize := chooseThumbnailSize(doc.Thumbs)
		if thumbSize == "" {
			return nil, errors.New("document has no valid thumbnail size")
		}

		return &tg.InputDocumentFileLocation{
			ID:            doc.ID,
			AccessHash:    doc.AccessHash,
			FileReference: doc.FileReference,
			ThumbSize:     thumbSize,
		}, nil
	}

	return nil, fmt.Errorf("unsupported media type for thumbnail: %T", media)
}

func discussionRootMessageID(messages []tg.MessageClass) int {
	rootID := 0
	for _, raw := range messages {
		msg, ok := raw.(*tg.Message)
		if !ok {
			continue
		}
		if rootID == 0 || msg.ID < rootID {
			rootID = msg.ID
		}
	}
	return rootID
}

func discussionPeerFromResponse(discussion *tg.MessagesDiscussionMessage) (tg.InputPeerClass, int64, error) {
	for _, chat := range discussion.Chats {
		ch, ok := chat.(*tg.Channel)
		if !ok {
			continue
		}
		if ch.Megagroup {
			return &tg.InputPeerChannel{ChannelID: ch.ID, AccessHash: ch.AccessHash}, ch.ID, nil
		}
	}

	for _, chat := range discussion.Chats {
		ch, ok := chat.(*tg.Channel)
		if !ok {
			continue
		}
		return &tg.InputPeerChannel{ChannelID: ch.ID, AccessHash: ch.AccessHash}, ch.ID, nil
	}

	return nil, 0, errors.New("linked discussion chat was not found")
}

func (s *Service) ListItems(chatID int64, query string, limit int, offsetID int) ([]Item, error) {
	if !s.Enabled() {
		return []Item{}, nil
	}
	chatID = normalizeChatID(chatID)
	if !s.isAllowed(chatID) {
		return nil, fmt.Errorf("chat %d not allowed", chatID)
	}
	if limit <= 0 || limit > 100 {
		limit = 40
	}
	if err := s.acquire(chatID, false); err != nil {
		return nil, err
	}

	peer, err := s.resolveInputPeer(chatID)
	if err != nil {
		return nil, err
	}

	ctx := s.client.CreateContext().Context
	var raw tg.MessagesMessagesClass
	if strings.TrimSpace(query) == "" {
		raw, err = s.client.API().MessagesGetHistory(ctx, &tg.MessagesGetHistoryRequest{
			Peer:     peer,
			OffsetID: offsetID,
			Limit:    limit,
		})
	} else {
		raw, err = s.client.API().MessagesSearch(ctx, &tg.MessagesSearchRequest{
			Peer:     peer,
			Q:        query,
			Filter:   &tg.InputMessagesFilterEmpty{},
			OffsetID: offsetID,
			Limit:    limit,
		})
	}
	if err != nil {
		return nil, err
	}

	items := make([]Item, 0, limit)
	for _, m := range extractMessages(raw) {
		msg, ok := m.(*tg.Message)
		if !ok {
			continue
		}

		item := Item{
			MessageID: msg.ID,
			ChatID:    chatID,
			DateUnix:  msg.Date,
			Text:      msg.Message,
		}

		if msg.Media != nil {
			if file, ferr := utils.FileFromMedia(msg.Media); ferr == nil {
				item.HasMedia = true
				item.FileName = file.FileName
				item.MimeType = file.MimeType
				item.FileSize = file.FileSize
				thumbVersion := file.ID
				if thumbVersion <= 0 {
					thumbVersion = int64(msg.ID)
				}
				if mediaLikelyHasThumbnail(msg.Media) {
					item.ThumbnailURL = fmt.Sprintf("/api/channel-browser/thumbnail/%d/%d?v=%d", chatID, msg.ID, thumbVersion)
					if thumbW, thumbH := thumbnailDimensionsFromMedia(msg.Media); thumbW > 0 && thumbH > 0 {
						item.ThumbnailW = thumbW
						item.ThumbnailH = thumbH
					}
				}
				item.StreamURL = fmt.Sprintf("/api/channel-browser/stream/%d/%d", chatID, msg.ID)
				item.DownloadURL = fmt.Sprintf("/api/channel-browser/download/%d/%d", chatID, msg.ID)
			}
		}

		items = append(items, item)
	}
	return items, nil
}

func (s *Service) getMessage(chatID int64, messageID int) (*tg.Message, error) {
	if !s.Enabled() {
		return nil, errors.New("userbot disabled")
	}
	chatID = normalizeChatID(chatID)
	if !s.isAllowed(chatID) {
		return nil, fmt.Errorf("chat %d not allowed", chatID)
	}
	if err := s.acquire(chatID, false); err != nil {
		return nil, err
	}

	ctx := s.client.CreateContext()
	msgs, err := ctx.GetMessages(chatID, []tg.InputMessageClass{&tg.InputMessageID{ID: messageID}})
	if err != nil {
		return nil, err
	}
	if len(msgs) == 0 {
		return nil, fmt.Errorf("message %d not found", messageID)
	}
	m, ok := msgs[0].(*tg.Message)
	if !ok {
		return nil, errors.New("unexpected message type")
	}
	return m, nil
}

func (s *Service) MessageFile(chatID int64, messageID int) (*types.File, error) {
	m, err := s.getMessage(chatID, messageID)
	if err != nil {
		return nil, err
	}
	if m.Media == nil {
		return nil, errors.New("message has no media")
	}
	return utils.FileFromMedia(m.Media)
}

func (s *Service) MessageFileWithCaption(chatID int64, messageID int) (*types.File, string, error) {
	m, err := s.getMessage(chatID, messageID)
	if err != nil {
		return nil, "", err
	}
	if m.Media == nil {
		return nil, "", errors.New("message has no media")
	}
	file, err := utils.FileFromMedia(m.Media)
	if err != nil {
		return nil, "", err
	}
	return file, strings.TrimSpace(m.Message), nil
}

func (s *Service) MessageThumbnail(chatID int64, messageID int) ([]byte, error) {
	msg, err := s.getMessage(chatID, messageID)
	if err != nil {
		return nil, err
	}
	if msg.Media == nil {
		return nil, errors.New("message has no media")
	}

	location, err := thumbnailLocationFromMedia(msg.Media)
	if err != nil {
		return nil, err
	}

	res, err := s.client.API().UploadGetFile(s.client.CreateContext().Context, &tg.UploadGetFileRequest{
		Location: location,
		Offset:   0,
		Limit:    512 * 1024,
	})
	if err != nil {
		return nil, err
	}

	upload, ok := res.(*tg.UploadFile)
	if !ok {
		return nil, errors.New("unexpected upload response")
	}

	bytes := upload.GetBytes()
	if len(bytes) == 0 {
		return nil, errors.New("empty thumbnail")
	}

	return bytes, nil
}

func (s *Service) CommentOnPost(chatID int64, messageID int, text string) error {
	start := time.Now()
	if !s.Enabled() {
		return errors.New("userbot disabled")
	}
	if !s.mutationEnabled {
		return errors.New("mutating userbot operations are disabled; set USERBOT_ENABLE_MUTATIONS=true")
	}
	chatID = normalizeChatID(chatID)
	if !s.isAllowed(chatID) {
		return fmt.Errorf("chat %d not allowed", chatID)
	}
	if messageID <= 0 {
		return errors.New("message_id must be > 0")
	}
	if strings.TrimSpace(text) == "" {
		return errors.New("comment text is empty")
	}

	peer, err := s.resolveInputPeer(chatID)
	if err != nil {
		return err
	}

	ctx := s.client.CreateContext().Context
	discussion, err := s.client.API().MessagesGetDiscussionMessage(ctx, &tg.MessagesGetDiscussionMessageRequest{
		Peer:  peer,
		MsgID: messageID,
	})
	if err != nil {
		return err
	}

	discussionPeer, discussionChatID, err := discussionPeerFromResponse(discussion)
	if err != nil {
		return err
	}

	rootID := discussionRootMessageID(discussion.Messages)
	if rootID <= 0 {
		return errors.New("discussion root message was not found")
	}

	if err := s.acquire(discussionChatID, true); err != nil {
		return err
	}

	req := &tg.MessagesSendMessageRequest{
		Peer:     discussionPeer,
		Message:  text,
		RandomID: rand.Int63(),
	}
	req.SetReplyTo(&tg.InputReplyToMessage{ReplyToMsgID: rootID})

	_, err = s.client.API().MessagesSendMessage(ctx, req)
	if err != nil {
		trace.Get().Error("Userbot", "CommentOnPost failed", map[string]interface{}{
			"chat_id":            chatID,
			"message_id":         messageID,
			"discussion_chat_id": discussionChatID,
			"discussion_root_id": rootID,
			"duration_ms":        time.Since(start).Milliseconds(),
			"comment_chars":      len(text),
			"error":              err.Error(),
		})
		return err
	}

	trace.Get().Telegram("CommentOnPost", chatID, messageID, map[string]interface{}{
		"discussion_chat_id": discussionChatID,
		"discussion_root_id": rootID,
		"duration_ms":        time.Since(start).Milliseconds(),
		"comment_chars":      len(text),
	})
	return nil
}

func (s *Service) SendMessage(chatID int64, text string, replyTo int) error {
	start := time.Now()
	if !s.Enabled() {
		return errors.New("userbot disabled")
	}
	if !s.mutationEnabled {
		return errors.New("mutating userbot operations are disabled; set USERBOT_ENABLE_MUTATIONS=true")
	}
	chatID = normalizeChatID(chatID)
	if !s.isAllowed(chatID) {
		return fmt.Errorf("chat %d not allowed", chatID)
	}
	if strings.TrimSpace(text) == "" {
		return errors.New("message text is empty")
	}
	if err := s.acquire(chatID, true); err != nil {
		return err
	}

	req := &tg.MessagesSendMessageRequest{
		Message:  text,
		RandomID: rand.Int63(),
	}
	if replyTo > 0 {
		req.SetReplyTo(&tg.InputReplyToMessage{ReplyToMsgID: replyTo})
	}
	_, err := s.client.CreateContext().SendMessage(chatID, req)
	if err != nil {
		trace.Get().Error("Userbot", "SendMessage failed", map[string]interface{}{
			"chat_id":       chatID,
			"reply_to":      replyTo,
			"duration_ms":   time.Since(start).Milliseconds(),
			"message_chars": len(text),
			"error":         err.Error(),
		})
		return err
	}
	trace.Get().Telegram("SendMessage", chatID, replyTo, map[string]interface{}{
		"duration_ms":   time.Since(start).Milliseconds(),
		"message_chars": len(text),
	})
	return err
}

func (s *Service) mtprotoUploadThreads() int {
	threads := config.ValueOf.UserbotUploadWorkers
	if threads <= 0 {
		threads = config.ValueOf.UserbotUploadThreads
	}
	if threads <= 0 {
		threads = runtime.GOMAXPROCS(0) * 4
	}
	if threads < 1 {
		threads = 1
	}
	if threads > 128 {
		threads = 128
	}
	return threads
}

func (s *Service) mtprotoUploadConnections() int {
	connections := config.ValueOf.UserbotUploadSessions
	if connections <= 0 {
		connections = config.ValueOf.UserbotUploadConnections
	}
	if connections <= 0 {
		connections = 8
	}
	if connections < 1 {
		connections = 1
	}
	if connections > 24 {
		connections = 24
	}
	return connections
}

func (s *Service) newUploaderBuilder() (*uploader.Uploader, func()) {
	threads := s.mtprotoUploadThreads()
	// 64Gram-style upload boost: max MTProto chunk size + parallel workers
	// + dedicated multi-connection upload sessions.
	if s.client != nil && s.client.Client != nil {
		connections := s.mtprotoUploadConnections()
		if connections > 1 {
			poolInvoker, err := s.client.Client.Pool(int64(connections))
			if err != nil {
				s.log.Warn("Failed to create MTProto upload pool; falling back to single connection",
					zap.Int("upload_connections", connections),
					zap.Error(err),
				)
			} else {
				builder := uploader.NewUploader(tg.NewClient(poolInvoker)).
					WithPartSize(uploader.MaximumPartSize).
					WithThreads(threads)
				return builder, func() { _ = poolInvoker.Close() }
			}
		}
	}

	builder := uploader.NewUploader(s.client.API()).
		WithPartSize(uploader.MaximumPartSize).
		WithThreads(threads)
	return builder, func() {}
}

func (s *Service) buildUploadedMedia(ctx context.Context, localPath, sendMode string) (tg.InputMediaClass, string, string, string, error) {
	u, closeUploader := s.newUploaderBuilder()
	defer closeUploader()

	inputFile, err := u.FromPath(ctx, localPath)
	if err != nil {
		return nil, "", "", "", err
	}

	fileName := filepath.Base(localPath)
	return s.buildMediaFromInputFile(inputFile, fileName, sendMode)
}

func (s *Service) buildUploadedMediaFromReader(ctx context.Context, r io.Reader, fileName string, fileSize int64, sendMode string) (tg.InputMediaClass, string, string, string, error) {
	return s.buildUploadedMediaFromReaderWithProgress(ctx, r, fileName, fileSize, sendMode, nil)
}

type uploadProgressReporter struct {
	onChunk func(uploaded, total int64)
}

func (u uploadProgressReporter) Chunk(_ context.Context, state uploader.ProgressState) error {
	if u.onChunk != nil {
		u.onChunk(state.Uploaded, state.Total)
	}
	return nil
}

func (s *Service) buildUploadedMediaFromReaderWithProgress(ctx context.Context, r io.Reader, fileName string, fileSize int64, sendMode string, onProgress func(uploaded, total int64)) (tg.InputMediaClass, string, string, string, error) {
	if strings.TrimSpace(fileName) == "" {
		fileName = "upload.bin"
	}
	if fileSize <= 0 {
		return nil, "", "", "", errors.New("invalid upload size")
	}

	u, closeUploader := s.newUploaderBuilder()
	defer closeUploader()
	if onProgress != nil {
		u = u.WithProgress(uploadProgressReporter{onChunk: onProgress})
	}

	inputFile, err := u.Upload(ctx, uploader.NewUpload(fileName, r, fileSize))
	if err != nil {
		return nil, "", "", "", err
	}

	return s.buildMediaFromInputFile(inputFile, fileName, sendMode)
}

func (s *Service) buildMediaFromInputFile(inputFile tg.InputFileClass, fileName, sendMode string) (tg.InputMediaClass, string, string, string, error) {
	mimeType := mime.TypeByExtension(filepath.Ext(fileName))
	if mimeType == "" {
		mimeType = "application/octet-stream"
	}

	mode := strings.TrimSpace(strings.ToLower(sendMode))
	switch mode {
	case "", "raw", "uncompressed", "file":
		mode = "raw"
	case "quick", "compressed", "stream":
		mode = "quick"
	default:
		mode = "raw"
	}

	if mode == "quick" && strings.HasPrefix(mimeType, "image/") {
		return &tg.InputMediaUploadedPhoto{File: inputFile}, mode, mimeType, fileName, nil
	}
	if mode == "quick" && strings.HasPrefix(mimeType, "video/") {
		media := &tg.InputMediaUploadedDocument{
			File:     inputFile,
			MimeType: mimeType,
			// Keep original filename metadata stable for video uploads.
			// Telegram may normalize names in some streaming/compressed flows.
			ForceFile: true,
			Attributes: []tg.DocumentAttributeClass{
				&tg.DocumentAttributeFilename{FileName: fileName},
				&tg.DocumentAttributeVideo{SupportsStreaming: true},
			},
		}
		return media, mode, mimeType, fileName, nil
	}

	forceFile := true

	media := &tg.InputMediaUploadedDocument{
		File:      inputFile,
		MimeType:  mimeType,
		ForceFile: forceFile,
		Attributes: []tg.DocumentAttributeClass{
			&tg.DocumentAttributeFilename{FileName: fileName},
		},
	}
	return media, mode, mimeType, fileName, nil
}

func (s *Service) editMessageWithLoader(chatID int64, messageID int, text string, mediaLoader func(context.Context) (tg.InputMediaClass, string, string, string, error)) error {
	start := time.Now()
	if !s.Enabled() {
		return errors.New("userbot disabled")
	}
	if !s.mutationEnabled {
		return errors.New("mutating userbot operations are disabled; set USERBOT_ENABLE_MUTATIONS=true")
	}
	chatID = normalizeChatID(chatID)
	if !s.isAllowed(chatID) {
		return fmt.Errorf("chat %d not allowed", chatID)
	}

	trimmedText := strings.TrimSpace(text)
	hasText := trimmedText != ""
	hasMedia := mediaLoader != nil
	if !hasText && !hasMedia {
		return errors.New("edit requires text or file")
	}

	if err := s.acquire(chatID, true); err != nil {
		return err
	}

	req := &tg.MessagesEditMessageRequest{ID: messageID}
	if hasText {
		req.SetMessage(trimmedText)
	}

	resolvedMode := ""
	resolvedMime := ""
	resolvedFileName := ""
	if hasMedia {
		media, mode, mimeType, fileName, err := mediaLoader(s.client.CreateContext().Context)
		if err != nil {
			return err
		}
		req.SetMedia(media)
		resolvedMode = mode
		resolvedMime = mimeType
		resolvedFileName = fileName
	}

	_, err := s.client.CreateContext().EditMessage(chatID, req)
	if err != nil {
		trace.Get().Error("Userbot", "EditMessage failed", map[string]interface{}{
			"chat_id":       chatID,
			"message_id":    messageID,
			"has_media":     hasMedia,
			"send_mode":     resolvedMode,
			"mime_type":     resolvedMime,
			"file_name":     resolvedFileName,
			"duration_ms":   time.Since(start).Milliseconds(),
			"message_chars": len(trimmedText),
			"error":         err.Error(),
		})
		return err
	}

	trace.Get().Telegram("EditMessage", chatID, messageID, map[string]interface{}{
		"has_media":     hasMedia,
		"send_mode":     resolvedMode,
		"mime_type":     resolvedMime,
		"file_name":     resolvedFileName,
		"duration_ms":   time.Since(start).Milliseconds(),
		"message_chars": len(trimmedText),
	})
	return nil
}

func (s *Service) EditMessage(chatID int64, messageID int, text, mediaPath, sendMode string) error {
	mediaPath = strings.TrimSpace(mediaPath)
	if mediaPath == "" {
		return s.editMessageWithLoader(chatID, messageID, text, nil)
	}

	return s.editMessageWithLoader(chatID, messageID, text, func(ctx context.Context) (tg.InputMediaClass, string, string, string, error) {
		return s.buildUploadedMedia(ctx, mediaPath, sendMode)
	})
}

func (s *Service) EditMessageFromReader(chatID int64, messageID int, text string, r io.Reader, fileName string, fileSize int64, sendMode string) error {
	return s.EditMessageFromReaderWithProgress(chatID, messageID, text, r, fileName, fileSize, sendMode, nil)
}

func (s *Service) EditMessageFromReaderWithProgress(chatID int64, messageID int, text string, r io.Reader, fileName string, fileSize int64, sendMode string, onProgress func(uploaded, total int64)) error {
	if r == nil {
		return s.EditMessage(chatID, messageID, text, "", sendMode)
	}

	return s.editMessageWithLoader(chatID, messageID, text, func(ctx context.Context) (tg.InputMediaClass, string, string, string, error) {
		return s.buildUploadedMediaFromReaderWithProgress(ctx, r, fileName, fileSize, sendMode, onProgress)
	})
}

func (s *Service) uploadDocumentWithLoader(chatID int64, caption string, replyTo int, mediaLoader func(context.Context) (tg.InputMediaClass, string, string, string, error)) error {
	start := time.Now()
	if !s.Enabled() {
		return errors.New("userbot disabled")
	}
	if !s.mutationEnabled {
		return errors.New("mutating userbot operations are disabled; set USERBOT_ENABLE_MUTATIONS=true")
	}
	chatID = normalizeChatID(chatID)
	if !s.isAllowed(chatID) {
		return fmt.Errorf("chat %d not allowed", chatID)
	}
	if mediaLoader == nil {
		return errors.New("missing media")
	}
	if err := s.acquire(chatID, true); err != nil {
		return err
	}

	ctx := s.client.CreateContext().Context
	media, mode, mimeType, fileName, err := mediaLoader(ctx)
	if err != nil {
		return err
	}

	req := &tg.MessagesSendMediaRequest{
		Media:    media,
		Message:  caption,
		RandomID: rand.Int63(),
	}
	if replyTo > 0 {
		req.SetReplyTo(&tg.InputReplyToMessage{ReplyToMsgID: replyTo})
	}
	_, err = s.client.CreateContext().SendMedia(chatID, req)
	if err != nil {
		trace.Get().Error("Userbot", "UploadDocument failed", map[string]interface{}{
			"chat_id":       chatID,
			"reply_to":      replyTo,
			"send_mode":     mode,
			"mime_type":     mimeType,
			"file_name":     fileName,
			"duration_ms":   time.Since(start).Milliseconds(),
			"caption_chars": len(caption),
			"error":         err.Error(),
		})
		return err
	}

	trace.Get().Telegram("UploadMedia", chatID, replyTo, map[string]interface{}{
		"send_mode":     mode,
		"mime_type":     mimeType,
		"file_name":     fileName,
		"duration_ms":   time.Since(start).Milliseconds(),
		"caption_chars": len(caption),
	})
	return nil
}

func (s *Service) DeleteMessage(chatID int64, messageID int) error {
	if !s.Enabled() {
		return errors.New("userbot disabled")
	}
	if !s.mutationEnabled {
		return errors.New("mutating userbot operations are disabled; set USERBOT_ENABLE_MUTATIONS=true")
	}
	chatID = normalizeChatID(chatID)
	if !s.isAllowed(chatID) {
		return fmt.Errorf("chat %d not allowed", chatID)
	}
	if err := s.acquire(chatID, true); err != nil {
		return err
	}
	return s.client.CreateContext().DeleteMessages(chatID, []int{messageID})
}

func (s *Service) UploadDocument(chatID int64, localPath, caption string, replyTo int, sendMode string) error {
	localPath = strings.TrimSpace(localPath)
	if localPath == "" {
		return errors.New("missing local path")
	}

	return s.uploadDocumentWithLoader(chatID, caption, replyTo, func(ctx context.Context) (tg.InputMediaClass, string, string, string, error) {
		return s.buildUploadedMedia(ctx, localPath, sendMode)
	})
}

func (s *Service) UploadDocumentFromReader(chatID int64, r io.Reader, fileName string, fileSize int64, caption string, replyTo int, sendMode string) error {
	return s.UploadDocumentFromReaderWithProgress(chatID, r, fileName, fileSize, caption, replyTo, sendMode, nil)
}

func (s *Service) UploadDocumentFromReaderWithProgress(chatID int64, r io.Reader, fileName string, fileSize int64, caption string, replyTo int, sendMode string, onProgress func(uploaded, total int64)) error {
	if r == nil {
		return errors.New("missing file reader")
	}

	return s.uploadDocumentWithLoader(chatID, caption, replyTo, func(ctx context.Context) (tg.InputMediaClass, string, string, string, error) {
		return s.buildUploadedMediaFromReaderWithProgress(ctx, r, fileName, fileSize, sendMode, onProgress)
	})
}

func max(a, b int) int {
	if a > b {
		return a
	}
	return b
}
