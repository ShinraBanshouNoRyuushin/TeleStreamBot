package main

import (
	"os"
	"path/filepath"
	"strconv"
	"strings"
)

func shouldRunGUI() bool {
	if !guiSupported() {
		return false
	}
	return readRuntimeInt("GUI", 0) == 1
}

func readRuntimeInt(key string, fallback int) int {
	if v, ok := lookupRuntimeEnv(key); ok {
		if n, err := strconv.Atoi(v); err == nil {
			return n
		}
	}
	return fallback
}

func lookupRuntimeEnv(key string) (string, bool) {
	if v, ok := os.LookupEnv(key); ok {
		return strings.TrimSpace(v), true
	}

	for _, envName := range []string{"telestreambot.env", "fsb.env"} {
		data, err := os.ReadFile(filepath.Clean(envName))
		if err != nil {
			continue
		}
		for _, line := range strings.Split(string(data), "\n") {
			line = strings.TrimSpace(line)
			if line == "" || strings.HasPrefix(line, "#") {
				continue
			}
			if !strings.HasPrefix(line, key+"=") {
				continue
			}
			val := strings.TrimSpace(strings.TrimPrefix(line, key+"="))
			val = strings.Trim(val, `"'`)
			return val, true
		}
	}

	return "", false
}
