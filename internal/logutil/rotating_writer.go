package logutil

import (
	"bytes"
	"fmt"
	"hash/crc32"
	"os"
	"path/filepath"
	"strings"
	"sync"
	"sync/atomic"
	"time"
)

// DefaultMaxFileSize is the default max size per log part (10 MB).
const DefaultMaxFileSize int64 = 10 * 1024 * 1024

// syncInterval controls how often the file is fsynced (every N writes).
const syncInterval = 100

// registry tracks all active RotatingWriters so SetAllMaxSize can update them.
var (
	registryMu sync.Mutex
	registry   []*RotatingWriter
)

// RotatingWriter is an io.Writer that splits output into sequentially
// numbered parts once a file exceeds a size threshold.
//
// Enterprise features:
//   - CRC32 checksum appended to every log entry for corruption detection
//   - Short-write protection: retries partial writes automatically
//   - Optional O_SYNC durability mode: every write is immediately persisted to disk
//   - Periodic fsync as a safety net (every 5 s and every N writes)
//
// Naming scheme:
//
//	logs/telestreambot_log_12-03-2026_10-31-24-000.log       (part 1)
//	logs/telestreambot_log_12-03-2026_10-31-24-000_002.log   (part 2)
type RotatingWriter struct {
	mu          sync.Mutex
	basePath    string // full path of the first part (no _NNN suffix)
	dir         string
	nameNoExt   string // filename without extension
	ext         string // ".log"
	maxSize     int64
	currentFile *os.File
	currentSize int64
	partNum     int
	writeCount  atomic.Int64
	closed      bool
	stopSync    chan struct{}
	syncMode    bool // O_SYNC: every write is immediately durable
	crcEnabled  bool // append CRC32 checksum to each entry
}

// NewRotatingWriter opens (or creates) the first log part and returns a writer
// that will rotate to _002, _003, … once maxSize is exceeded.
// If maxSize <= 0, DefaultMaxFileSize is used.
func NewRotatingWriter(path string, maxSize int64) (*RotatingWriter, error) {
	if maxSize <= 0 {
		maxSize = DefaultMaxFileSize
	}

	dir := filepath.Dir(path)
	if err := os.MkdirAll(dir, 0755); err != nil {
		return nil, fmt.Errorf("rotating writer: create dir: %w", err)
	}

	ext := filepath.Ext(path)
	base := filepath.Base(path)
	nameNoExt := strings.TrimSuffix(base, ext)

	rw := &RotatingWriter{
		basePath:   path,
		dir:        dir,
		nameNoExt:  nameNoExt,
		ext:        ext,
		maxSize:    maxSize,
		partNum:    1,
		stopSync:   make(chan struct{}),
		crcEnabled: true, // CRC32 checksums on by default
	}

	if err := rw.openPart(); err != nil {
		return nil, err
	}

	// Periodic fsync every 5 seconds as a safety net
	go rw.periodicSync()

	registryMu.Lock()
	registry = append(registry, rw)
	registryMu.Unlock()

	return rw, nil
}

// SetMaxSize updates the max file size for this writer. Takes effect on the
// next write that would exceed the new limit.
func (rw *RotatingWriter) SetMaxSize(bytes int64) {
	rw.mu.Lock()
	defer rw.mu.Unlock()
	if bytes > 0 {
		rw.maxSize = bytes
	}
}

// SetSyncMode enables or disables O_SYNC durability mode. When enabled, the
// file is reopened with O_SYNC so every write is flushed to disk by the OS
// before returning. Safer but slower.
func (rw *RotatingWriter) SetSyncMode(enabled bool) {
	rw.mu.Lock()
	defer rw.mu.Unlock()
	if rw.syncMode == enabled {
		return
	}
	rw.syncMode = enabled
	// Reopen the current file with the new flag
	if rw.currentFile != nil && !rw.closed {
		rw.currentFile.Sync()
		rw.currentFile.Close()
		rw.openPart()
	}
}

// SetAllMaxSize updates the max file size on every active RotatingWriter.
func SetAllMaxSize(bytes int64) {
	if bytes <= 0 {
		return
	}
	registryMu.Lock()
	defer registryMu.Unlock()
	for _, rw := range registry {
		rw.SetMaxSize(bytes)
	}
}

// SetAllSyncMode updates the O_SYNC durability mode on every active RotatingWriter.
func SetAllSyncMode(enabled bool) {
	registryMu.Lock()
	defer registryMu.Unlock()
	for _, rw := range registry {
		rw.SetSyncMode(enabled)
	}
}

// partPath returns the file path for the given part number.
func (rw *RotatingWriter) partPath(n int) string {
	if n <= 1 {
		return rw.basePath
	}
	return filepath.Join(rw.dir, fmt.Sprintf("%s_%03d%s", rw.nameNoExt, n, rw.ext))
}

// CurrentPath returns the path of the currently active log file.
func (rw *RotatingWriter) CurrentPath() string {
	rw.mu.Lock()
	defer rw.mu.Unlock()
	return rw.partPath(rw.partNum)
}

