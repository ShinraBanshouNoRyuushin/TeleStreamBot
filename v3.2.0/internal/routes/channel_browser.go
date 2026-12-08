package routes

import (
	"Eien/TeleStreamBot/config"
	"Eien/TeleStreamBot/internal/trace"
	"Eien/TeleStreamBot/internal/userbot"
	"Eien/TeleStreamBot/internal/utils"
	"fmt"
	"io"
	"mime"
	"net/http"
	"net/url"
	"os"
	"path/filepath"
	"regexp"
	"strconv"
	"strings"
	"time"

	"github.com/gin-gonic/gin"
	"github.com/gotd/td/tg"
	range_parser "github.com/quantumsheep/range-parser"
)

var playlistFileNamePattern = regexp.MustCompile(`^playlist_(\d+)\.m3u8$`)

type playlistGenerateEntry struct {
	URL   string `json:"url"`
	Title string `json:"title"`
}

type playlistGeneratePayload struct {
	Entries []playlistGenerateEntry `json:"entries"`
}

type parsedChannelMultipartRequest struct {
	fields   map[string]string
	file     io.ReadCloser
	fileName string
	fileSize int64
}

func parseChannelMultipartRequest(ctx *gin.Context) (*parsedChannelMultipartRequest, error) {
	reader, err := ctx.Request.MultipartReader()
	if err != nil {
		return nil, err
	}

	out := &parsedChannelMultipartRequest{
		fields: make(map[string]string),
	}

	for {
		part, nextErr := reader.NextPart()
		if nextErr == io.EOF {
			break
		}
		if nextErr != nil {
			return nil, nextErr
		}

		name := strings.TrimSpace(part.FormName())
		if name == "" {
			_ = part.Close()
			continue
		}

		if name == "file" {
			out.file = part
			out.fileName = strings.TrimSpace(part.FileName())
			if out.fileName == "" {
				out.fileName = "upload.bin"
			}

			rawSize := strings.TrimSpace(out.fields["file_size"])
			if rawSize != "" {
				if n, parseErr := strconv.ParseInt(rawSize, 10, 64); parseErr == nil && n > 0 {
					out.fileSize = n
				}
			}

			if out.fileSize <= 0 {
				rawHeaderSize := strings.TrimSpace(part.Header.Get("Content-Length"))
				if rawHeaderSize != "" {
					if n, parseErr := strconv.ParseInt(rawHeaderSize, 10, 64); parseErr == nil && n > 0 {
						out.fileSize = n
					}
				}
			}

			break
		}

		valueBytes, readErr := io.ReadAll(io.LimitReader(part, 1<<20))
		_ = part.Close()
		if readErr != nil {
			return nil, readErr
		}
		out.fields[name] = strings.TrimSpace(string(valueBytes))
	}

	return out, nil
}

func (e *allRoutes) LoadChannelBrowser(r *Route) {
	log := e.log.Named("ChannelBrowser")
	defer log.Info("Loaded channel browser routes")

	r.Engine.GET("/api/channel-browser/status", apiChannelBrowserStatus)
	r.Engine.GET("/api/channel-browser/channels", apiChannelBrowserChannels)
	r.Engine.GET("/api/channel-browser/items", apiChannelBrowserItems)
	r.Engine.POST("/api/channel-browser/playlist", apiChannelBrowserGeneratePlaylist)

	r.Engine.POST("/api/channel-browser/send", apiChannelBrowserSend)
	r.Engine.POST("/api/channel-browser/reply", apiChannelBrowserReply)
	r.Engine.POST("/api/channel-browser/comment", apiChannelBrowserComment)
	r.Engine.POST("/api/channel-browser/edit", apiChannelBrowserEdit)
	r.Engine.POST("/api/channel-browser/delete", apiChannelBrowserDelete)
	r.Engine.POST("/api/channel-browser/upload", apiChannelBrowserUpload)

	r.Engine.GET("/api/channel-browser/thumbnail/:chatID/:messageID", apiChannelBrowserThumbnail)
	r.Engine.GET("/api/channel-browser/download/:chatID/:messageID", apiChannelBrowserDownload)
	r.Engine.GET("/api/channel-browser/download/:chatID/:messageID/:filename", apiChannelBrowserDownload)
	r.Engine.GET("/api/channel-browser/stream/:chatID/:messageID", apiChannelBrowserStream)
	r.Engine.GET("/api/channel-browser/stream/:chatID/:messageID/:filename", apiChannelBrowserStream)
}

