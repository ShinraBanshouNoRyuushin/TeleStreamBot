package routes

import (
	"Eien/TeleStreamBot/internal/trace"
	"embed"
	"io/fs"
	"net/http"
	"strings"

	"github.com/gin-gonic/gin"
)

//go:embed static/*
var embeddedStaticFS embed.FS

func (e *allRoutes) LoadUI(r *Route) {
	log := e.log.Named("UI")
	defer log.Info("Loaded UI routes")

	setNoStoreHeaders := func(ctx *gin.Context) {
		ctx.Header("Cache-Control", "no-store, no-cache, must-revalidate, max-age=0")
		ctx.Header("Pragma", "no-cache")
		ctx.Header("Expires", "0")
	}

	r.Engine.Use(func(ctx *gin.Context) {
		p := ctx.Request.URL.Path
		if p == "/ui" || strings.HasPrefix(p, "/static/") {
			setNoStoreHeaders(ctx)
		}
		ctx.Next()
	})

	staticSub, err := fs.Sub(embeddedStaticFS, "static")
	if err != nil {
		log.Warn("Falling back to disk static directory", )
		r.Engine.GET("/ui", func(ctx *gin.Context) {
			setNoStoreHeaders(ctx)
			ctx.File("internal/routes/static/control_room.html")
		})
		r.Engine.Static("/static", "internal/routes/static")
	} else {
		r.Engine.GET("/ui", func(ctx *gin.Context) {
			setNoStoreHeaders(ctx)
			data, readErr := fs.ReadFile(staticSub, "control_room.html")
			if readErr != nil {
				ctx.String(http.StatusInternalServerError, "UI asset missing")
				return
			}
			ctx.Data(http.StatusOK, "text/html; charset=utf-8", data)
		})
		r.Engine.StaticFS("/static", http.FS(staticSub))
	}

	r.Engine.StaticFS("/playlist", gin.Dir("playlist", false))

	// Keep browser diagnostics available even when legacy index routes are disabled.
	r.Engine.POST("/api/diag", apiBrowserDiagUI)
	r.Engine.POST("/api/ui-event", apiUIEvent)
}

func apiBrowserDiagUI(ctx *gin.Context) {
	var payload map[string]interface{}
	if err := ctx.ShouldBindJSON(&payload); err != nil {
		ctx.JSON(http.StatusBadRequest, gin.H{"error": "invalid JSON"})
		return
	}

	trace.Get().Trace("BrowserDiag", "Browser diagnostic report received", map[string]interface{}{
		"userAgent":      payload["userAgent"],
		"platform":       payload["platform"],
		"url":            payload["url"],
		"connectionType": payload["connectionType"],
		"totalResources": payload["totalResources"],
		"anomalies":      payload["anomalies"],
	})

	if nav, ok := payload["navigation"].(map[string]interface{}); ok {
		trace.Get().Trace("BrowserDiag", "Navigation timing", nav)
	}
	if arr, ok := payload["appResources"].([]interface{}); ok {
		for _, item := range arr {
			if res, ok := item.(map[string]interface{}); ok {
				trace.Get().Trace("BrowserDiag", "App resource", res)
			}
		}
	}
	if arr, ok := payload["cdnResources"].([]interface{}); ok {
		for _, item := range arr {
			if res, ok := item.(map[string]interface{}); ok {
				trace.Get().Trace("BrowserDiag", "CDN resource", res)
			}
		}
	}

	ctx.JSON(http.StatusOK, gin.H{"ok": true})
}

func apiUIEvent(ctx *gin.Context) {
	var payload map[string]interface{}
	if err := ctx.ShouldBindJSON(&payload); err != nil {
		ctx.JSON(http.StatusBadRequest, gin.H{"error": "invalid JSON"})
		return
	}
	trace.Get().Trace("BrowserInput", "UI event", payload)
	ctx.JSON(http.StatusOK, gin.H{"ok": true})
}
