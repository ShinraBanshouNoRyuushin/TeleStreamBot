package routes

import (
	"Eien/TeleStreamBot/internal/broadcast"
	"Eien/TeleStreamBot/internal/console"
	"Eien/TeleStreamBot/internal/trace"
	"context"
	"encoding/json"
	"fmt"
	"net/http"
	"os"
	"path/filepath"
	"runtime"
	"sync"
	"sync/atomic"
	"time"

	"github.com/gin-gonic/gin"
	"nhooyr.io/websocket"
)

// WebSocket Hub manages all connected clients
type WSHub struct {
	clients    map[*WSClient]bool
	broadcast  chan []byte
	register   chan *WSClient
	unregister chan *WSClient
	mu         sync.RWMutex
}

// WebSocket Client represents a single connection
type WSClient struct {
	hub  *WSHub
	conn *websocket.Conn
	send chan []byte
}

// WSMessage is the message format for WebSocket communication
type WSMessage struct {
	Type string      `json:"type"`
	Data interface{} `json:"data"`
}

// Global hub instance
var wsHub *WSHub
var hubOnce sync.Once

// Metrics tracking
var (
	totalRequests int64
	activeStreams int64
	startTime     = time.Now()
)

// GetWSHub returns the singleton WebSocket hub
func GetWSHub() *WSHub {
	hubOnce.Do(func() {
		wsHub = &WSHub{
			clients:    make(map[*WSClient]bool),
			broadcast:  make(chan []byte, 256),
			register:   make(chan *WSClient),
			unregister: make(chan *WSClient),
		}
		go wsHub.run()
	})
	return wsHub
}

// Run starts the hub's main loop
func (h *WSHub) run() {
	for {
		select {
		case client := <-h.register:
			h.mu.Lock()
			h.clients[client] = true
			h.mu.Unlock()
			trace.Get().Trace("WebSocket", "Client connected", map[string]interface{}{
				"total_clients": len(h.clients),
			})

		case client := <-h.unregister:
			h.mu.Lock()
			if _, ok := h.clients[client]; ok {
				delete(h.clients, client)
				close(client.send)
			}
			h.mu.Unlock()
			trace.Get().Trace("WebSocket", "Client disconnected", map[string]interface{}{
				"total_clients": len(h.clients),
			})

		case message := <-h.broadcast:
			h.mu.RLock()
			for client := range h.clients {
				select {
				case client.send <- message:
				default:
					// Client buffer full, skip this message
				}
			}
			h.mu.RUnlock()
		}
	}
}

// Broadcast sends a message to all connected clients
func (h *WSHub) Broadcast(msgType string, data interface{}) {
	msg := WSMessage{Type: msgType, Data: data}
	jsonData, err := json.Marshal(msg)
	if err != nil {
		return
	}

	select {
	case h.broadcast <- jsonData:
	default:
		// Broadcast channel full, skip
	}
}

// BroadcastMediaAdded notifies all clients of new media
func BroadcastMediaAdded(fileName string, id int64) {
	GetWSHub().Broadcast("media_added", map[string]interface{}{
		"file_name": fileName,
		"id":        id,
	})
}

// BroadcastMediaDeleted notifies all clients of deleted media
func BroadcastMediaDeleted(id int) {
	GetWSHub().Broadcast("media_deleted", map[string]interface{}{
		"id": id,
	})
}

// BroadcastLog sends a log message to all clients
func BroadcastLog(message, level string) {
	GetWSHub().Broadcast("log", map[string]interface{}{
		"message": message,
		"level":   level,
	})
}

// IncrementRequests increments the total request counter
func IncrementRequests() {
	atomic.AddInt64(&totalRequests, 1)
}

// IncrementStreams increments active streams counter
func IncrementStreams() {
	atomic.AddInt64(&activeStreams, 1)
}

// DecrementStreams decrements active streams counter
func DecrementStreams() {
	atomic.AddInt64(&activeStreams, -1)
}