func apiChannelBrowserStatus(ctx *gin.Context) {
	svc := userbot.Get()
	ctx.JSON(http.StatusOK, gin.H{
		"enabled":           svc.Enabled(),
		"reason":            svc.DisabledReason(),
		"setup_guide":       svc.SessionGuidePath(),
		"mutations_enabled": svc.MutationEnabled(),
		"allowed_chats":     svc.AllowedChatIDs(),
		"terms_notice":      "Use MTProto userbot only on accounts/chats you control, avoid spam/automation abuse, and keep USERBOT_ENABLE_MUTATIONS disabled unless required.",
	})
}

func apiChannelBrowserChannels(ctx *gin.Context) {
	svc := userbot.Get()
	if !svc.Enabled() {
		ctx.JSON(http.StatusServiceUnavailable, gin.H{"error": svc.DisabledReason()})
		return
	}
	channels, err := svc.ListChannels(100)
	if err != nil {
		ctx.JSON(http.StatusInternalServerError, gin.H{"error": err.Error()})
		return
	}
	ctx.JSON(http.StatusOK, channels)
}

func apiChannelBrowserItems(ctx *gin.Context) {
	svc := userbot.Get()
	if !svc.Enabled() {
		ctx.JSON(http.StatusServiceUnavailable, gin.H{"error": svc.DisabledReason()})
		return
	}

	chatID, err := strconv.ParseInt(ctx.Query("chat_id"), 10, 64)
	if err != nil || chatID == 0 {
		ctx.JSON(http.StatusBadRequest, gin.H{"error": "invalid chat_id"})
		return
	}
	limit, _ := strconv.Atoi(ctx.DefaultQuery("limit", "40"))
	offsetID, _ := strconv.Atoi(ctx.DefaultQuery("offset_id", "0"))
	query := strings.TrimSpace(ctx.Query("q"))

	items, err := svc.ListItems(chatID, query, limit, offsetID)
	if err != nil {
		ctx.JSON(http.StatusBadRequest, gin.H{"error": err.Error()})
		return
	}
	ctx.JSON(http.StatusOK, items)
}

type channelSendPayload struct {
	ChatID  int64  `json:"chat_id"`
	Text    string `json:"text"`
	ReplyTo int    `json:"reply_to"`
}

func apiChannelBrowserSend(ctx *gin.Context) {
	start := time.Now()
	var payload channelSendPayload
	if err := ctx.BindJSON(&payload); err != nil {
		trace.Get().API("POST", "/api/channel-browser/send", http.StatusBadRequest, time.Since(start), map[string]interface{}{"error": err.Error()})
		ctx.JSON(http.StatusBadRequest, gin.H{"error": err.Error()})
		return
	}
	if err := userbot.Get().SendMessage(payload.ChatID, payload.Text, payload.ReplyTo); err != nil {
		trace.Get().API("POST", "/api/channel-browser/send", http.StatusBadRequest, time.Since(start), map[string]interface{}{"chat_id": payload.ChatID, "error": err.Error()})
		ctx.JSON(http.StatusBadRequest, gin.H{"error": err.Error()})
		return
	}
	trace.Get().API("POST", "/api/channel-browser/send", http.StatusOK, time.Since(start), map[string]interface{}{"chat_id": payload.ChatID, "reply_to": payload.ReplyTo})
	ctx.JSON(http.StatusOK, gin.H{"ok": true})
}

func apiChannelBrowserReply(ctx *gin.Context) {
	start := time.Now()
	var payload channelSendPayload
	if err := ctx.BindJSON(&payload); err != nil {
		trace.Get().API("POST", "/api/channel-browser/reply", http.StatusBadRequest, time.Since(start), map[string]interface{}{"error": err.Error()})
		ctx.JSON(http.StatusBadRequest, gin.H{"error": err.Error()})
		return
	}
	if payload.ReplyTo <= 0 {
		trace.Get().API("POST", "/api/channel-browser/reply", http.StatusBadRequest, time.Since(start), map[string]interface{}{"chat_id": payload.ChatID, "error": "reply_to must be > 0"})
		ctx.JSON(http.StatusBadRequest, gin.H{"error": "reply_to must be > 0"})
		return
	}
	if err := userbot.Get().SendMessage(payload.ChatID, payload.Text, payload.ReplyTo); err != nil {
		trace.Get().API("POST", "/api/channel-browser/reply", http.StatusBadRequest, time.Since(start), map[string]interface{}{"chat_id": payload.ChatID, "reply_to": payload.ReplyTo, "error": err.Error()})
		ctx.JSON(http.StatusBadRequest, gin.H{"error": err.Error()})
		return
	}
	trace.Get().API("POST", "/api/channel-browser/reply", http.StatusOK, time.Since(start), map[string]interface{}{"chat_id": payload.ChatID, "reply_to": payload.ReplyTo})
	ctx.JSON(http.StatusOK, gin.H{"ok": true})
}

