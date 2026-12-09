package bot

import (
	"Eien/TeleStreamBot/config"
	"Eien/TeleStreamBot/internal/trace"
	"context"
	"crypto/sha256"
	"encoding/hex"
	"fmt"
	"os"
	"path/filepath"
	"strings"
	"sync"
	"sync/atomic"
	"time"

	"github.com/celestix/gotgproto"
	"github.com/celestix/gotgproto/sessionMaker"
	"github.com/glebarez/sqlite"
	"github.com/gotd/td/tg"
	"go.uber.org/zap"
)

type Worker struct {
	ID        int
	Client    *gotgproto.Client
	Self      *tg.User
	Token     string
	IsDefault bool
	log       *zap.Logger
}

func (w *Worker) String() string {
	username := ""
	if w.Self != nil {
		username = w.Self.Username
	}
	return fmt.Sprintf("{Worker (%d|@%s)}", w.ID, username)
}

// WorkerStatus is returned to the GUI Settings page for live worker visibility.
type WorkerStatus struct {
	ID          int    `json:"id"`
	Username    string `json:"username"`
	IsDefault   bool   `json:"is_default"`
	TokenMasked string `json:"token_masked,omitempty"`
}

// WorkerSyncResult summarizes a live hot-reload of worker bot tokens.
type WorkerSyncResult struct {
	Active  int      `json:"active"`
	Started int      `json:"started"`
	Removed int      `json:"removed"`
	Failed  []string `json:"failed,omitempty"`
}

type BotWorkers struct {
	Bots     []*Worker
	starting int
	index    int
	mut      sync.Mutex
	log      *zap.Logger
}

var Workers *BotWorkers = &BotWorkers{
	log:  nil,
	Bots: make([]*Worker, 0),
}

func maskBotToken(token string) string {
	t := strings.TrimSpace(token)
	if t == "" {
		return ""
	}
	if len(t) <= 10 {
		return "****"
	}
	return t[:6] + "..." + t[len(t)-4:]
}

func workerSessionFilename(token string) string {
	sum := sha256.Sum256([]byte(strings.TrimSpace(token)))
	return fmt.Sprintf("sessions/worker-%s.session", hex.EncodeToString(sum[:8]))
}

func (w *BotWorkers) Init(log *zap.Logger) {
	w.mut.Lock()
	defer w.mut.Unlock()
	if log != nil {
		w.log = log.Named("Workers")
	}
	if w.Bots == nil {
		w.Bots = make([]*Worker, 0)
	}
}

func (w *BotWorkers) AddDefaultClient(client *gotgproto.Client, self *tg.User) {
	w.mut.Lock()
	defer w.mut.Unlock()
	if w.Bots == nil {
		w.Bots = make([]*Worker, 0)
	}
	// Avoid duplicating default client if already registered.
	for _, existing := range w.Bots {
		if existing.IsDefault {
			existing.Client = client
			existing.Self = self
			return
		}
	}
	w.starting++
	w.Bots = append(w.Bots, &Worker{
		Client:    client,
		ID:        w.starting,
		Self:      self,
		Token:     strings.TrimSpace(config.ValueOf.BotToken),
		IsDefault: true,
		log:       w.log,
	})
	if w.log != nil {
		w.log.Sugar().Info("Default bot loaded")
	}
}

func (w *BotWorkers) nextID() int {
	w.mut.Lock()
	defer w.mut.Unlock()
	w.starting++
	return w.starting
}

func (w *BotWorkers) Add(token string) error {
	tok := strings.TrimSpace(token)
	if tok == "" {
		return fmt.Errorf("empty worker bot token")
	}
	botID := w.nextID()
	logger := w.log
	if logger == nil {
		logger = zap.NewNop()
	}
	client, err := startWorker(logger, tok, botID)
	if err != nil {
		return err
	}

	w.mut.Lock()
	w.Bots = append(w.Bots, &Worker{
		Client:    client,
		ID:        botID,
		Self:      client.Self,
		Token:     tok,
		IsDefault: false,
		log:       logger,
	})
	w.mut.Unlock()

	logger.Sugar().Infof("Bot @%s loaded with ID %d", client.Self.Username, botID)
	return nil
}

