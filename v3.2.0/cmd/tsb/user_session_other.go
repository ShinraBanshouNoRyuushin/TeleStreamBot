//go:build !windows

package main

import "fmt"

func runUserSessionSetup() {
	fmt.Println("User session setup mode is currently implemented for Windows in this build.")
}
