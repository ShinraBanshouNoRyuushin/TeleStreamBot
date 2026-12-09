package bot

import (
	"context"
	"testing"
	"time"

	"github.com/celestix/gotgproto"
	"github.com/gotd/td/bin"
	"github.com/gotd/td/tg"
)

type noopInvoker struct{ calls int }

func (n *noopInvoker) Invoke(ctx context.Context, input bin.Encoder, output bin.Decoder) error {
	n.calls++
	return nil
}

func TestDynamicRateLimiterAndMTProtoOpts(t *testing.T) {
	lim := &DynamicRateLimiter{}
	lim.Update(0, 1) // unlimited
	inv := &noopInvoker{}
	fn := lim.Handle(inv)
	for i := 0; i < 5; i++ {
		if err := fn(context.Background(), nil, nil); err != nil {
			t.Fatalf("unlimited invoke failed: %v", err)
		}
	}
	if inv.calls != 5 {
		t.Fatalf("expected 5 calls, got %d", inv.calls)
	}

	lim.Update(100, 5)
	if err := fn(context.Background(), nil, nil); err != nil {
		t.Fatalf("rate-limited invoke failed: %v", err)
	}

	opts := ApplyResilientMTProtoOpts(&gotgproto.ClientOpts{})
	if opts.RetryInterval != 2*time.Second || opts.MaxRetries != 8 || opts.DialTimeout != 20*time.Second {
		t.Fatalf("unexpected resilient MTProto opts: %+v", opts)
	}

	// Deterministic session filename per token
	f1 := workerSessionFilename("123:ABC")
	f2 := workerSessionFilename("123:ABC")
	f3 := workerSessionFilename("456:DEF")
	if f1 != f2 || f1 == f3 {
		t.Fatalf("session filename not deterministic/unique: %s vs %s vs %s", f1, f2, f3)
	}
	var _ tg.Invoker = inv
}
