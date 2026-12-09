package utils

import (
	"Eien/TeleStreamBot/config"
	"context"
	"errors"
	"fmt"
	"io"
	"strings"
	"sync"
	"sync/atomic"
	"time"

	"github.com/celestix/gotgproto"
	"github.com/gotd/td/tg"
	"go.uber.org/zap"
)

// ClientLocation pairs a Telegram client with its account-specific file location
// (each bot/user has its own file_reference for a given message).
type ClientLocation struct {
	Client   *gotgproto.Client
	Location tg.InputFileLocationClass
}

type chunkResult struct {
	data []byte
	err  error
}

type telegramReader struct {
	parentCtx        context.Context
	streamCtx        context.Context
	cancel           context.CancelFunc
	log              *zap.Logger
	pool             []ClientLocation
	start            int64
	end              int64
	buffer           []byte
	bytesread        int64
	chunkSize        int64
	adaptiveLimit    int64 // accessed atomically: current preferred upload.getFile limit (1MB -> 512KB -> 256KB)
	adaptiveFallback bool
	prefetchCount    int
	i                int64
	contentLength    int64

	resultsCh chan chan chunkResult
	closeOnce sync.Once
	wg        sync.WaitGroup
}

func (r *telegramReader) Close() error {
	r.closeOnce.Do(func() {
		if r.cancel != nil {
			r.cancel()
		}
	})
	return nil
}

// NewTelegramReader creates a resilient, parallel-prefetching reader using a single client.
func NewTelegramReader(
	ctx context.Context,
	client *gotgproto.Client,
	location tg.InputFileLocationClass,
	start int64,
	end int64,
	contentLength int64,
) (io.ReadCloser, error) {
	return NewPoolTelegramReader(ctx, []ClientLocation{
		{Client: client, Location: location},
	}, start, end, contentLength)
}

// NewPoolTelegramReader creates a resilient, parallel-prefetching reader that distributes
// chunk downloads across all provided worker clients and automatically steps down chunk size
// (1024KB -> 512KB -> 256KB) and fails over workers on retryUntilAck / network stalls.
func NewPoolTelegramReader(
	ctx context.Context,
	pool []ClientLocation,
	start int64,
	end int64,
	contentLength int64,
) (io.ReadCloser, error) {
	validPool := make([]ClientLocation, 0, len(pool))
	for _, cl := range pool {
		if cl.Client != nil && cl.Location != nil {
			validPool = append(validPool, cl)
		}
	}
	if len(validPool) == 0 {
		return nil, errors.New("no valid Telegram client available for streaming")
	}

	settings := config.GetUserbotRuntimeSettings()
	chunkSizeKB := settings.StreamChunkSizeKB
	if chunkSizeKB != 256 && chunkSizeKB != 512 && chunkSizeKB != 1024 {
		chunkSizeKB = 1024
	}
	chunkSize := int64(chunkSizeKB) * 1024

	prefetch := settings.StreamPrefetchChunks
	if prefetch < 1 {
		prefetch = 4
	}
	if prefetch > 16 {
		prefetch = 16
	}

	streamCtx, cancel := context.WithCancel(ctx)
	r := &telegramReader{
		parentCtx:        ctx,
		streamCtx:        streamCtx,
		cancel:           cancel,
		log:              Logger.Named("telegramReader"),
		pool:             validPool,
		start:            start,
		end:              end,
		chunkSize:        chunkSize,
		adaptiveLimit:    chunkSize,
		adaptiveFallback: settings.StreamAdaptiveFallback,
		prefetchCount:    prefetch,
		contentLength:    contentLength,
	}

	r.log.Debug("Start",
		zap.Int("workers", len(validPool)),
		zap.Int64("chunkSizeKB", chunkSize/1024),
		zap.Int("prefetch", prefetch),
		zap.Bool("adaptiveFallback", r.adaptiveFallback),
	)
	r.startPrefetchPipeline()
	return r, nil
}

func (r *telegramReader) Read(p []byte) (n int, err error) {
	if r.bytesread >= r.contentLength {
		r.log.Sugar().Debug("EOF (bytesread == contentLength)")
		return 0, io.EOF
	}

	for r.i >= int64(len(r.buffer)) {
		slot, ok := <-r.resultsCh
		if !ok {
			if r.bytesread >= r.contentLength {
				return 0, io.EOF
			}
			if r.streamCtx.Err() != nil {
				return 0, r.streamCtx.Err()
			}
			return 0, io.EOF
		}

		res := <-slot
		if res.err != nil {
			r.Close()
			return 0, res.err
		}
		r.buffer = res.data
		r.log.Debug("Next Buffer", zap.Int64("len", int64(len(r.buffer))))
		r.i = 0
		if len(r.buffer) == 0 {
			return 0, io.EOF
		}
	}

	remaining := r.contentLength - r.bytesread
	avail := int64(len(r.buffer)) - r.i
	if avail > remaining {
		avail = remaining
	}
	n = copy(p, r.buffer[r.i:r.i+avail])
	r.i += int64(n)
	r.bytesread += int64(n)
	return n, nil
}

