package console

import (
	"bufio"
	"io"
	"os"
	"sync"
	"time"
)

// ConsoleLine represents a single line of captured terminal output.
type ConsoleLine struct {
	Timestamp string `json:"timestamp"` // ISO 8601 local time
	Text      string `json:"text"`      // Raw line text
	Stream    string `json:"stream"`    // "stdout" or "stderr"
}

// BroadcastFunc is the callback used to push lines to WebSocket clients.
type BroadcastFunc func(msgType string, data interface{})

// Console captures stdout/stderr into a ring buffer and broadcasts each line.
type Console struct {
	mu          sync.RWMutex
	lines       []ConsoleLine
	maxLines    int
	broadcastFn BroadcastFunc
	origStdout  *os.File // saved before pipe hijack
	origStderr  *os.File // saved before pipe hijack
}

var (
	global     *Console
	globalOnce sync.Once
)

// Get returns the singleton Console instance.
func Get() *Console {
	globalOnce.Do(func() {
		global = &Console{
			lines:    make([]ConsoleLine, 0, 10000),
			maxLines: 50000, // Keep up to 50 000 lines in memory
		}
	})
	return global
}

// SetBroadcastFunc registers the WebSocket broadcast callback.
// Must be called before Capture() to enable real-time streaming.
func (c *Console) SetBroadcastFunc(fn BroadcastFunc) {
	c.mu.Lock()
	defer c.mu.Unlock()
	c.broadcastFn = fn
}

// Capture redirects os.Stdout and os.Stderr through a capture pipeline.
// Everything still reaches the real terminal AND is stored + broadcast.
// Call this early in main, before any goroutines start printing.
func (c *Console) Capture() {
	// Save originals BEFORE hijacking so Writer() can tee to both
	c.origStdout = os.Stdout
	c.origStderr = os.Stderr
	c.hijack(os.Stdout, "stdout", func(w *os.File) { os.Stdout = w })
	c.hijack(os.Stderr, "stderr", func(w *os.File) { os.Stderr = w })
}

// hijack replaces orig with a pipe, tees to orig + ring buffer.
func (c *Console) hijack(orig *os.File, stream string, setter func(w *os.File)) {
	pr, pw, err := os.Pipe()
	if err != nil {
		return // graceful degradation: just skip capture
	}

	// Replace the OS-level file descriptor so ALL writes (including fmt.Print,
	// Gin default logger, panic output, etc.) are captured.
	setter(pw)

	go func() {
		scanner := bufio.NewScanner(pr)
		// Allow long lines (1 MB max per line)
		buf := make([]byte, 0, 64*1024)
		scanner.Buffer(buf, 1024*1024)
		for scanner.Scan() {
			text := scanner.Text()
			// Always write to real terminal
			orig.WriteString(text + "\n")
			// Store in ring buffer and broadcast
			c.addLine(text, stream)
		}
	}()
}

// addLine stores a line and optionally broadcasts it.
func (c *Console) addLine(text, stream string) {
	line := ConsoleLine{
		Timestamp: time.Now().Format("2006-01-02T15:04:05.000"),
		Text:      text,
		Stream:    stream,
	}

	c.mu.Lock()
	c.lines = append(c.lines, line)
	// Trim if exceeding max
	if len(c.lines) > c.maxLines {
		// Drop oldest 10%
		drop := c.maxLines / 10
		c.lines = c.lines[drop:]
	}
	fn := c.broadcastFn
	c.mu.Unlock()

	// Broadcast outside the lock to avoid deadlocks
	if fn != nil {
		fn("console_output", line)
	}
}

// Lines returns all captured lines (thread-safe copy).
func (c *Console) Lines() []ConsoleLine {
	c.mu.RLock()
	defer c.mu.RUnlock()
	out := make([]ConsoleLine, len(c.lines))
	copy(out, c.lines)
	return out
}

// LinesSince returns lines with timestamp > the given ISO timestamp.
// Useful for clients reconnecting and fetching only new lines.
func (c *Console) LinesSince(since string) []ConsoleLine {
	c.mu.RLock()
	defer c.mu.RUnlock()

	// Binary-ish scan from end (most clients reconnect quickly)
	for i := len(c.lines) - 1; i >= 0; i-- {
		if c.lines[i].Timestamp <= since {
			result := make([]ConsoleLine, len(c.lines)-i-1)
			copy(result, c.lines[i+1:])
			return result
		}
	}
	// All lines are newer than 'since'
	out := make([]ConsoleLine, len(c.lines))
	copy(out, c.lines)
	return out
}

// WriteString allows manual injection of lines (e.g. for startup banner
// that happened before Capture was called).
func (c *Console) WriteString(text, stream string) {
	c.addLine(text, stream)
}

// Gin writer adapter — allows Gin to write through the console capture
// even if os.Stdout has been replaced.

// Writer returns an io.Writer that feeds lines into the console ring buffer
// with the given stream label. Use for gin.DefaultWriter etc.
func (c *Console) Writer(stream string) io.Writer {
	return &consoleWriter{c: c, stream: stream}
}

type consoleWriter struct {
	c      *Console
	stream string
}

func (w *consoleWriter) Write(p []byte) (n int, err error) {
	// Write to the real terminal first (so Gin logs appear in the Windows console)
	if w.stream == "stderr" && w.c.origStderr != nil {
		w.c.origStderr.Write(p)
	} else if w.c.origStdout != nil {
		w.c.origStdout.Write(p)
	}

	// Write to ring buffer (line by line)
	text := string(p)
	if len(text) > 0 && text[len(text)-1] == '\n' {
		text = text[:len(text)-1]
	}
	if text != "" {
		w.c.addLine(text, w.stream)
	}
	return len(p), nil
}