type channelCommentPayload struct {
	ChatID    int64  `json:"chat_id"`
	MessageID int    `json:"message_id"`
	Text      string `json:"text"`
}

func apiChannelBrowserComment(ctx *gin.Context) {
	start := time.Now()
	var payload channelCommentPayload
	if err := ctx.BindJSON(&payload); err != nil {
		trace.Get().API("POST", "/api/channel-browser/comment", http.StatusBadRequest, time.Since(start), map[string]interface{}{"error": err.Error()})
		ctx.JSON(http.StatusBadRequest, gin.H{"error": err.Error()})
		return
	}
	if payload.MessageID <= 0 {
		trace.Get().API("POST", "/api/channel-browser/comment", http.StatusBadRequest, time.Since(start), map[string]interface{}{"chat_id": payload.ChatID, "error": "message_id must be > 0"})
		ctx.JSON(http.StatusBadRequest, gin.H{"error": "message_id must be > 0"})
		return
	}
	if strings.TrimSpace(payload.Text) == "" {
		trace.Get().API("POST", "/api/channel-browser/comment", http.StatusBadRequest, time.Since(start), map[string]interface{}{"chat_id": payload.ChatID, "message_id": payload.MessageID, "error": "comment text is empty"})
		ctx.JSON(http.StatusBadRequest, gin.H{"error": "comment text is empty"})
		return
	}

	if err := userbot.Get().CommentOnPost(payload.ChatID, payload.MessageID, payload.Text); err != nil {
		trace.Get().API("POST", "/api/channel-browser/comment", http.StatusBadRequest, time.Since(start), map[string]interface{}{"chat_id": payload.ChatID, "message_id": payload.MessageID, "error": err.Error()})
		ctx.JSON(http.StatusBadRequest, gin.H{"error": err.Error()})
		return
	}

	trace.Get().API("POST", "/api/channel-browser/comment", http.StatusOK, time.Since(start), map[string]interface{}{"chat_id": payload.ChatID, "message_id": payload.MessageID})
	ctx.JSON(http.StatusOK, gin.H{"ok": true})
}

type channelEditPayload struct {
	ChatID    int64  `json:"chat_id"`
	MessageID int    `json:"message_id"`
	Text      string `json:"text"`
	SendMode  string `json:"send_mode"`
}

func apiChannelBrowserEdit(ctx *gin.Context) {
	start := time.Now()
	var payload channelEditPayload
	uploadedFileName := ""
	var uploadedFile io.ReadCloser
	uploadedFileSize := int64(0)

	if strings.HasPrefix(strings.ToLower(ctx.ContentType()), "multipart/form-data") {
		parsed, parseErr := parseChannelMultipartRequest(ctx)
		if parseErr != nil {
			trace.Get().API("POST", "/api/channel-browser/edit", http.StatusBadRequest, time.Since(start), map[string]interface{}{"error": parseErr.Error()})
			ctx.JSON(http.StatusBadRequest, gin.H{"error": parseErr.Error()})
			return
		}

		chatID, err := strconv.ParseInt(parsed.fields["chat_id"], 10, 64)
		if err != nil || chatID == 0 {
			trace.Get().API("POST", "/api/channel-browser/edit", http.StatusBadRequest, time.Since(start), map[string]interface{}{"error": "invalid chat_id"})
			ctx.JSON(http.StatusBadRequest, gin.H{"error": "invalid chat_id"})
			return
		}
		messageID, err := strconv.Atoi(parsed.fields["message_id"])
		if err != nil {
			trace.Get().API("POST", "/api/channel-browser/edit", http.StatusBadRequest, time.Since(start), map[string]interface{}{"chat_id": chatID, "error": "invalid message_id"})
			ctx.JSON(http.StatusBadRequest, gin.H{"error": "invalid message_id"})
			return
		}

		payload.ChatID = chatID
		payload.MessageID = messageID
		payload.Text = strings.TrimSpace(parsed.fields["text"])
		payload.SendMode = strings.TrimSpace(strings.ToLower(parsed.fields["send_mode"]))
		if payload.SendMode == "" {
			payload.SendMode = "raw"
		}

		if parsed.file != nil {
			uploadedFile = parsed.file
			uploadedFileName = parsed.fileName
			uploadedFileSize = parsed.fileSize
			if uploadedFileSize <= 0 {
				_ = uploadedFile.Close()
				trace.Get().API("POST", "/api/channel-browser/edit", http.StatusBadRequest, time.Since(start), map[string]interface{}{"chat_id": chatID, "message_id": messageID, "file_name": uploadedFileName, "error": "invalid file_size"})
				ctx.JSON(http.StatusBadRequest, gin.H{"error": "invalid file_size"})
				return
			}
		}
	} else {
		if err := ctx.BindJSON(&payload); err != nil {
			trace.Get().API("POST", "/api/channel-browser/edit", http.StatusBadRequest, time.Since(start), map[string]interface{}{"error": err.Error()})
			ctx.JSON(http.StatusBadRequest, gin.H{"error": err.Error()})
			return
		}
		payload.Text = strings.TrimSpace(payload.Text)
		payload.SendMode = strings.TrimSpace(strings.ToLower(payload.SendMode))
	}

	if payload.MessageID <= 0 {
		trace.Get().API("POST", "/api/channel-browser/edit", http.StatusBadRequest, time.Since(start), map[string]interface{}{"chat_id": payload.ChatID, "error": "message_id must be > 0"})
		ctx.JSON(http.StatusBadRequest, gin.H{"error": "message_id must be > 0"})
		return
	}

	svc := userbot.Get()
	var err error
	if uploadedFile != nil {
		defer uploadedFile.Close()
		err = svc.EditMessageFromReader(payload.ChatID, payload.MessageID, payload.Text, uploadedFile, uploadedFileName, uploadedFileSize, payload.SendMode)
	} else {
		err = svc.EditMessage(payload.ChatID, payload.MessageID, payload.Text, "", payload.SendMode)
	}

	if err != nil {
		trace.Get().API("POST", "/api/channel-browser/edit", http.StatusBadRequest, time.Since(start), map[string]interface{}{"chat_id": payload.ChatID, "message_id": payload.MessageID, "has_file": uploadedFile != nil, "file_name": uploadedFileName, "send_mode": payload.SendMode, "error": err.Error()})
		ctx.JSON(http.StatusBadRequest, gin.H{"error": err.Error()})
		return
	}
	trace.Get().API("POST", "/api/channel-browser/edit", http.StatusOK, time.Since(start), map[string]interface{}{"chat_id": payload.ChatID, "message_id": payload.MessageID, "has_file": uploadedFile != nil, "file_name": uploadedFileName, "send_mode": payload.SendMode})
	ctx.JSON(http.StatusOK, gin.H{"ok": true})
}