func (r *telegramReader) startPrefetchPipeline() {
	start := r.start
	end := r.end
	if end < start || r.contentLength <= 0 {
		r.resultsCh = make(chan chan chunkResult)
		close(r.resultsCh)
		return
	}

	offset := start - (start % r.chunkSize)
	firstPartCut := start - offset
	lastPartCut := (end % r.chunkSize) + 1
	partCount := int((end - offset + r.chunkSize) / r.chunkSize)
	if partCount < 1 {
		partCount = 1
	}

	window := r.prefetchCount
	if window > partCount {
		window = partCount
	}
	if window < 1 {
		window = 1
	}

	// Buffered channel of ordered result slots bounds memory to `window` in-flight chunks.
	r.resultsCh = make(chan chan chunkResult, window)
	sem := make(chan struct{}, window)

	r.wg.Add(1)
	go func() {
		defer r.wg.Done()
		defer close(r.resultsCh)

		for partIdx := 0; partIdx < partCount; partIdx++ {
			if r.streamCtx.Err() != nil {
				return
			}

			// Acquire concurrency token before scheduling next chunk fetch.
			select {
			case sem <- struct{}{}:
			case <-r.streamCtx.Done():
				return
			}

			slot := make(chan chunkResult, 1)
			select {
			case r.resultsCh <- slot:
			case <-r.streamCtx.Done():
				<-sem
				return
			}

			partOffset := offset + int64(partIdx)*r.chunkSize
			partNum := partIdx + 1

			r.wg.Add(1)
			go func(idx int, pNum int, pOffset int64, out chan chunkResult) {
				defer r.wg.Done()
				defer func() { <-sem }()

				data, err := r.fetchLogicalChunk(idx, pOffset, r.chunkSize)
				if err != nil {
					out <- chunkResult{err: err}
					return
				}
				if len(data) > 0 {
					data = slicePartBounds(data, pNum, partCount, firstPartCut, lastPartCut)
				}
				r.log.Sugar().Debugf("Part %d/%d", pNum, partCount)
				out <- chunkResult{data: data}
			}(partIdx, partNum, partOffset, slot)
		}
	}()
}

func slicePartBounds(data []byte, currentPart, partCount int, firstPartCut, lastPartCut int64) []byte {
	n := int64(len(data))
	if n == 0 {
		return data
	}
	clamp := func(v int64) int64 {
		if v < 0 {
			return 0
		}
		if v > n {
			return n
		}
		return v
	}

	if partCount == 1 {
		lo := clamp(firstPartCut)
		hi := clamp(lastPartCut)
		if hi < lo {
			hi = lo
		}
		return data[lo:hi]
	}
	if currentPart == 1 {
		return data[clamp(firstPartCut):]
	}
	if currentPart == partCount {
		return data[:clamp(lastPartCut)]
	}
	return data
}

func isTransientNetworkError(err error) bool {
	if err == nil {
		return false
	}
	if errors.Is(err, context.DeadlineExceeded) || errors.Is(err, io.EOF) || errors.Is(err, io.ErrUnexpectedEOF) {
		return true
	}
	msg := strings.ToLower(err.Error())
	for _, needle := range []string{
		"retryuntilack",
		"retry limit reached",
		"deadline exceeded",
		"timeout",
		"connection reset",
		"broken pipe",
		"closed network connection",
		"eof",
		"engine was closed",
		"internal",
		"timeout waiting",
	} {
		if strings.Contains(msg, needle) {
			return true
		}
	}
	return false
}

func stepDownLimit(current int64) int64 {
	switch {
	case current > 512*1024:
		return 512 * 1024
	case current > 256*1024:
		return 256 * 1024
	default:
		return 256 * 1024
	}
}

