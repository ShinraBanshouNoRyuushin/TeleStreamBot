//go:build windows

package main

func guiSupported() bool {
	return true
}

func runServerWithGUI() {
	hideConsoleWindow()
	go runServer()
	runGUI()
}
