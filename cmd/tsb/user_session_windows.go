//go:build windows

package main

import (
	"bufio"
	"fmt"
	"os"
	"time"

	"Eien/TeleStreamBot/config"
	"Eien/TeleStreamBot/internal/userbot"
	"Eien/TeleStreamBot/internal/utils"
)

func runUserSessionSetup() {
	setConsoleTitle("User Session Setup")
	createNamedWindow("User Session Setup")

	lockFile := userbot.UserSessionSetupLockFile()
	_ = os.WriteFile(lockFile, []byte(time.Now().Format(time.RFC3339)), 0644)
	defer os.Remove(lockFile)

	utils.InitLogger(true)
	log := utils.Logger.Named("UserSessionSetup")
	config.Load(log)

	fmt.Println("============================================================")
	fmt.Println("TeleStream Bot - User Session Setup")
	fmt.Println("============================================================")
	fmt.Println("This window will authenticate a USER account and create:")
	fmt.Printf("  %s\n", userbot.UserSessionOutputFile())
	fmt.Println("")
	fmt.Println("Enter your phone number, OTP code, and 2FA password when asked.")
	fmt.Println("")

	path, err := userbot.GenerateUserSessionInteractive(log)
	if err != nil {
		fmt.Println("[ERROR] User session generation failed:", err)
		fmt.Println("Fix inputs and run this again:")
		fmt.Println("  tsb.exe --mode=user-session")
		fmt.Println("")
		fmt.Print("Press Enter to close...")
		_, _ = bufio.NewReader(os.Stdin).ReadString('\n')
		return
	}

	fmt.Println("[OK] User session file generated:", path)
	fmt.Println("TeleStream Bot will auto-detect and use it within ~20 seconds.")
	fmt.Println("")
	fmt.Print("Press Enter to close...")
	_, _ = bufio.NewReader(os.Stdin).ReadString('\n')
}
