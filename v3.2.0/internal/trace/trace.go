package trace

import (
	"Eien/TeleStreamBot/internal/logutil"
	"fmt"
	"os"
	"path/filepath"
	"runtime"
	"sync"
	"time"

	"go.uber.org/zap"
	"go.uber.org/zap/zapcore"
)

// TraceLogger is a centralized logging system at TRACE level
type TraceLogger struct {
	zapLogger  *zap.Logger
	fileCore   zapcore.Core
	writer     *logutil.RotatingWriter
	mu         sync.Mutex
	enabled    bool
	logPath    string
	startTime  time.Time
	eventCount int64
}

var (
	globalLogger *TraceLogger
	once         sync.Once
)

// LogLevel constants
const (
	LevelTrace = "TRACE"
	LevelDebug = "DEBUG"
	LevelInfo  = "INFO"
	LevelWarn  = "WARN"
	LevelError = "ERROR"
	LevelFatal = "FATAL"
)

// LevelTraceZap is a custom zapcore.Level for TRACE (below Debug which is -1).
// This allows TRACE entries to be distinguished from DEBUG in the trace log file.
var LevelTraceZap = zapcore.Level(-2)

// traceLevelEncoder encodes LevelTraceZap as "TRACE", delegates all others to CapitalLevelEncoder
func traceLevelEncoder(l zapcore.Level, enc zapcore.PrimitiveArrayEncoder) {
	if l == LevelTraceZap {
		enc.AppendString("TRACE")
	} else {
		zapcore.CapitalLevelEncoder(l, enc)
	}
}

// Init initializes the global trace logger
func Init(logDir string) error {
	var initErr error
	once.Do(func() {
		globalLogger, initErr = NewTraceLogger(logDir)
	})
	return initErr
}

// NewTraceLogger creates a new trace logger
func NewTraceLogger(logDir string) (*TraceLogger, error) {
	// Create logs directory if it doesn't exist
	if err := os.MkdirAll(logDir, 0755); err != nil {
		return nil, fmt.Errorf("failed to create log directory: %w", err)
	}

	// Create rotating log file with timestamp
	timestamp := time.Now().Format("2006-01-02_15-04-05")
	logPath := filepath.Join(logDir, fmt.Sprintf("tsb_trace_%s.log", timestamp))

	writer, err := logutil.NewRotatingWriter(logPath, logutil.DefaultMaxFileSize)
	if err != nil {
		return nil, fmt.Errorf("failed to create log file: %w", err)
	}

	// Configure file encoder (JSON with full details for trace)
	fileEncoderConfig := zapcore.EncoderConfig{
		TimeKey:        "ts",
		LevelKey:       "level",
		NameKey:        "logger",
		CallerKey:      "caller",
		FunctionKey:    "func",
		MessageKey:     "msg",
		StacktraceKey:  "stacktrace",
		LineEnding:     zapcore.DefaultLineEnding,
		EncodeLevel:    traceLevelEncoder,
		EncodeTime:     zapcore.ISO8601TimeEncoder,
		EncodeDuration: zapcore.StringDurationEncoder,
		EncodeCaller:   zapcore.ShortCallerEncoder,
	}

	// File: ALL levels (TRACE/DEBUG/INFO/WARN/ERROR) go to file only
	// Console output is handled by the main zap logger, not the trace logger
	fileCore := zapcore.NewCore(
		zapcore.NewJSONEncoder(fileEncoderConfig),
		zapcore.AddSync(writer),
		LevelTraceZap, // Custom TRACE level — captures everything including TRACE
	)

	// TRACE logger writes only to file - console is handled by main logger
	zapLogger := zap.New(fileCore)

	logger := &TraceLogger{
		zapLogger:  zapLogger,
		fileCore:   fileCore,
		writer:     writer,
		enabled:    true,
		logPath:    logPath,
		startTime:  time.Now(),
		eventCount: 0,
	}

	logger.Info("TraceLogger", "Trace logging initialized", map[string]interface{}{
		"log_path":   logPath,
		"start_time": logger.startTime.Format(time.RFC3339),
	})

	return logger, nil
}

// Get returns the global trace logger
func Get() *TraceLogger {
	if globalLogger == nil {
		// Fallback - initialize with default path
		Init("logs")
	}
	return globalLogger
}

// log is the internal logging method
func (t *TraceLogger) log(level, component, message string, fields map[string]interface{}) {
	if t == nil || !t.enabled {
		return
	}

	t.mu.Lock()
	t.eventCount++
	eventNum := t.eventCount
	t.mu.Unlock()

	// Get caller info
	_, file, line, _ := runtime.Caller(2)
	file = filepath.Base(file)

	// Build zap fields for file logging (full details)
	zapFields := []zap.Field{
		zap.String("component", component),
		zap.Int64("event_num", eventNum),
		zap.String("source", fmt.Sprintf("%s:%d", file, line)),
		zap.Duration("uptime", time.Since(t.startTime)),
	}

	for k, v := range fields {
		zapFields = append(zapFields, zap.Any(k, v))
	}

	// For TRACE/DEBUG levels, only log to file (zap will filter based on level)
	// For INFO+, log with just the message (fields go to file only via JSON encoder)
	switch level {
	case LevelTrace:
		// TRACE level — custom level below DEBUG, file only
		t.zapLogger.Log(LevelTraceZap, message, zapFields...)
	case LevelDebug:
		t.zapLogger.Debug(message, zapFields...)
	case LevelInfo:
		t.zapLogger.Info(message, zapFields...)
	case LevelWarn:
		t.zapLogger.Warn(message, zapFields...)
	case LevelError:
		t.zapLogger.Error(message, zapFields...)
	case LevelFatal:
		t.zapLogger.Fatal(message, zapFields...)
	default:
		t.zapLogger.Debug(message, zapFields...)
	}
}