func GetNextWorker() *Worker {
	Workers.mut.Lock()
	defer Workers.mut.Unlock()
	if len(Workers.Bots) == 0 {
		return nil
	}
	index := (Workers.index + 1) % len(Workers.Bots)
	Workers.index = index
	worker := Workers.Bots[index]
	if Workers.log != nil {
		Workers.log.Sugar().Debugf("Using worker %d", worker.ID)
	}
	return worker
}

// GetAllWorkers returns a thread-safe snapshot of all active workers (main + extra workers).
func GetAllWorkers() []*Worker {
	Workers.mut.Lock()
	defer Workers.mut.Unlock()
	out := make([]*Worker, 0, len(Workers.Bots))
	for _, w := range Workers.Bots {
		if w != nil && w.Client != nil {
			out = append(out, w)
		}
	}
	return out
}

// GetWorkerStatus returns GUI-friendly metadata for every active worker bot.
func GetWorkerStatus() []WorkerStatus {
	Workers.mut.Lock()
	defer Workers.mut.Unlock()
	out := make([]WorkerStatus, 0, len(Workers.Bots))
	for _, w := range Workers.Bots {
		if w == nil {
			continue
		}
		username := ""
		if w.Self != nil {
			username = w.Self.Username
		}
		out = append(out, WorkerStatus{
			ID:          w.ID,
			Username:    username,
			IsDefault:   w.IsDefault,
			TokenMasked: maskBotToken(w.Token),
		})
	}
	return out
}

// SyncWorkerTokens hot-reloads extra worker bots to match the provided token list.
// Existing matching workers stay connected; removed tokens are stopped; new tokens start concurrently.
func SyncWorkerTokens(tokens []string) WorkerSyncResult {
	desired := config.NormalizeWorkerBotTokens(tokens, config.ValueOf.BotToken)
	desiredSet := make(map[string]struct{}, len(desired))
	for _, t := range desired {
		desiredSet[t] = struct{}{}
	}

	var toStop []*Worker
	existingTokens := make(map[string]struct{})

	Workers.mut.Lock()
	kept := make([]*Worker, 0, len(Workers.Bots))
	for _, w := range Workers.Bots {
		if w == nil {
			continue
		}
		if w.IsDefault {
			kept = append(kept, w)
			continue
		}
		if _, ok := desiredSet[w.Token]; ok {
			kept = append(kept, w)
			existingTokens[w.Token] = struct{}{}
		} else {
			toStop = append(toStop, w)
		}
	}
	Workers.Bots = kept
	if len(Workers.Bots) > 0 {
		Workers.index = Workers.index % len(Workers.Bots)
	} else {
		Workers.index = 0
	}
	logger := Workers.log
	Workers.mut.Unlock()

	for _, w := range toStop {
		if w.Client != nil {
			go w.Client.Stop()
		}
	}

	toStart := make([]string, 0, len(desired))
	for _, tok := range desired {
		if _, alreadyRunning := existingTokens[tok]; !alreadyRunning {
			toStart = append(toStart, tok)
		}
	}

	if len(toStart) > 0 && config.ValueOf.UseSessionFile {
		_ = os.MkdirAll(filepath.Join(".", "sessions"), os.ModePerm)
	}

	var wg sync.WaitGroup
	var started int32
	var failMu sync.Mutex
	failed := make([]string, 0)

	for _, tok := range toStart {
		wg.Add(1)
		go func(token string) {
			defer wg.Done()
			ctx, cancel := context.WithTimeout(context.Background(), 30*time.Second)
			defer cancel()

			done := make(chan error, 1)
			go func() {
				done <- Workers.Add(token)
			}()

			select {
			case err := <-done:
				if err != nil {
					if logger != nil {
						logger.Error("Failed to hot-start worker", zap.String("token", maskBotToken(token)), zap.Error(err))
					}
					failMu.Lock()
					failed = append(failed, fmt.Sprintf("%s: %v", maskBotToken(token), err))
					failMu.Unlock()
				} else {
					atomic.AddInt32(&started, 1)
				}
			case <-ctx.Done():
				if logger != nil {
					logger.Error("Timed out hot-starting worker", zap.String("token", maskBotToken(token)))
				}
				failMu.Lock()
				failed = append(failed, fmt.Sprintf("%s: startup timed out (30s)", maskBotToken(token)))
				failMu.Unlock()
			}
		}(tok)
	}
	wg.Wait()

	Workers.mut.Lock()
	active := len(Workers.Bots)
	Workers.mut.Unlock()

	res := WorkerSyncResult{
		Active:  active,
		Started: int(started),
		Removed: len(toStop),
		Failed:  failed,
	}
	trace.Get().Trace("Workers", "Worker pool synced from runtime settings", map[string]interface{}{
		"active":  res.Active,
		"started": res.Started,
		"removed": res.Removed,
		"failed":  len(res.Failed),
	})
	return res
}