type channelDeletePayload struct {
	ChatID    int64 `json:"chat_id"`
	MessageID int   `json:"message_id"`
}

func apiChannelBrowserDelete(ctx *gin.Context) {
	start := time.Now()
	var payload channelDeletePayload
	if err := ctx.BindJSON(&payload); err != nil {
		trace.Get().API("POST", "/api/channel-browser/delete", http.StatusBadRequest, time.Since(start), map[string]interface{}{"error": err.Error()})
		ctx.JSON(http.StatusBadRequest, gin.H{"error": err.Error()})
		return
	}
	if payload.MessageID <= 0 {
		trace.Get().API("POST", "/api/channel-browser/delete", http.StatusBadRequest, time.Since(start), map[string]interface{}{"chat_id": payload.ChatID, "error": "message_id must be > 0"})
		ctx.JSON(http.StatusBadRequest, gin.H{"error": "message_id must be > 0"})
		return
	}
	if err := userbot.Get().DeleteMessage(payload.ChatID, payload.MessageID); err != nil {
		trace.Get().API("POST", "/api/channel-browser/delete", http.StatusBadRequest, time.Since(start), map[string]interface{}{"chat_id": payload.ChatID, "message_id": payload.MessageID, "error": err.Error()})
		ctx.JSON(http.StatusBadRequest, gin.H{"error": err.Error()})
		return
	}
	trace.Get().API("POST", "/api/channel-browser/delete", http.StatusOK, time.Since(start), map[string]interface{}{"chat_id": payload.ChatID, "message_id": payload.MessageID})
	ctx.JSON(http.StatusOK, gin.H{"ok": true})
}

