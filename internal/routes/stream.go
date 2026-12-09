package routes

import (
	"Eien/TeleStreamBot/internal/bot"
	"Eien/TeleStreamBot/internal/trace"
	"Eien/TeleStreamBot/internal/utils"
	"fmt"
	"io"
	"net/http"
	"strconv"

	"github.com/gotd/td/tg"
	range_parser "github.com/quantumsheep/range-parser"
	"go.uber.org/zap"

	"github.com/gin-gonic/gin"
)

var log *zap.Logger

func (e *allRoutes) LoadHome(r *Route) {
	log = e.log.Named("Stream")
	defer log.Info("Loaded stream route")
	r.Engine.GET("/stream/:messageID", getStreamRoute)
	r.Engine.GET("/stream/:messageID/:hash", getStreamRoute)           // Legacy or direct access
	r.Engine.GET("/stream/:messageID/:hash/:filename", getStreamRoute) // Filename for media player display
}

func getStreamRoute(ctx *gin.Context) {
	w := ctx.Writer
	r := ctx.Request

	messageIDParm := ctx.Param("messageID")
	messageID, err := strconv.Atoi(messageIDParm)
	if err != nil {
		http.Error(w, err.Error(), http.StatusBadRequest)
		return
	}

	// Get hash from path parameter first, then fall back to query param
	authHash := ctx.Param("hash")
	if authHash == "" {
		authHash = ctx.Query("hash")
	}
	if authHash == "" {
		http.Error(w, "missing hash param", http.StatusBadRequest)
		return
	}

	worker := bot.GetNextWorker()
	if worker == nil || worker.Client == nil {
		http.Error(w, "no active Telegram bot worker available", http.StatusServiceUnavailable)
		return
	}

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

	// for photo messages
	if file.FileSize == 0 {
		res, err := worker.Client.API().UploadGetFile(ctx, &tg.UploadGetFileRequest{
			Location: file.Location,
			Offset:   0,
			Limit:    1024 * 1024,
		})
		if err != nil {
			http.Error(w, err.Error(), http.StatusInternalServerError)
			return
		}
		result, ok := res.(*tg.UploadFile)
		if !ok {
			http.Error(w, "unexpected response", http.StatusInternalServerError)
			return
		}
		fileBytes := result.GetBytes()
		ctx.Header("Content-Disposition", fmt.Sprintf("inline; filename=\"%s\"", file.FileName))
		if r.Method != "HEAD" {
			ctx.Data(http.StatusOK, file.MimeType, fileBytes)
		}
		return
	}

	ctx.Header("Accept-Ranges", "bytes")
	var start, end int64
	rangeHeader := r.Header.Get("Range")

	if rangeHeader == "" {
		start = 0
		end = file.FileSize - 1
		w.WriteHeader(http.StatusOK)
	} else {
		ranges, err := range_parser.Parse(file.FileSize, r.Header.Get("Range"))
		if err != nil {
			http.Error(w, err.Error(), http.StatusBadRequest)
			return
		}
		start = ranges[0].Start
		end = ranges[0].End
		ctx.Header("Content-Range", fmt.Sprintf("bytes %d-%d/%d", start, end, file.FileSize))
		log.Debug("Content-Range", zap.Int64("start", start), zap.Int64("end", end), zap.Int64("fileSize", file.FileSize))
		w.WriteHeader(http.StatusPartialContent)
	}

	contentLength := end - start + 1
	mimeType := file.MimeType

	if mimeType == "" {
		mimeType = "application/octet-stream"
	}

	ctx.Header("Content-Type", mimeType)
	ctx.Header("Content-Length", strconv.FormatInt(contentLength, 10))

	disposition := "inline"

	if ctx.Query("d") == "true" {
		disposition = "attachment"
	}

	ctx.Header("Content-Disposition", fmt.Sprintf("%s; filename=\"%s\"", disposition, file.FileName))

	// Build per-worker ClientLocation pool so every worker bot uses its own valid file_reference.
	allWorkers := bot.GetAllWorkers()
	pool := make([]utils.ClientLocation, 0, len(allWorkers))
	pool = append(pool, utils.ClientLocation{
		Client:   worker.Client,
		Location: file.Location,
	})
	for _, other := range allWorkers {
		if other == nil || other.Client == nil || other.ID == worker.ID {
			continue
		}
		if otherFile, fErr := utils.FileFromMessage(ctx, other.Client, messageID); fErr == nil && otherFile != nil {
			pool = append(pool, utils.ClientLocation{
				Client:   other.Client,
				Location: otherFile.Location,
			})
		}
	}

	trace.Get().Stream(messageID, contentLength, map[string]interface{}{
		"file_name":      file.FileName,
		"mime_type":      mimeType,
		"start":          start,
		"end":            end,
		"method":         r.Method,
		"active_workers": len(pool),
	})

	if r.Method != "HEAD" {
		lr, err := utils.NewPoolTelegramReader(ctx.Request.Context(), pool, start, end, contentLength)
		if err != nil {
			log.Error("Failed to create stream reader", zap.Error(err))
			return
		}
		defer lr.Close()
		if _, err := io.CopyN(w, lr, contentLength); err != nil {
			// Use Debug level - this error is expected when users seek, close player, or switch quality
			log.Debug("Stream interrupted", zap.Error(err))
		}
	}
}
