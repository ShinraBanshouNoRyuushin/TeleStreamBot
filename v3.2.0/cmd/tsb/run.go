package main

import (
	"Eien/TeleStreamBot/config"
	"Eien/TeleStreamBot/internal/bot"
	"Eien/TeleStreamBot/internal/cache"
	"Eien/TeleStreamBot/internal/console"
	"Eien/TeleStreamBot/internal/logutil"
	"Eien/TeleStreamBot/internal/routes"
	"Eien/TeleStreamBot/internal/trace"
	"Eien/TeleStreamBot/internal/types"
	"Eien/TeleStreamBot/internal/userbot"
	"Eien/TeleStreamBot/internal/utils"
	"fmt"
	"net/http"
	"time"

	"github.com/celestix/gotgproto"
	"github.com/gin-gonic/gin"
	"go.uber.org/zap"
	"go.uber.org/zap/zapcore"
)

var startTime time.Time = time.Now()

func runServer() {
	// Set process title for Task Manager identification
	setConsoleTitle("Server")
	createNamedWindow("Server")

	// ── Start Console Capture (MUST be first — before any output) ──
	// This redirects os.Stdout and os.Stderr through the capture pipeline
	// so that every line printed to the terminal is also stored in memory
	// and streamed to the Webpage UI Console via WebSocket.
	console.Get().Capture()

	utils.InitLogger(config.ValueOf.Dev)
	log := utils.Logger
	mainLogger := log.Named("Main")
	config.Load(log)

	// ── Startup Log Integrity Scan ──
	// Scan the 10 most recent log files from previous runs for corruption
	// (NULL bytes, CRC mismatches, truncated JSON). Report findings.
	if reports, err := logutil.ScanLogIntegrity("logs", 10); err == nil && len(reports) > 0 {
		mainLogger.Warn("Log corruption detected from previous session(s)")
		fmt.Print(logutil.FormatIntegrityReports(reports))
	}

	// Initialize TRACE-level logging system (all detailed logs go to file)
	if err := trace.Init("logs"); err != nil {
		mainLogger.Sugar().Warnf("Failed to initialize trace logging: %v", err)
	}

	// Integrate Trace with Main Logger
	// Tee the main application logger to ALSO write to the trace file.
	// This ensures ALL modules' logging is automatically captured in
	// the trace log at TRACE level, even modules that only use
	// utils.Logger / zap directly and never call trace.Get().
	if traceCore := trace.Get().FileCore(); traceCore != nil {
		utils.Logger = utils.Logger.WithOptions(zap.WrapCore(func(existing zapcore.Core) zapcore.Core {
			return zapcore.NewTee(existing, traceCore)
		}))
		log = utils.Logger
		mainLogger = log.Named("Main")
	}

	mainLogger.Info("Running in single-process stateless mode")

	// ── Start Bot Client + Router in parallel ──
	// The Telegram connection (gotgproto.NewClient) is the slowest part
	// of startup (~15-20s). Run it concurrently with router setup.
	type botResult struct {
		client *gotgproto.Client
		err    error
	}
	botCh := make(chan botResult, 1)
	go func() {
		c, e := bot.StartClient(log)
		botCh <- botResult{c, e}
	}()

	router := getRouter(log)

	// Wait for bot client to finish connecting
	br := <-botCh
	if br.err != nil {
		trace.Get().Fatal("Bot", "Failed to start main bot", map[string]interface{}{"error": br.err.Error()})
		log.Panic("Failed to start main bot", zap.Error(br.err))
	}
	mainBot := br.client
	trace.Get().Info("Bot", "Main bot client started", map[string]interface{}{"username": mainBot.Self.Username})

	cache.InitCache(log)

	// Userbot is optional for Channel Browser. Start it in background so
	// core bot + web UI become available without waiting on extra MTProto login.
	userbot.StartAutoInit(log)

	workers, err := bot.StartWorkers(log)
	if err != nil {
		trace.Get().Fatal("Workers", "Failed to start workers", map[string]interface{}{"error": err.Error()})
		log.Panic("Failed to start workers", zap.Error(err))
		return
	}
	workers.AddDefaultClient(mainBot, mainBot.Self)

	// Clean startup banner for terminal
	fmt.Println()
	fmt.Println("╔══════════════════════════════════════════════════════════════════╗")
	fmt.Println("║                    📺 TeleStream Bot                             ║")
	fmt.Printf("║  Version: %-55s ║\n", versionString)
	fmt.Println("╠══════════════════════════════════════════════════════════════════╣")
	fmt.Printf("║  Status:  🟢 Running                                              ║\n")
	fmt.Printf("║  Port:    %-55d ║\n", config.ValueOf.Port)
	fmt.Printf("║  Server:  %-55s ║\n", config.ValueOf.Host)
	fmt.Printf("║  Web UI:  %-55s ║\n", config.ValueOf.Host+"/ui")
	fmt.Println("╠══════════════════════════════════════════════════════════════════╣")
	fmt.Printf("║  📋 Log File: %-51s ║\n", utils.GetCurrentLogFile())
	fmt.Println("╚══════════════════════════════════════════════════════════════════╝")
	fmt.Println()

	trace.Get().Info("System", "Server fully started", map[string]interface{}{
		"port":       config.ValueOf.Port,
		"host":       config.ValueOf.Host,
		"control_ui": config.ValueOf.Host + "/ui",
	})
	err = router.Run(fmt.Sprintf(":%d", config.ValueOf.Port))
	if err != nil {
		mainLogger.Sugar().Fatalln(err)
	}
}

func getRouter(log *zap.Logger) *gin.Engine {
	if config.ValueOf.Dev {
		gin.SetMode(gin.DebugMode)
	} else {
		gin.SetMode(gin.ReleaseMode)
	}

	// Point Gin's writer at the console capture so that request logs
	// (e.g. "[GIN] 200 | 1ms | GET /api/media") appear in the Webpage
	// UI Console alongside all other terminal output.
	gin.DefaultWriter = console.Get().Writer("stdout")
	gin.DefaultErrorWriter = console.Get().Writer("stderr")

	router := gin.Default()
	router.Use(gin.ErrorLogger())

	// Prevent browsers (especially Brave Shields) from MIME-sniffing
	// gzipped payloads as binary downloads.  This header forces the
	// browser to honour the Content-Type we set — never guess.
	router.Use(func(ctx *gin.Context) {
		ctx.Header("X-Content-Type-Options", "nosniff")
		ctx.Next()
	})
	router.GET("/", func(ctx *gin.Context) {
		ctx.JSON(http.StatusOK, types.RootResponse{
			Message: "Server is running.",
			Ok:      true,
			Uptime:  utils.TimeFormat(uint64(time.Since(startTime).Seconds())),
			Version: versionString,
		})
	})
	routes.Load(log, router)
	return router
}