func apiChannelBrowserUpload(ctx *gin.Context) {
	start := time.Now()
	svc := userbot.Get()
	if !svc.Enabled() {
		trace.Get().API("POST", "/api/channel-browser/upload", http.StatusServiceUnavailable, time.Since(start), map[string]interface{}{"error": svc.DisabledReason()})
		ctx.JSON(http.StatusServiceUnavailable, gin.H{"error": svc.DisabledReason()})
		return
	}

	parsed, parseErr := parseChannelMultipartRequest(ctx)
	if parseErr != nil {
		trace.Get().API("POST", "/api/channel-browser/upload", http.StatusBadRequest, time.Since(start), map[string]interface{}{"error": parseErr.Error()})
		ctx.JSON(http.StatusBadRequest, gin.H{"error": parseErr.Error()})
		return
	}

	chatID, err := strconv.ParseInt(parsed.fields["chat_id"], 10, 64)
	if err != nil || chatID == 0 {
		trace.Get().API("POST", "/api/channel-browser/upload", http.StatusBadRequest, time.Since(start), map[string]interface{}{"error": "invalid chat_id"})
		ctx.JSON(http.StatusBadRequest, gin.H{"error": "invalid chat_id"})
		return
	}
	replyTo, _ := strconv.Atoi(parsed.fields["reply_to"])
	caption := parsed.fields["caption"]
	sendMode := strings.TrimSpace(strings.ToLower(parsed.fields["send_mode"]))
	if sendMode == "" {
		sendMode = "raw"
	}

	if parsed.file == nil {
		trace.Get().API("POST", "/api/channel-browser/upload", http.StatusBadRequest, time.Since(start), map[string]interface{}{"chat_id": chatID, "error": "missing file"})
		ctx.JSON(http.StatusBadRequest, gin.H{"error": "missing file"})
		return
	}

	if parsed.fileSize <= 0 {
		_ = parsed.file.Close()
		trace.Get().API("POST", "/api/channel-browser/upload", http.StatusBadRequest, time.Since(start), map[string]interface{}{"chat_id": chatID, "file_name": parsed.fileName, "error": "invalid file_size"})
		ctx.JSON(http.StatusBadRequest, gin.H{"error": "invalid file_size"})
		return
	}
	defer parsed.file.Close()

	if err := svc.UploadDocumentFromReader(chatID, parsed.file, parsed.fileName, parsed.fileSize, caption, replyTo, sendMode); err != nil {
		trace.Get().API("POST", "/api/channel-browser/upload", http.StatusBadRequest, time.Since(start), map[string]interface{}{"chat_id": chatID, "file_name": parsed.fileName, "send_mode": sendMode, "error": err.Error()})
		ctx.JSON(http.StatusBadRequest, gin.H{"error": err.Error()})
		return
	}

	trace.Get().API("POST", "/api/channel-browser/upload", http.StatusOK, time.Since(start), map[string]interface{}{"chat_id": chatID, "file_name": parsed.fileName, "send_mode": sendMode})
	ctx.JSON(http.StatusOK, gin.H{"ok": true})
}

func parseChatAndMessage(ctx *gin.Context) (int64, int, error) {
	chatID, err := strconv.ParseInt(ctx.Param("chatID"), 10, 64)
	if err != nil {
		return 0, 0, fmt.Errorf("invalid chatID")
	}
	messageID, err := strconv.Atoi(ctx.Param("messageID"))
	if err != nil {
		return 0, 0, fmt.Errorf("invalid messageID")
	}
	return chatID, messageID, nil
}

func sanitizeChannelMediaFileNameBase(raw string) string {
	raw = strings.TrimSpace(raw)
	raw = strings.ReplaceAll(raw, "\r", " ")
	raw = strings.ReplaceAll(raw, "\n", " ")
	raw = strings.Join(strings.Fields(raw), " ")
	raw = strings.Trim(raw, ".")
	if raw == "" {
		return ""
	}

	var b strings.Builder
	b.Grow(len(raw))
	for _, r := range raw {
		switch r {
		case '/', '\\', ':', '*', '?', '"', '<', '>', '|':
			b.WriteRune('_')
		default:
			if r < 32 {
				continue
			}
			b.WriteRune(r)
		}
		if b.Len() >= 180 {
			break
		}
	}

	out := strings.TrimSpace(strings.Trim(b.String(), "."))
	if out == "" {
		return ""
	}
	return out
}

func channelMediaExtension(fileName, mimeType string) string {
	ext := strings.TrimSpace(strings.ToLower(filepath.Ext(fileName)))
	if ext != "" {
		return ext
	}

	mimeType = strings.TrimSpace(mimeType)
	if mimeType == "" {
		return ""
	}

	exts, err := mime.ExtensionsByType(mimeType)
	if err != nil || len(exts) == 0 {
		return ""
	}
	return strings.ToLower(strings.TrimSpace(exts[0]))
}

func channelPreferredMediaFileName(caption, fallbackName, mimeType string, messageID int) string {
	base := sanitizeChannelMediaFileNameBase(caption)
	if base == "" {
		base = sanitizeChannelMediaFileNameBase(fallbackName)
	}
	if base == "" {
		base = fmt.Sprintf("message_%d", messageID)
	}
	ext := channelMediaExtension(fallbackName, mimeType)
	if ext != "" && !strings.HasSuffix(strings.ToLower(base), ext) {
		base += ext
	}

	if strings.TrimSpace(base) == "" {
		return "file.bin"
	}
	return base
}

