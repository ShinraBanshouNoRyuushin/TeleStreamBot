package broadcast

import (
	"encoding/json"
	"sync"
)

// WSMessage is the message format for WebSocket communication
type WSMessage struct {
	Type string      `json:"type"`
	Data interface{} `json:"data"`
}

// BroadcastFunc is a function that broadcasts a message to all connected WebSocket clients
type BroadcastFunc func(msgType string, data interface{})

// Global broadcast function that will be set by the routes package
var broadcastFn BroadcastFunc
var mu sync.RWMutex

// SetBroadcastFunc sets the broadcast function (called by routes package)
func SetBroadcastFunc(fn BroadcastFunc) {
	mu.Lock()
	defer mu.Unlock()
	broadcastFn = fn
}

// Broadcast sends a message to all connected WebSocket clients
func Broadcast(msgType string, data interface{}) {
	mu.RLock()
	fn := broadcastFn
	mu.RUnlock()

	if fn != nil {
		fn(msgType, data)
	}
}

// BroadcastMediaAdded notifies all clients of new media
func BroadcastMediaAdded(fileName string, id int64) {
	Broadcast("media_added", map[string]interface{}{
		"file_name": fileName,
		"id":        id,
	})
}

// BroadcastMediaDeleted notifies all clients of deleted media
func BroadcastMediaDeleted(id int) {
	Broadcast("media_deleted", map[string]interface{}{
		"id": id,
	})
}

// BroadcastLog sends a log message to all clients
func BroadcastLog(message, level string) {
	Broadcast("log", map[string]interface{}{
		"message": message,
		"level":   level,
	})
}

// ToJSON converts a message to JSON bytes
func ToJSON(msgType string, data interface{}) ([]byte, error) {
	msg := WSMessage{Type: msgType, Data: data}
	return json.Marshal(msg)
}
