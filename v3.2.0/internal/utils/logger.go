package utils

import (
	"Eien/TeleStreamBot/internal/logutil"
	"fmt"
	"os"
	"path/filepath"
	"time"

	"go.uber.org/zap"
	"go.uber.org/zap/zapcore"
)

var Logger *zap.Logger
var currentLogFile string

// GetCurrentLogFile returns the path to the current log file
func GetCurrentLogFile() string {
	return currentLogFile
}

func InitLogger(debugMode bool) {
	// Create logs directory if it doesn't exist
	logsDir := "logs"
	if err := os.MkdirAll(logsDir, 0755); err != nil {
		fmt.Printf("Failed to create logs directory: %v\n", err)
	}

	// Generate log filename with format: telestreambot_log_DD-MM-YYYY_HH-MM-SS-MS.log
	now := time.Now()
	logFileName := fmt.Sprintf("telestreambot_log_%s.log", now.Format("02-01-2006_15-04-05-000"))
	currentLogFile = filepath.Join(logsDir, logFileName)

	// Open rotating log file (splits into _002, _003, … when a part exceeds 10 MB)
	rotWriter, err := logutil.NewRotatingWriter(currentLogFile, logutil.DefaultMaxFileSize)
	if err != nil {
		fmt.Printf("Failed to create log file: %v\n", err)
	}

	// Custom time encoder for console (user-friendly format)
	customTimeEncoder := func(t time.Time, enc zapcore.PrimitiveArrayEncoder) {
		enc.AppendString(t.Format("02/01/2006 03:04 PM"))
	}

	// Console encoder config (colored, user-friendly)
	consoleConfig := zap.NewDevelopmentEncoderConfig()
	consoleConfig.EncodeLevel = zapcore.CapitalColorLevelEncoder
	consoleConfig.EncodeTime = customTimeEncoder
	consoleEncoder := zapcore.NewConsoleEncoder(consoleConfig)

	// File encoder config (detailed, with ISO8601 timestamps)
	fileEncoderConfig := zapcore.EncoderConfig{
		TimeKey:        "timestamp",
		LevelKey:       "level",
		NameKey:        "logger",
		CallerKey:      "caller",
		FunctionKey:    "function",
		MessageKey:     "message",
		StacktraceKey:  "stacktrace",
		LineEnding:     zapcore.DefaultLineEnding,
		EncodeLevel:    zapcore.CapitalLevelEncoder,
		EncodeTime:     zapcore.ISO8601TimeEncoder,
		EncodeDuration: zapcore.StringDurationEncoder,
		EncodeCaller:   zapcore.ShortCallerEncoder,
	}
	fileEncoder := zapcore.NewJSONEncoder(fileEncoderConfig)

	// File writer (rotating)
	fileWriter := zapcore.AddSync(rotWriter)

	// Set log levels
	var consoleLevel zapcore.Level
	if debugMode {
		consoleLevel = zapcore.DebugLevel
	} else {
		consoleLevel = zapcore.InfoLevel
	}

	// Create tee core - writes to both console and file
	core := zapcore.NewTee(
		zapcore.NewCore(consoleEncoder, zapcore.AddSync(os.Stdout), consoleLevel),
		zapcore.NewCore(fileEncoder, fileWriter, zapcore.DebugLevel), // File gets all levels
	)

	Logger = zap.New(core, zap.AddCaller(), zap.AddStacktrace(zapcore.FatalLevel))
}