func StartWorkers(log *zap.Logger) (*BotWorkers, error) {
	Workers.Init(log)

	if len(config.ValueOf.MultiTokens) == 0 {
		Workers.log.Sugar().Info("No worker bot tokens provided, skipping worker initialization")
		return Workers, nil
	}
	Workers.log.Sugar().Info("Starting")
	if config.ValueOf.UseSessionFile {
		Workers.log.Sugar().Info("Using session file for workers")
		newpath := filepath.Join(".", "sessions")
		if err := os.MkdirAll(newpath, os.ModePerm); err != nil {
			Workers.log.Error("Failed to create sessions directory", zap.Error(err))
			return nil, err
		}
	}

	var wg sync.WaitGroup
	var successfulStarts int32
	totalBots := len(config.ValueOf.MultiTokens)

	for i := 0; i < totalBots; i++ {
		wg.Add(1)
		go func(i int) {
			defer wg.Done()

			ctx, cancel := context.WithTimeout(context.Background(), 30*time.Second)
			defer cancel()

			done := make(chan error, 1)
			go func() {
				err := Workers.Add(config.ValueOf.MultiTokens[i])
				done <- err
			}()

			select {
			case err := <-done:
				if err != nil {
					Workers.log.Error("Failed to start worker", zap.Int("index", i), zap.Error(err))
				} else {
					atomic.AddInt32(&successfulStarts, 1)
				}
			case <-ctx.Done():
				Workers.log.Error("Timed out starting worker", zap.Int("index", i))
			}
		}(i)
	}

	wg.Wait() // Wait for all goroutines to finish
	Workers.log.Sugar().Infof("Successfully started %d/%d bots", successfulStarts, totalBots)
	trace.Get().Trace("Workers", fmt.Sprintf("Worker startup complete: %d/%d", successfulStarts, totalBots), map[string]interface{}{
		"successful": successfulStarts,
		"total":      totalBots,
	})
	return Workers, nil
}

func startWorker(l *zap.Logger, botToken string, index int) (*gotgproto.Client, error) {
	log := l.Named("Worker").Sugar()
	log.Infof("Starting worker with index - %d", index)
	var sessionType sessionMaker.SessionConstructor
	if config.ValueOf.UseSessionFile {
		sessionType = sessionMaker.SqlSession(sqlite.Open(workerSessionFilename(botToken)))
	} else {
		sessionType = sessionMaker.SimpleSession()
	}
	opts := ApplyResilientMTProtoOpts(&gotgproto.ClientOpts{
		Session:          sessionType,
		DisableCopyright: true,
		Middlewares:      GetFloodMiddleware(log.Desugar()),
	})
	client, err := gotgproto.NewClient(
		int(config.ValueOf.ApiID),
		config.ValueOf.ApiHash,
		gotgproto.ClientTypeBot(botToken),
		opts,
	)
	if err != nil {
		return nil, err
	}
	return client, nil
}