// LoadWebSocket sets up WebSocket routes
func (e *allRoutes) LoadWebSocket(r *Route) {
	log := e.log.Named("WebSocket")
	defer log.Info("Loaded WebSocket routes")

	// Initialize the hub
	hub := GetWSHub()

	// Register the broadcast function with the broadcast package
	broadcast.SetBroadcastFunc(hub.Broadcast)

	// Register the broadcast function with the console capture system
	// so every stdout/stderr line is streamed to all WebSocket clients.
	console.Get().SetBroadcastFunc(hub.Broadcast)

	// WebSocket endpoint
	r.Engine.GET("/ws", handleWebSocket)

	// Console history endpoint — returns all captured terminal output
	// so that page refreshes don't lose any output history.
	r.Engine.GET("/api/console", handleConsoleHistory)

	// Metrics endpoint
	r.Engine.GET("/api/metrics", handleMetrics)

	// Integrity metrics endpoint — reads parent-written JSON
	r.Engine.GET("/api/integrity", handleIntegrity)

	// Active streams endpoint
	r.Engine.GET("/api/active-streams", handleGetActiveStreams)
}

func handleWebSocket(ctx *gin.Context) {
	conn, err := websocket.Accept(ctx.Writer, ctx.Request, &websocket.AcceptOptions{
		InsecureSkipVerify: true, // Allow connections from any origin
	})
	if err != nil {
		ctx.JSON(http.StatusInternalServerError, gin.H{"error": "Failed to upgrade connection"})
		return
	}

	client := &WSClient{
		hub:  GetWSHub(),
		conn: conn,
		send: make(chan []byte, 256),
	}

	client.hub.register <- client

	// Use background context for long-lived WebSocket connection
	wsCtx := context.Background()

	// Start goroutines for reading and writing
	go client.writePump(wsCtx)
	go client.readPump(wsCtx)
}

func (c *WSClient) writePump(ctx context.Context) {
	defer func() {
		c.conn.Close(websocket.StatusNormalClosure, "")
	}()

	for {
		select {
		case message, ok := <-c.send:
			if !ok {
				return
			}
			err := c.conn.Write(ctx, websocket.MessageText, message)
			if err != nil {
				return
			}
		case <-ctx.Done():
			return
		}
	}
}

func (c *WSClient) readPump(ctx context.Context) {
	defer func() {
		c.hub.unregister <- c
		c.conn.Close(websocket.StatusNormalClosure, "")
	}()

	for {
		_, data, err := c.conn.Read(ctx)
		if err != nil {
			return
		}
		// Process incoming messages for playback tracking
		c.handleIncomingMessage(data)
	}
}

// handleIncomingMessage processes messages received from clients
func (c *WSClient) handleIncomingMessage(data []byte) {
	var msg struct {
		Type    string          `json:"type"`
		Payload json.RawMessage `json:"payload"`
	}
	if err := json.Unmarshal(data, &msg); err != nil {
		return
	}

	switch msg.Type {
	case "playback_status":
		var status PlaybackStatusPayload
		if err := json.Unmarshal(msg.Payload, &status); err != nil {
			return
		}
		session := &PlaybackSession{
			SessionID:    status.SessionID,
			MediaID:      status.MediaID,
			FileName:     status.FileName,
			Title:        status.Title,
			CurrentTime:  status.CurrentTime,
			Duration:     status.Duration,
			Paused:       status.Paused,
			Ended:        status.Ended,
			Volume:       status.Volume,
			Muted:        status.Muted,
			PlaybackRate: status.PlaybackRate,
			BufferedPct:  status.BufferedPct,
			Fullscreen:   status.Fullscreen,
		}
		UpdatePlaybackSession(session)

	case "session_end":
		var data struct {
			SessionID string `json:"session_id"`
		}
		if err := json.Unmarshal(msg.Payload, &data); err != nil {
			return
		}
		RemovePlaybackSession(data.SessionID)

	case "ping":
		// Respond with pong
		pongMsg, _ := json.Marshal(WSMessage{Type: "pong", Data: nil})
		c.send <- pongMsg
	}
}