// openPart opens the file for the current partNum.
func (rw *RotatingWriter) openPart() error {
	p := rw.partPath(rw.partNum)
	flags := os.O_CREATE | os.O_WRONLY | os.O_APPEND
	if rw.syncMode {
		flags |= os.O_SYNC // every write is immediately durable
	}
	f, err := os.OpenFile(p, flags, 0644)
	if err != nil {
		return fmt.Errorf("rotating writer: open %s: %w", p, err)
	}
	// Best-effort hardening on Windows: explicitly disable per-file NTFS
	// compression so the file is not routed through WOF compressed resources.
	_ = disableFileCompression(f)
	info, err := f.Stat()
	if err != nil {
		f.Close()
		return fmt.Errorf("rotating writer: stat %s: %w", p, err)
	}
	rw.currentFile = f
	rw.currentSize = info.Size()
	return nil
}

// rotate closes the current part and opens the next one.
func (rw *RotatingWriter) rotate() error {
	if rw.currentFile != nil {
		rw.currentFile.Sync()
		rw.currentFile.Close()
	}
	rw.partNum++
	return rw.openPart()
}

// Write implements io.Writer. It checks whether the current part would
// exceed maxSize after this write and rotates if necessary.
//
// Enterprise safeguards:
//   - CRC32 checksum is appended to each entry (when enabled) so corruption
//     can be detected on read-back.
//   - Short-write protection: if the OS writes fewer bytes than requested,
//     the remainder is retried up to 3 times before reporting an error.
func (rw *RotatingWriter) Write(p []byte) (int, error) {
	rw.mu.Lock()
	defer rw.mu.Unlock()

	if rw.closed {
		return 0, fmt.Errorf("rotating writer: closed")
	}

	// Build the final payload — optionally with CRC32 checksum
	payload := p
	if rw.crcEnabled && len(p) > 0 {
		payload = appendCRC32(p)
	}

	// Rotate if adding this write would exceed the limit
	if rw.currentSize > 0 && rw.currentSize+int64(len(payload)) > rw.maxSize {
		if err := rw.rotate(); err != nil {
			return 0, err
		}
	}

	// Write with short-write protection (retry partial writes)
	written, err := rw.writeAll(payload)
	rw.currentSize += int64(written)

	// Periodic fsync every N writes (unless O_SYNC handles it)
	if !rw.syncMode && rw.writeCount.Add(1)%syncInterval == 0 {
		rw.currentFile.Sync()
	}

	// Return original length to caller (they don't know about CRC suffix)
	if err != nil {
		return 0, err
	}
	return len(p), nil
}

// writeAll writes the entire buffer, retrying up to 3 times on short writes.
func (rw *RotatingWriter) writeAll(buf []byte) (int, error) {
	total := 0
	remaining := buf
	for attempt := 0; attempt < 3 && len(remaining) > 0; attempt++ {
		n, err := rw.currentFile.Write(remaining)
		total += n
		if err != nil {
			return total, err
		}
		remaining = remaining[n:]
	}
	if len(remaining) > 0 {
		return total, fmt.Errorf("rotating writer: short write (%d/%d bytes after retries)", total, len(buf))
	}
	return total, nil
}

// crc32Table is a pre-computed CRC32 table (Castagnoli polynomial, used by
// enterprise systems like etcd, Kafka, and ext4 filesystem checksums).
var crc32Table = crc32.MakeTable(crc32.Castagnoli)

// appendCRC32 appends a CRC32-C checksum to a log entry.
// Input:  {"ts":"...","msg":"hello"}\n
// Output: {"ts":"...","msg":"hello"}\t#crc32c=A1B2C3D4\n
//
// The checksum covers the original payload WITHOUT the trailing newline.
// On verification, strip the \t#crc32c=… suffix and recompute.
func appendCRC32(p []byte) []byte {
	// Find where the entry content ends (before trailing newline)
	content := bytes.TrimRight(p, "\n")
	checksum := crc32.Checksum(content, crc32Table)

	// Format: <content>\t#crc32c=XXXXXXXX\n
	var buf bytes.Buffer
	buf.Grow(len(content) + 20) // content + \t#crc32c=XXXXXXXX\n
	buf.Write(content)
	buf.WriteString("\t#crc32c=")
	fmt.Fprintf(&buf, "%08X", checksum)
	buf.WriteByte('\n')
	return buf.Bytes()
}

// Sync flushes the current file to disk.
func (rw *RotatingWriter) Sync() error {
	rw.mu.Lock()
	defer rw.mu.Unlock()
	if rw.currentFile != nil {
		return rw.currentFile.Sync()
	}
	return nil
}

// Close stops the periodic sync goroutine and closes the file.
func (rw *RotatingWriter) Close() error {
	rw.mu.Lock()
	defer rw.mu.Unlock()
	if rw.closed {
		return nil
	}
	rw.closed = true
	close(rw.stopSync)
	if rw.currentFile != nil {
		rw.currentFile.Sync()
		return rw.currentFile.Close()
	}
	return nil
}

// periodicSync fsyncs the file every 5 seconds.
func (rw *RotatingWriter) periodicSync() {
	ticker := time.NewTicker(5 * time.Second)
	defer ticker.Stop()
	for {
		select {
		case <-rw.stopSync:
			return
		case <-ticker.C:
			rw.mu.Lock()
			if rw.currentFile != nil && !rw.closed {
				rw.currentFile.Sync()
			}
			rw.mu.Unlock()
		}
	}
}
