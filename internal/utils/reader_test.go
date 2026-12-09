package utils

import (
	"context"
	"errors"
	"io"
	"testing"
)

func TestSlicePartBoundsAndShortReadSafety(t *testing.T) {
	data := []byte("0123456789")
	if got := string(slicePartBounds(data, 1, 1, 2, 7)); got != "23456" {
		t.Fatalf("single part got %q, want 23456", got)
	}
	if got := string(slicePartBounds(data, 1, 3, 4, 5)); got != "456789" {
		t.Fatalf("first part got %q, want 456789", got)
	}
	if got := string(slicePartBounds(data, 2, 3, 4, 5)); got != "0123456789" {
		t.Fatalf("middle part got %q, want full", got)
	}
	if got := string(slicePartBounds(data, 3, 3, 4, 5)); got != "01234" {
		t.Fatalf("last part got %q, want 01234", got)
	}
	// Short read: lastPartCut > len(data) must clamp safely without panicking
	if got := string(slicePartBounds(data[:3], 3, 3, 0, 99)); got != "012" {
		t.Fatalf("short read clamp got %q, want 012", got)
	}
}

func TestTransientNetworkErrorAndStepDown(t *testing.T) {
	if !isTransientNetworkError(errors.New("rpcDoRequest: retryUntilAck: retry limit reached after 5 attempts")) {
		t.Fatal("expected retryUntilAck to be transient")
	}
	if !isTransientNetworkError(context.DeadlineExceeded) {
		t.Fatal("expected DeadlineExceeded to be transient")
	}
	if !isTransientNetworkError(io.EOF) {
		t.Fatal("expected EOF to be transient")
	}
	if isTransientNetworkError(errors.New("rpcDoRequest: rpc error code 400: FILE_REFERENCE_EXPIRED")) {
		t.Fatal("expected FILE_REFERENCE_EXPIRED not to be treated as transient network error")
	}

	if got := stepDownLimit(1024 * 1024); got != 512*1024 {
		t.Fatalf("stepDownLimit(1MB) = %d, want 512KB", got)
	}
	if got := stepDownLimit(512 * 1024); got != 256*1024 {
		t.Fatalf("stepDownLimit(512KB) = %d, want 256KB", got)
	}
	if got := stepDownLimit(256 * 1024); got != 256*1024 {
		t.Fatalf("stepDownLimit(256KB) = %d, want 256KB", got)
	}
}
