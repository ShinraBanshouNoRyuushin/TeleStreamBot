//go:build !windows

package main

func hideConsoleWindow()                {}
func setConsoleTitle(_ string)          {}
func createNamedWindow(_ string) uintptr { return 0 }
