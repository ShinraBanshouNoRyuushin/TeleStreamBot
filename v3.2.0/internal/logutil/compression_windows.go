//go:build windows

package logutil

import (
	"os"
	"unsafe"

	"golang.org/x/sys/windows"
)

const (
	fsctlSetCompression   = 0x0009C040
	compressionFormatNone = 0
)

// disableFileCompression disables NTFS per-file compression on an already-open
// file handle. This prevents log files from being handled by compressed-resource
// paths that can trigger WOF Resource Table read failures on some systems.
func disableFileCompression(f *os.File) error {
	if f == nil {
		return nil
	}

	h := windows.Handle(f.Fd())
	format := uint16(compressionFormatNone)
	var returned uint32

	return windows.DeviceIoControl(
		h,
		fsctlSetCompression,
		(*byte)(unsafe.Pointer(&format)),
		uint32(unsafe.Sizeof(format)),
		nil,
		0,
		&returned,
		nil,
	)
}