func sanitizePlaylistEntryTitle(raw string) string {
	raw = strings.ReplaceAll(raw, "\r", "")
	lines := strings.Split(raw, "\n")
	kept := make([]string, 0, len(lines))

	for _, line := range lines {
		line = strings.TrimSpace(line)
		if line == "" {
			continue
		}
		lower := strings.ToLower(line)
		if strings.Contains(lower, "t.me/") || strings.Contains(line, "«—") || strings.Contains(line, "—»") {
			continue
		}
		if strings.HasPrefix(lower, "(http") || strings.HasPrefix(lower, "https://") || strings.HasPrefix(lower, "http://") {
			continue
		}
		kept = append(kept, line)
	}

	title := strings.Join(kept, " ")
	title = strings.Join(strings.Fields(title), " ")
	if title == "" {
		title = "Media"
	}
	if len(title) > 200 {
		title = title[:200]
	}
	return title
}

func normalizePlaylistEntryURL(baseHost, raw string) (string, error) {
	value := strings.TrimSpace(strings.ReplaceAll(strings.ReplaceAll(raw, "\r", ""), "\n", ""))
	if value == "" {
		return "", fmt.Errorf("empty url")
	}

	if strings.HasPrefix(value, "/") {
		return strings.TrimRight(baseHost, "/") + value, nil
	}

	parsed, err := url.Parse(value)
	if err != nil {
		return "", err
	}
	if parsed.Scheme != "http" && parsed.Scheme != "https" {
		return "", fmt.Errorf("unsupported scheme")
	}
	if parsed.Host == "" {
		return "", fmt.Errorf("missing host")
	}

	return parsed.String(), nil
}

func nextGeneratedPlaylistFile(dir string) (string, string, error) {
	entries, err := os.ReadDir(dir)
	if err != nil {
		return "", "", err
	}

	maxIdx := 0
	for _, entry := range entries {
		if entry.IsDir() {
			continue
		}
		matches := playlistFileNamePattern.FindStringSubmatch(strings.ToLower(entry.Name()))
		if len(matches) != 2 {
			continue
		}
		n, convErr := strconv.Atoi(matches[1])
		if convErr == nil && n > maxIdx {
			maxIdx = n
		}
	}

	for idx := maxIdx + 1; ; idx++ {
		name := fmt.Sprintf("playlist_%d.m3u8", idx)
		path := filepath.Join(dir, name)
		if _, statErr := os.Stat(path); os.IsNotExist(statErr) {
			return name, path, nil
		} else if statErr != nil {
			return "", "", statErr
		}
	}
}

func writeGeneratedPlaylist(entries []playlistGenerateEntry) (string, int, error) {
	const playlistDir = "playlist"
	if err := os.MkdirAll(playlistDir, 0755); err != nil {
		return "", 0, err
	}

	fileName, filePath, err := nextGeneratedPlaylistFile(playlistDir)
	if err != nil {
		return "", 0, err
	}

	var b strings.Builder
	b.WriteString("#EXTM3U\n")
	for _, entry := range entries {
		b.WriteString("#EXTINF:-1,")
		b.WriteString(entry.Title)
		b.WriteString("\n")
		b.WriteString(entry.URL)
		b.WriteString("\n")
	}

	if err := os.WriteFile(filePath, []byte(b.String()), 0644); err != nil {
		return "", 0, err
	}

	return fileName, len(entries), nil
}

func apiChannelBrowserGeneratePlaylist(ctx *gin.Context) {
	start := time.Now()

	var payload playlistGeneratePayload
	if err := ctx.ShouldBindJSON(&payload); err != nil {
		trace.Get().API("POST", "/api/channel-browser/playlist", http.StatusBadRequest, time.Since(start), map[string]interface{}{"error": err.Error()})
		ctx.JSON(http.StatusBadRequest, gin.H{"error": "invalid payload"})
		return
	}

	baseHost := strings.TrimRight(strings.TrimSpace(config.ValueOf.Host), "/")
	if baseHost == "" {
		scheme := "http"
		if ctx.Request.TLS != nil {
			scheme = "https"
		}
		baseHost = fmt.Sprintf("%s://%s", scheme, ctx.Request.Host)
	}

	normalized := make([]playlistGenerateEntry, 0, len(payload.Entries))
	for _, entry := range payload.Entries {
		title := sanitizePlaylistEntryTitle(entry.Title)
		streamURL, err := normalizePlaylistEntryURL(baseHost, entry.URL)
		if err != nil {
			continue
		}
		normalized = append(normalized, playlistGenerateEntry{Title: title, URL: streamURL})
	}

	if len(normalized) < 2 {
		trace.Get().API("POST", "/api/channel-browser/playlist", http.StatusBadRequest, time.Since(start), map[string]interface{}{"error": "at least two valid entries are required"})
		ctx.JSON(http.StatusBadRequest, gin.H{"error": "at least two valid entries are required"})
		return
	}

	fileName, itemCount, err := writeGeneratedPlaylist(normalized)
	if err != nil {
		trace.Get().API("POST", "/api/channel-browser/playlist", http.StatusInternalServerError, time.Since(start), map[string]interface{}{"error": err.Error()})
		ctx.JSON(http.StatusInternalServerError, gin.H{"error": "failed to create playlist file"})
		return
	}

	playlistURL := fmt.Sprintf("%s/playlist/%s", baseHost, url.PathEscape(fileName))
	trace.Get().API("POST", "/api/channel-browser/playlist", http.StatusOK, time.Since(start), map[string]interface{}{"file_name": fileName, "count": itemCount})
	ctx.JSON(http.StatusOK, gin.H{
		"ok":        true,
		"file_name": fileName,
		"url":       playlistURL,
		"count":     itemCount,
	})
}