// Trace logs at TRACE level (most verbose)
func (t *TraceLogger) Trace(component, message string, fields map[string]interface{}) {
	t.log(LevelTrace, component, message, fields)
}

// Debug logs at DEBUG level
func (t *TraceLogger) Debug(component, message string, fields map[string]interface{}) {
	t.log(LevelDebug, component, message, fields)
}

// Info logs at INFO level
func (t *TraceLogger) Info(component, message string, fields map[string]interface{}) {
	t.log(LevelInfo, component, message, fields)
}

// Warn logs at WARN level
func (t *TraceLogger) Warn(component, message string, fields map[string]interface{}) {
	t.log(LevelWarn, component, message, fields)
}

// Error logs at ERROR level
func (t *TraceLogger) Error(component, message string, fields map[string]interface{}) {
	t.log(LevelError, component, message, fields)
}

// Fatal logs at FATAL level and exits
func (t *TraceLogger) Fatal(component, message string, fields map[string]interface{}) {
	t.log(LevelFatal, component, message, fields)
}

// API traces HTTP API calls
func (t *TraceLogger) API(method, path string, statusCode int, duration time.Duration, fields map[string]interface{}) {
	if fields == nil {
		fields = make(map[string]interface{})
	}
	fields["method"] = method
	fields["path"] = path
	fields["status_code"] = statusCode
	fields["duration_ms"] = duration.Milliseconds()
	t.log(LevelTrace, "API", fmt.Sprintf("%s %s -> %d", method, path, statusCode), fields)
}

// StorageTrace logs storage-index operations (legacy compatibility)
func (t *TraceLogger) DB(operation, table string, rowsAffected int64, duration time.Duration, fields map[string]interface{}) {
	if fields == nil {
		fields = make(map[string]interface{})
	}
	fields["operation"] = operation
	fields["table"] = table
	fields["rows_affected"] = rowsAffected
	fields["duration_ms"] = duration.Milliseconds()
	t.log(LevelTrace, "Storage", fmt.Sprintf("%s on %s", operation, table), fields)
}

// Telegram traces Telegram bot operations
func (t *TraceLogger) Telegram(operation string, chatID int64, messageID int, fields map[string]interface{}) {
	if fields == nil {
		fields = make(map[string]interface{})
	}
	fields["chat_id"] = chatID
	fields["message_id"] = messageID
	t.log(LevelTrace, "Telegram", operation, fields)
}

// Stream traces streaming operations
func (t *TraceLogger) Stream(messageID int, bytesServed int64, fields map[string]interface{}) {
	if fields == nil {
		fields = make(map[string]interface{})
	}
	fields["message_id"] = messageID
	fields["bytes_served"] = bytesServed
	t.log(LevelTrace, "Stream", fmt.Sprintf("Streaming message %d", messageID), fields)
}

// Playlist traces playlist operations
func (t *TraceLogger) Playlist(operation, playlistID string, itemCount int, fields map[string]interface{}) {
	if fields == nil {
		fields = make(map[string]interface{})
	}
	fields["playlist_id"] = playlistID
	fields["item_count"] = itemCount
	t.log(LevelTrace, "Playlist", operation, fields)
}

// Close closes the trace logger
func (t *TraceLogger) Close() error {
	if t == nil {
		return nil
	}
	t.mu.Lock()
	defer t.mu.Unlock()

	t.enabled = false
	if t.zapLogger != nil {
		t.zapLogger.Sync()
	}
	if t.writer != nil {
		return t.writer.Close()
	}
	return nil
}

// GetStats returns logging statistics
func (t *TraceLogger) GetStats() map[string]interface{} {
	if t == nil {
		return nil
	}
	t.mu.Lock()
	defer t.mu.Unlock()

	return map[string]interface{}{
		"log_path":    t.logPath,
		"start_time":  t.startTime.Format(time.RFC3339),
		"uptime":      time.Since(t.startTime).String(),
		"event_count": t.eventCount,
		"enabled":     t.enabled,
	}
}

// FileCore returns the trace file's zapcore.Core for integration with other loggers.
// This allows the main application logger to be tee'd into the trace file, ensuring
// ALL modules' logging is automatically captured at TRACE level without explicit
// trace.Get() calls in every module.
func (t *TraceLogger) FileCore() zapcore.Core {
	if t == nil {
		return zapcore.NewNopCore()
	}
	return t.fileCore
}
