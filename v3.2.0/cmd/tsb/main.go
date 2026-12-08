package main

import (
	"os"
	"strings"
)

const versionString = "3.2.0"

func main() {
	mode := "server"
	for _, arg := range os.Args[1:] {
		if strings.HasPrefix(arg, "--mode=") {
			mode = strings.TrimPrefix(arg, "--mode=")
		}
	}

	switch mode {
	case "user-session":
		runUserSessionSetup()
	default:
		if shouldRunGUI() {
			runServerWithGUI()
			return
		}
		runServer()
	}
}