// fetchLogicalChunk fetches `logicalSize` bytes at `offset` (aligned to chunkSize),
// using the current adaptive RPC sub-chunk limit, worker failover, and retry backoff.
func (r *telegramReader) fetchLogicalChunk(partIdx int, offset int64, logicalSize int64) ([]byte, error) {
	subLimit := atomic.LoadInt64(&r.adaptiveLimit)
	if subLimit <= 0 || subLimit > logicalSize {
		subLimit = logicalSize
	}

	// Fast path: single RPC when subLimit == logicalSize
	if subLimit == logicalSize {
		data, err := r.fetchSingleChunkWithRetry(partIdx, offset, logicalSize, 2)
		if err == nil {
			return data, nil
		}
		if r.parentCtx.Err() != nil || !r.adaptiveFallback || !isTransientNetworkError(err) || logicalSize <= 256*1024 {
			return nil, err
		}
		// Step down adaptive limit for this and subsequent chunks in this stream.
		nextLimit := stepDownLimit(logicalSize)
		atomic.StoreInt64(&r.adaptiveLimit, nextLimit)
		r.log.Warn("Stepping down Telegram chunk size after transient RPC stall",
			zap.Int64("offset", offset),
			zap.Int64("old_limit_kb", logicalSize/1024),
			zap.Int64("new_limit_kb", nextLimit/1024),
			zap.Error(err),
		)
		subLimit = nextLimit
	}

	// Sub-chunked resilient path (e.g., 2x512KB or 4x256KB)
	out := make([]byte, 0, logicalSize)
	var fetched int64
	subIdx := 0
	for fetched < logicalSize {
		if r.streamCtx.Err() != nil {
			return nil, r.streamCtx.Err()
		}
		step := subLimit
		if remaining := logicalSize - fetched; step > remaining {
			step = remaining
		}
		part, err := r.fetchSingleChunkWithRetry(partIdx+subIdx, offset+fetched, step, 3)
		if err != nil {
			// One final step-down from 512KB -> 256KB if still failing
			if r.parentCtx.Err() == nil && r.adaptiveFallback && isTransientNetworkError(err) && step > 256*1024 {
				nextLimit := stepDownLimit(step)
				atomic.StoreInt64(&r.adaptiveLimit, nextLimit)
				subLimit = nextLimit
				continue
			}
			return nil, err
		}
		if len(part) == 0 {
			break
		}
		out = append(out, part...)
		fetched += int64(len(part))
		subIdx++
		// Short read from Telegram means we reached EOF of the file.
		if int64(len(part)) < step {
			break
		}
	}
	return out, nil
}

func (r *telegramReader) fetchSingleChunkWithRetry(startWorkerIdx int, offset int64, limit int64, maxAttempts int) ([]byte, error) {
	var lastErr error
	poolLen := len(r.pool)

	for attempt := 0; attempt < maxAttempts; attempt++ {
		if r.streamCtx.Err() != nil {
			return nil, r.streamCtx.Err()
		}

		cl := r.pool[(startWorkerIdx+attempt)%poolLen]
		timeout := 12 * time.Second
		if attempt > 0 {
			timeout = 15 * time.Second
		}

		reqCtx, cancel := context.WithTimeout(r.streamCtx, timeout)
		data, err := r.chunkWithClient(reqCtx, cl, offset, limit)
		cancel()

		if err == nil {
			return data, nil
		}
		lastErr = err

		// Do not retry if caller canceled the HTTP stream.
		if r.parentCtx.Err() != nil {
			return nil, r.parentCtx.Err()
		}
		if !isTransientNetworkError(err) {
			return nil, err
		}

		if attempt+1 < maxAttempts {
			backoff := time.Duration(250*(attempt+1)) * time.Millisecond
			r.log.Debug("Retrying Telegram chunk fetch on transient error",
				zap.Int("attempt", attempt+1),
				zap.Int64("offset", offset),
				zap.Int64("limit_kb", limit/1024),
				zap.Error(err),
			)
			select {
			case <-time.After(backoff):
			case <-r.streamCtx.Done():
				return nil, r.streamCtx.Err()
			}
		}
	}
	return nil, lastErr
}

func (r *telegramReader) chunkWithClient(ctx context.Context, cl ClientLocation, offset int64, limit int64) ([]byte, error) {
	req := &tg.UploadGetFileRequest{
		Offset:   offset,
		Limit:    int(limit),
		Location: cl.Location,
	}

	res, err := cl.Client.API().UploadGetFile(ctx, req)
	if err != nil {
		return nil, err
	}

	switch result := res.(type) {
	case *tg.UploadFile:
		return result.Bytes, nil
	default:
		return nil, fmt.Errorf("unexpected upload.getFile response type %T", res)
	}
}
