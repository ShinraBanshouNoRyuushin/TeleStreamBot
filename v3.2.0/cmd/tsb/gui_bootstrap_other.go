//go:build !windows

package main

func guiSupported() bool {
	return false
}

func runServerWithGUI() {
	runServer()
}
