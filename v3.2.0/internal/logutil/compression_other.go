//go:build !windows

package logutil

import "os"

func disableFileCompression(_ *os.File) error {
	return nil
}
