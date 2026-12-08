package routes

import (
	"Eien/TeleStreamBot/config"
	"Eien/TeleStreamBot/internal/bot"
	"Eien/TeleStreamBot/internal/trace"
	"Eien/TeleStreamBot/internal/utils"
	"context"
	"fmt"
	"io"
	"net/http"
	"os/exec"
	"strconv"
	"strings"
	"sync"
	"time"

	"github.com/gin-gonic/gin"
	"go.uber.org/zap"
)

var transcodeLog *zap.Logger

// Active transcode sessions for cleanup
var (
	activeTranscodes   = make(map[string]*exec.Cmd)
	activeTranscodesMu sync.Mutex
)

func (e *allRoutes) LoadTranscodeRoute(r *Route) {
	transcodeLog = e.log.Named("Transcode")
	defer transcodeLog.Info("Loaded transcode route")

	// Check if FFmpeg is available (checks ./ffmpeg/bin/ first, then PATH)
	ffmpegPath := utils.GetFFmpegPath()
	if ffmpegPath == "" {
		transcodeLog.Warn("FFmpeg not found - transcoding will be disabled")
	} else {
		transcodeLog.Info("FFmpeg found - transcoding enabled", zap.String("path", ffmpegPath))
	}

	r.Engine.GET("/transcode/:messageID/:hash", getTranscodeRoute)
	r.Engine.GET("/transcode/:messageID/:hash/:filename", getTranscodeRoute)
	r.Engine.GET("/api/transcode/check", checkFFmpegAvailable)
}

// checkFFmpegAvailable returns whether FFmpeg is available for transcoding
func checkFFmpegAvailable(ctx *gin.Context) {
	ctx.JSON(http.StatusOK, gin.H{
		"available": utils.IsFFmpegAvailable(),
		"path":      utils.GetFFmpegPath(),
	})
}