func quotedChannelHeaderFilename(fileName string) string {
	clean := strings.ReplaceAll(fileName, "\r", "")
	clean = strings.ReplaceAll(clean, "\n", "")
	clean = strings.ReplaceAll(clean, "\\", "\\\\")
	clean = strings.ReplaceAll(clean, "\"", "\\\"")
	if strings.TrimSpace(clean) == "" {
		return "file.bin"
	}
	return clean
}

func setChannelContentDisposition(ctx *gin.Context, disposition, fileName string) {
	safeName := quotedChannelHeaderFilename(fileName)
	encoded := url.PathEscape(fileName)
	if strings.TrimSpace(encoded) == "" {
		encoded = "file.bin"
	}
	ctx.Header("Content-Disposition", fmt.Sprintf("%s; filename=\"%s\"; filename*=UTF-8''%s", disposition, safeName, encoded))
}

func sanitizeChannelThumbVersion(raw string) string {
	raw = strings.TrimSpace(raw)
	if raw == "" {
		return "legacy"
	}

	var b strings.Builder
	b.Grow(len(raw))
	for _, r := range raw {
		if (r >= 'a' && r <= 'z') ||
			(r >= 'A' && r <= 'Z') ||
			(r >= '0' && r <= '9') ||
			r == '-' ||
			r == '_' {
			b.WriteRune(r)
		}
	}
	if b.Len() == 0 {
		return "legacy"
	}
	return b.String()
}

func channelBrowserThumbnailCachePath(chatID int64, messageID int, version string) string {
	fileName := fmt.Sprintf("%d_%d_%s.jpg", chatID, messageID, sanitizeChannelThumbVersion(version))
	return filepath.Join("cache", "thumbnails", "channel_browser", fileName)
}

func apiChannelBrowserThumbnail(ctx *gin.Context) {
	svc := userbot.Get()
	if !svc.Enabled() {
		ctx.JSON(http.StatusServiceUnavailable, gin.H{"error": svc.DisabledReason()})
		return
	}

	chatID, messageID, err := parseChatAndMessage(ctx)
	if err != nil {
		ctx.JSON(http.StatusBadRequest, gin.H{"error": err.Error()})
		return
	}

	versionToken := sanitizeChannelThumbVersion(ctx.Query("v"))
	cachePath := channelBrowserThumbnailCachePath(chatID, messageID, versionToken)
	if stat, statErr := os.Stat(cachePath); statErr == nil && !stat.IsDir() && stat.Size() > 0 {
		ctx.Header("Cache-Control", "public, max-age=86400")
		ctx.File(cachePath)
		return
	}

	thumbBytes, thumbErr := svc.MessageThumbnail(chatID, messageID)
	if thumbErr != nil {
		ctx.JSON(http.StatusNotFound, gin.H{"error": thumbErr.Error()})
		return
	}

	if mkErr := os.MkdirAll(filepath.Dir(cachePath), 0755); mkErr == nil {
		_ = os.WriteFile(cachePath, thumbBytes, 0644)
	}

	ctx.Header("Cache-Control", "public, max-age=300")
	ctx.Data(http.StatusOK, http.DetectContentType(thumbBytes), thumbBytes)
}