// PlaybackStatusPayload represents playback status data from client
type PlaybackStatusPayload struct {
	SessionID    string  `json:"session_id"`
	MediaID      int     `json:"media_id"`
	FileName     string  `json:"file_name,omitempty"`
	Title        string  `json:"title,omitempty"`
	CurrentTime  float64 `json:"current_time"`
	Duration     float64 `json:"duration"`
	Paused       bool    `json:"paused"`
	Ended        bool    `json:"ended"`
	Volume       float64 `json:"volume"`
	Muted        bool    `json:"muted"`
	PlaybackRate float64 `json:"playback_rate"`
	BufferedPct  float64 `json:"buffered_percent"`
	Fullscreen   bool    `json:"fullscreen"`
}

func handleMetrics(ctx *gin.Context) {
	IncrementRequests()

	var memStats runtime.MemStats
	runtime.ReadMemStats(&memStats)

	uptime := time.Since(startTime)
	uptimeStr := formatDurationWS(uptime)

	// Get active playback sessions
	playbackSessions := GetActiveSessions()

	metrics := gin.H{
		"memory_used":      formatBytes(memStats.Alloc),
		"memory_sys":       formatBytes(memStats.Sys),
		"goroutines":       runtime.NumGoroutine(),
		"total_requests":   atomic.LoadInt64(&totalRequests),
		"active_streams":   atomic.LoadInt64(&activeStreams),
		"active_playbacks": len(playbackSessions),
		"uptime":           uptimeStr,
		"uptime_seconds":   int64(uptime.Seconds()),
		"gc_runs":          memStats.NumGC,
		"heap_objects":     memStats.HeapObjects,
	}

	ctx.JSON(http.StatusOK, metrics)
}

// handleGetActiveStreams returns all active playback sessions
func handleGetActiveStreams(ctx *gin.Context) {
	sessions := GetActiveSessions()
	ctx.JSON(http.StatusOK, gin.H{
		"count":    len(sessions),
		"sessions": sessions,
	})
}

// handleIntegrity reads the integrity state JSON written by the parent
// process and returns it to the client.
func handleIntegrity(ctx *gin.Context) {
	data, err := os.ReadFile(filepath.Join("cache", "integrity.json"))
	if err != nil {
		// No integrity data yet (parent hasn't written it)
		ctx.JSON(http.StatusOK, gin.H{
			"db_status":             "Waiting…",
			"log_status":            "Waiting…",
			"last_check":            "--",
			"db_recreations":        0,
			"corruption_events":     0,
			"corruption_timestamps": []string{},
			"corrupted_logs":        0,
			"total_checks":          0,
			"server_restarts":       0,
			"summary":               "Waiting for first check…",
		})
		return
	}

	// Return raw JSON (already properly structured by parent)
	ctx.Data(http.StatusOK, "application/json", data)
}

func formatBytes(bytes uint64) string {
	const unit = 1024
	if bytes < unit {
		return fmt.Sprintf("%d B", bytes)
	}
	div, exp := int64(unit), 0
	for n := bytes / unit; n >= unit; n /= unit {
		div *= unit
		exp++
	}
	return fmt.Sprintf("%.1f %cB", float64(bytes)/float64(div), "KMGTPE"[exp])
}

func formatDurationWS(d time.Duration) string {
	d = d.Round(time.Second)
	h := d / time.Hour
	d -= h * time.Hour
	m := d / time.Minute
	d -= m * time.Minute
	s := d / time.Second

	if h > 24 {
		days := h / 24
		h = h % 24
		return fmt.Sprintf("%dd %dh %dm", days, h, m)
	}
	return fmt.Sprintf("%dh %dm %ds", h, m, s)
}

// handleConsoleHistory returns all captured terminal output lines.
// Query params:
//
//	?since=<ISO timestamp> — return only lines newer than the given timestamp
//
// This endpoint is called by the web UI on page load / reconnect so that
// the full terminal history is preserved across refreshes.
func handleConsoleHistory(ctx *gin.Context) {
	since := ctx.Query("since")
	var lines []console.ConsoleLine
	if since != "" {
		lines = console.Get().LinesSince(since)
	} else {
		lines = console.Get().Lines()
	}
	ctx.JSON(http.StatusOK, gin.H{
		"lines": lines,
		"count": len(lines),
	})
}