func getTranscodeRoute(ctx *gin.Context) {
	w := ctx.Writer
	r := ctx.Request

	// Check if FFmpeg is available
	ffmpegPath := utils.GetFFmpegPath()
	if ffmpegPath == "" {
		ctx.JSON(http.StatusServiceUnavailable, gin.H{
			"error":   "FFmpeg not available",
			"message": "Server-side transcoding requires FFmpeg to be installed",
		})
		return
	}

	messageIDParam := ctx.Param("messageID")
	messageID, err := strconv.Atoi(messageIDParam)
	if err != nil {
		http.Error(w, err.Error(), http.StatusBadRequest)
		return
	}

	authHash := ctx.Param("hash")
	if authHash == "" {
		authHash = ctx.Query("hash")
	}
	if authHash == "" {
		http.Error(w, "missing hash param", http.StatusBadRequest)
		return
	}

	worker := bot.GetNextWorker()

	file, err := utils.FileFromMessage(ctx, worker.Client, messageID)
	if err != nil {
		http.Error(w, err.Error(), http.StatusBadRequest)
		return
	}

	expectedHash := utils.PackFile(
		file.FileName,
		file.FileSize,
		file.MimeType,
		file.ID,
	)
	if !utils.CheckHash(authHash, expectedHash) {
		http.Error(w, "invalid hash", http.StatusBadRequest)
		return
	}

	// Get transcoding parameters
	videoCodec := ctx.DefaultQuery("vcodec", "libx264")
	audioCodec := ctx.DefaultQuery("acodec", "aac")
	videoBitrate := ctx.DefaultQuery("vb", "2000k")
	audioBitrate := ctx.DefaultQuery("ab", "192k")
	resolution := ctx.DefaultQuery("res", "") // e.g., "1280x720"
	preset := ctx.DefaultQuery("preset", "veryfast")
	startTime := ctx.DefaultQuery("ss", "") // Seek position

	// Build the original stream URL for FFmpeg to read from
	streamURL := fmt.Sprintf("http://127.0.0.1:%d/stream/%d/%s/%s",
		config.ValueOf.Port,
		messageID,
		authHash,
		file.FileName,
	)

	// Build FFmpeg arguments for transcoding
	args := []string{
		"-hide_banner",
		"-loglevel", "error",
	}

	// Add seek position if specified
	if startTime != "" {
		args = append(args, "-ss", startTime)
	}

	args = append(args,
		"-i", streamURL,
		"-c:v", videoCodec,
		"-c:a", audioCodec,
		"-b:v", videoBitrate,
		"-b:a", audioBitrate,
		"-preset", preset,
		"-profile:v", "main", // Use Main profile for better compatibility
		"-level", "4.0",
		"-pix_fmt", "yuv420p", // 8-bit for compatibility
		"-movflags", "frag_keyframe+empty_moov+faststart",
		"-g", "30", // Keyframe interval
	)

	// Add resolution scaling if specified
	if resolution != "" {
		args = append(args, "-vf", fmt.Sprintf("scale=%s", strings.ReplaceAll(resolution, "x", ":")))
	}

	// Output to stdout as fragmented MP4
	args = append(args, "-f", "mp4", "pipe:1")

	transcodeLog.Info("Starting transcode",
		zap.String("file", file.FileName),
		zap.String("vcodec", videoCodec),
		zap.String("acodec", audioCodec),
		zap.String("resolution", resolution),
	)
	trace.Get().Stream(messageID, file.FileSize, map[string]interface{}{
		"operation":  "transcode",
		"file_name":  file.FileName,
		"vcodec":     videoCodec,
		"acodec":     audioCodec,
		"resolution": resolution,
	})

	// Create cancelable context
	transcodeCtx, cancel := context.WithCancel(r.Context())
	defer cancel()

	// Start FFmpeg process
	cmd := exec.CommandContext(transcodeCtx, ffmpegPath, args...)

	stdout, err := cmd.StdoutPipe()
	if err != nil {
		transcodeLog.Error("Failed to create stdout pipe", zap.Error(err))
		http.Error(w, "Transcode error", http.StatusInternalServerError)
		return
	}

	stderr, err := cmd.StderrPipe()
	if err != nil {
		transcodeLog.Error("Failed to create stderr pipe", zap.Error(err))
		http.Error(w, "Transcode error", http.StatusInternalServerError)
		return
	}

	// Track active transcode for cleanup
	sessionID := fmt.Sprintf("%d-%s-%d", messageID, authHash[:8], time.Now().UnixNano())
	activeTranscodesMu.Lock()
	activeTranscodes[sessionID] = cmd
	activeTranscodesMu.Unlock()

	defer func() {
		activeTranscodesMu.Lock()
		delete(activeTranscodes, sessionID)
		activeTranscodesMu.Unlock()
	}()

	if err := cmd.Start(); err != nil {
		transcodeLog.Error("Failed to start FFmpeg", zap.Error(err))
		http.Error(w, "Transcode error", http.StatusInternalServerError)
		return
	}

	// Log stderr in background
	go func() {
		errOutput, _ := io.ReadAll(stderr)
		if len(errOutput) > 0 {
			transcodeLog.Debug("FFmpeg stderr", zap.String("output", string(errOutput)))
		}
	}()

	// Set headers for streaming
	ctx.Header("Content-Type", "video/mp4")
	ctx.Header("Transfer-Encoding", "chunked")
	ctx.Header("Cache-Control", "no-cache")
	ctx.Header("Connection", "keep-alive")
	w.WriteHeader(http.StatusOK)

	// Stream transcoded output to client
	buf := make([]byte, 32*1024) // 32KB buffer
	for {
		n, err := stdout.Read(buf)
		if n > 0 {
			if _, writeErr := w.Write(buf[:n]); writeErr != nil {
				transcodeLog.Debug("Client disconnected", zap.Error(writeErr))
				cancel() // Cancel FFmpeg
				break
			}
			w.(http.Flusher).Flush()
		}
		if err != nil {
			if err != io.EOF {
				transcodeLog.Debug("Read error", zap.Error(err))
			}
			break
		}
	}

	// Wait for FFmpeg to finish
	cmd.Wait()
	transcodeLog.Debug("Transcode finished", zap.String("file", file.FileName))
}

// CleanupTranscodes kills all active transcode processes (call on shutdown)
func CleanupTranscodes() {
	activeTranscodesMu.Lock()
	defer activeTranscodesMu.Unlock()

	for id, cmd := range activeTranscodes {
		if cmd.Process != nil {
			cmd.Process.Kill()
			transcodeLog.Info("Killed transcode process", zap.String("session", id))
		}
	}
}