func apiChannelBrowserDownload(ctx *gin.Context) {
	svc := userbot.Get()
	if !svc.Enabled() {
		ctx.JSON(http.StatusServiceUnavailable, gin.H{"error": svc.DisabledReason()})
		return
	}
	chatID, messageID, err := parseChatAndMessage(ctx)
	if err != nil {
		ctx.JSON(http.StatusBadRequest, gin.H{"error": err.Error()})
		return
	}

	file, caption, err := svc.MessageFileWithCaption(chatID, messageID)
	if err != nil {
		ctx.JSON(http.StatusBadRequest, gin.H{"error": err.Error()})
		return
	}
	displayName := channelPreferredMediaFileName(caption, file.FileName, file.MimeType, messageID)

	if file.FileSize == 0 {
		res, err := svc.Client().API().UploadGetFile(ctx, &tg.UploadGetFileRequest{
			Location: file.Location,
			Offset:   0,
			Limit:    1024 * 1024,
		})
		if err != nil {
			ctx.JSON(http.StatusInternalServerError, gin.H{"error": err.Error()})
			return
		}
		result, ok := res.(*tg.UploadFile)
		if !ok {
			ctx.JSON(http.StatusInternalServerError, gin.H{"error": "unexpected upload response"})
			return
		}
		setChannelContentDisposition(ctx, "attachment", displayName)
		ctx.Data(http.StatusOK, file.MimeType, result.GetBytes())
		return
	}

	setChannelContentDisposition(ctx, "attachment", displayName)
	ctx.Header("Content-Type", file.MimeType)
	ctx.Header("Content-Length", strconv.FormatInt(file.FileSize, 10))
	lr, rErr := utils.NewTelegramReader(ctx.Request.Context(), svc.Client(), file.Location, 0, file.FileSize-1, file.FileSize)
	if rErr != nil {
		ctx.JSON(http.StatusInternalServerError, gin.H{"error": rErr.Error()})
		return
	}
	defer lr.Close()
	if _, err := io.CopyN(ctx.Writer, lr, file.FileSize); err != nil {
		trace.Get().Debug("ChannelBrowser", "Download interrupted", map[string]interface{}{"error": err.Error()})
	}
}

func apiChannelBrowserStream(ctx *gin.Context) {
	svc := userbot.Get()
	if !svc.Enabled() {
		ctx.JSON(http.StatusServiceUnavailable, gin.H{"error": svc.DisabledReason()})
		return
	}

	chatID, messageID, err := parseChatAndMessage(ctx)
	if err != nil {
		ctx.JSON(http.StatusBadRequest, gin.H{"error": err.Error()})
		return
	}

	file, caption, err := svc.MessageFileWithCaption(chatID, messageID)
	if err != nil {
		ctx.JSON(http.StatusBadRequest, gin.H{"error": err.Error()})
		return
	}
	displayName := channelPreferredMediaFileName(caption, file.FileName, file.MimeType, messageID)

	if file.FileSize == 0 {
		res, err := svc.Client().API().UploadGetFile(ctx, &tg.UploadGetFileRequest{
			Location: file.Location,
			Offset:   0,
			Limit:    1024 * 1024,
		})
		if err != nil {
			ctx.JSON(http.StatusInternalServerError, gin.H{"error": err.Error()})
			return
		}
		result, ok := res.(*tg.UploadFile)
		if !ok {
			ctx.JSON(http.StatusInternalServerError, gin.H{"error": "unexpected upload response"})
			return
		}
		setChannelContentDisposition(ctx, "inline", displayName)
		ctx.Data(http.StatusOK, file.MimeType, result.GetBytes())
		return
	}

	ctx.Header("Accept-Ranges", "bytes")
	var start, end int64
	rangeHeader := ctx.Request.Header.Get("Range")
	if rangeHeader == "" {
		start = 0
		end = file.FileSize - 1
		ctx.Writer.WriteHeader(http.StatusOK)
	} else {
		ranges, err := range_parser.Parse(file.FileSize, rangeHeader)
		if err != nil {
			ctx.JSON(http.StatusBadRequest, gin.H{"error": err.Error()})
			return
		}
		start = ranges[0].Start
		end = ranges[0].End
		ctx.Header("Content-Range", fmt.Sprintf("bytes %d-%d/%d", start, end, file.FileSize))
		ctx.Writer.WriteHeader(http.StatusPartialContent)
	}

	contentLength := end - start + 1
	mimeType := file.MimeType
	if mimeType == "" {
		mimeType = "application/octet-stream"
	}
	ctx.Header("Content-Type", mimeType)
	ctx.Header("Content-Length", strconv.FormatInt(contentLength, 10))
	setChannelContentDisposition(ctx, "inline", displayName)

	if ctx.Request.Method != "HEAD" {
		lr, rErr := utils.NewTelegramReader(ctx.Request.Context(), svc.Client(), file.Location, start, end, contentLength)
		if rErr != nil {
			trace.Get().Debug("ChannelBrowser", "Stream reader init failed", map[string]interface{}{"error": rErr.Error()})
			return
		}
		defer lr.Close()
		if _, err := io.CopyN(ctx.Writer, lr, contentLength); err != nil {
			trace.Get().Debug("ChannelBrowser", "Stream interrupted", map[string]interface{}{"error": err.Error()})
		}
	}
}
