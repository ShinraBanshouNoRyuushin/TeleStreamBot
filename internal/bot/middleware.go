package bot

import (
	"context"
	"sync"
	"time"

	"github.com/celestix/gotgproto"
	"github.com/gotd/contrib/middleware/floodwait"
	"github.com/gotd/td/bin"
	"github.com/gotd/td/telegram"
	"github.com/gotd/td/tg"
	"go.uber.org/zap"
	"golang.org/x/time/rate"
)

// DynamicRateLimiter is a hot-reloadable telegram.Middleware whose RPS and
// burst limits can be updated live from the GUI Settings without restarting TSB.
type DynamicRateLimiter struct {
	mu      sync.RWMutex
	limiter *rate.Limiter
	rps     float64
	burst   int
}

var botRateLimiter = &DynamicRateLimiter{
	limiter: rate.NewLimiter(rate.Limit(10), 10),
	rps:     10,
	burst:   10,
}

// UpdateBotRateLimit updates the shared bot/worker RPC rate limiter at runtime.
// Setting rps <= 0 disables client-side throttling (floodwait middleware remains active).
func UpdateBotRateLimit(rps float64, burst int) {
	botRateLimiter.Update(rps, burst)
}

// GetBotRateLimiter returns the shared dynamic bot rate limiter middleware.
func GetBotRateLimiter() *DynamicRateLimiter {
	return botRateLimiter
}

// Update atomically updates the rate limiter parameters.
func (d *DynamicRateLimiter) Update(rps float64, burst int) {
	d.mu.Lock()
	defer d.mu.Unlock()
	if rps <= 0 {
		d.limiter = nil
		d.rps = 0
		d.burst = burst
		return
	}
	if burst < 1 {
		burst = 1
	}
	d.limiter = rate.NewLimiter(rate.Limit(rps), burst)
	d.rps = rps
	d.burst = burst
}

// Handle implements telegram.Middleware.
func (d *DynamicRateLimiter) Handle(next tg.Invoker) telegram.InvokeFunc {
	return func(ctx context.Context, input bin.Encoder, output bin.Decoder) error {
		d.mu.RLock()
		lim := d.limiter
		d.mu.RUnlock()

		if lim != nil {
			if err := lim.Wait(ctx); err != nil {
				return err
			}
		}
		return next.Invoke(ctx, input, output)
	}
}

// ApplyResilientMTProtoOpts configures MTProto transport timers for mobile,
// 464XLAT/RNDIS tethering, and lossy ISP links so dropped packets recover in
// ~2s instead of stalling 25s on gotd's default 5x5s retryUntilAck loop.
func ApplyResilientMTProtoOpts(opts *gotgproto.ClientOpts) *gotgproto.ClientOpts {
	if opts == nil {
		return nil
	}
	if opts.RetryInterval == 0 {
		opts.RetryInterval = 2 * time.Second
	}
	if opts.MaxRetries == 0 {
		opts.MaxRetries = 8
	}
	if opts.DialTimeout == 0 {
		opts.DialTimeout = 20 * time.Second
	}
	if opts.ExchangeTimeout == 0 {
		opts.ExchangeTimeout = 20 * time.Second
	}
	if opts.AckInterval == 0 {
		opts.AckInterval = 2 * time.Second
	}
	if opts.MigrationTimeout == 0 {
		opts.MigrationTimeout = 25 * time.Second
	}
	return opts
}

func GetFloodMiddleware(log *zap.Logger) []telegram.Middleware {
	waiter := floodwait.NewSimpleWaiter().WithMaxRetries(10)
	return []telegram.Middleware{
		waiter,
		botRateLimiter,
	}
}

// GetUserbotFloodMiddleware keeps flood wait retries but avoids strict
// per-RPC throttling so upload.saveBigFilePart can saturate MTProto throughput.
func GetUserbotFloodMiddleware(log *zap.Logger) []telegram.Middleware {
	waiter := floodwait.NewSimpleWaiter().WithMaxRetries(10)
	return []telegram.Middleware{
		waiter,
	}
}
