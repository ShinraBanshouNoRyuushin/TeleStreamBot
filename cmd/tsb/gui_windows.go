//go:build windows

package main

import (
	"fmt"
	"net/http"
	"os"
	"path/filepath"
	"strings"
	"syscall"
	"time"
	"unsafe"

	webview2 "github.com/jchv/go-webview2"
)

// ════════════════════════════════════════════════════════════════════
// Win32 Constants
// ════════════════════════════════════════════════════════════════════

const (
	wmDestroy  = 0x0002
	wmClose    = 0x0010
	wmCommand  = 0x0111
	wmApp      = 0x8000
	wmTrayIcon = wmApp + 1

	wmLButtonUp = 0x0202
	wmRButtonUp = 0x0205

	wmSetIcon = 0x0080

	nimAdd    = 0x00000000
	nimDelete = 0x00000002

	nifMessage = 0x00000001
	nifIcon    = 0x00000002
	nifTip     = 0x00000004

	idiApplication = 32512

	tpmBottomAlign = 0x0020
	tpmLeftAlign   = 0x0000
	tpmRightButton = 0x0002

	mfString    = 0x00000000
	mfSeparator = 0x00000800

	// Menu item IDs
	idOpenWebsite = 1002
	idExit        = 1004

	imageIcon     = 1
	lrShared      = 0x00008000
	lrDefaultSize = 0x00000040

	iconSmall = 0
	iconBig   = 1

	// DWM window color attributes (Windows 11 / newer Win10 builds).
	dwmwaCaptionColor = 35
	dwmwaTextColor    = 36

	// COLORREF is 0x00BBGGRR.
	colorrefTitleBarNavy       = 0x00743A0E
	colorrefTitleTextNeonPink  = 0x008043FF
)

// ════════════════════════════════════════════════════════════════════
// Win32 Structs
// ════════════════════════════════════════════════════════════════════

type notifyIconData struct {
	cbSize           uint32
	hWnd             uintptr
	uID              uint32
	uFlags           uint32
	uCallbackMessage uint32
	hIcon            uintptr
	szTip            [128]uint16
	dwState          uint32
	dwStateMask      uint32
	szInfo           [256]uint16
	uVersion         uint32
	szInfoTitle      [64]uint16
	dwInfoFlags      uint32
	guidItem         [16]byte
	hBalloonIcon     uintptr
}

type point struct {
	x, y int32
}

// ════════════════════════════════════════════════════════════════════
// Win32 DLL Procs
// ════════════════════════════════════════════════════════════════════

var (
	shell32              = syscall.NewLazyDLL("shell32.dll")
	dwmapi               = syscall.NewLazyDLL("dwmapi.dll")
	pShellNotifyIconW    = shell32.NewProc("Shell_NotifyIconW")
	pShellExecuteW       = shell32.NewProc("ShellExecuteW")
	pDwmSetWindowAttribute = dwmapi.NewProc("DwmSetWindowAttribute")
	pLoadIconW           = user32.NewProc("LoadIconW")
	pLoadImageW          = user32.NewProc("LoadImageW")
	pPostQuitMessage     = user32.NewProc("PostQuitMessage")
	pDestroyWindow       = user32.NewProc("DestroyWindow")
	pCreatePopupMenu     = user32.NewProc("CreatePopupMenu")
	pAppendMenuW         = user32.NewProc("AppendMenuW")
	pTrackPopupMenu      = user32.NewProc("TrackPopupMenu")
	pDestroyMenu         = user32.NewProc("DestroyMenu")
	pGetCursorPos        = user32.NewProc("GetCursorPos")
	pSetForegroundWindow = user32.NewProc("SetForegroundWindow")
	pIsWindowVisible     = user32.NewProc("IsWindowVisible")
	pSetWindowLongPtrW   = user32.NewProc("SetWindowLongPtrW")
	pCallWindowProcW     = user32.NewProc("CallWindowProcW")
	pSendMessageW        = user32.NewProc("SendMessageW")
)

// ════════════════════════════════════════════════════════════════════
// GUI State
// ════════════════════════════════════════════════════════════════════

var (
	trayNID     notifyIconData
	guiPort     int // server port, loaded from env
	wvWindow    webview2.WebView
	wvHwnd      uintptr
	origWndProc uintptr
	trayHwnd    uintptr // the HWND that owns the tray icon
)

// ════════════════════════════════════════════════════════════════════
// Port Resolution
// ════════════════════════════════════════════════════════════════════

// loadPort reads the PORT value without requiring full config bootstrap.
func loadPort() int {
	p := readRuntimeInt("PORT", 8080)
	if p > 0 {
		return p
	}
	return 8080
}

func getServerURL() string {
	return fmt.Sprintf("http://127.0.0.1:%d", guiPort)
}

// resolveLocalCacheRoot returns the local cache root for this TSB instance.
// Prefer the current working directory (project/local run), fall back to the
// executable directory if cwd isn't available.
func resolveLocalCacheRoot() string {
	if cwd, err := os.Getwd(); err == nil && strings.TrimSpace(cwd) != "" {
		return filepath.Join(cwd, "cache")
	}
	if exePath, err := os.Executable(); err == nil && strings.TrimSpace(exePath) != "" {
		return filepath.Join(filepath.Dir(exePath), "cache")
	}
	return filepath.Join(".", "cache")
}

// prepareWebViewDataPath creates a local WebView2 profile path and clears the
// per-session browser cache on each launch so stale UI assets can't persist.
func prepareWebViewDataPath() string {
	base := filepath.Join(resolveLocalCacheRoot(), "webview2")
	session := filepath.Join(base, "session")

	_ = os.MkdirAll(base, 0755)
	_ = os.RemoveAll(session)
	if err := os.MkdirAll(session, 0755); err != nil {
		return ""
	}
	return session
}

// ════════════════════════════════════════════════════════════════════
// Wait for Server
// ════════════════════════════════════════════════════════════════════

// waitForServer polls the server's root endpoint until it responds.
func waitForServer() {
	client := &http.Client{Timeout: 2 * time.Second}
	url := getServerURL() + "/"
	for {
		resp, err := client.Get(url)
		if err == nil {
			resp.Body.Close()
			return
		}
		time.Sleep(500 * time.Millisecond)
	}
}

func setWindowColorAttribute(hwnd uintptr, attribute uint32, color uint32) {
	if hwnd == 0 {
		return
	}
	value := color
	pDwmSetWindowAttribute.Call(
		hwnd,
		uintptr(attribute),
		uintptr(unsafe.Pointer(&value)),
		uintptr(unsafe.Sizeof(value)),
	)
}

func applyWindowTitleBarColors(hwnd uintptr) {
	setWindowColorAttribute(hwnd, dwmwaCaptionColor, colorrefTitleBarNavy)
	setWindowColorAttribute(hwnd, dwmwaTextColor, colorrefTitleTextNeonPink)
}

// ════════════════════════════════════════════════════════════════════
// GUI Entry Point
// ════════════════════════════════════════════════════════════════════

func runGUI() {
	guiPort = loadPort()
	webviewDataPath := prepareWebViewDataPath()

	hInst, _, _ := pGetModuleHandleW.Call(0)

	// Load the embedded custom icon by its named resource "APP".
	// go-winres stores the group icon under the string key "APP" (not an integer
	// ID), so we must pass a UTF-16 string pointer, not MAKEINTRESOURCE.
	appIconName, _ := syscall.UTF16PtrFromString("APP")
	icon, _, _ := pLoadImageW.Call(
		hInst,
		uintptr(unsafe.Pointer(appIconName)),
		uintptr(imageIcon),
		0, 0,
		uintptr(lrDefaultSize|lrShared),
	)
	if icon == 0 {
		// Second attempt via LoadIconW with same name
		icon, _, _ = pLoadIconW.Call(hInst, uintptr(unsafe.Pointer(appIconName)))
	}
	if icon == 0 {
		// Final fallback: generic Windows icon
		icon, _, _ = pLoadIconW.Call(0, uintptr(idiApplication))
	}

	// Create WebView2 window immediately (no server wait)
	wvWindow = webview2.NewWithOptions(webview2.WebViewOptions{
		Debug:     false,
		DataPath:  webviewDataPath,
		AutoFocus: true,
		WindowOptions: webview2.WindowOptions{
			Title:  "TeleStream Bot",
			Width:  1280,
			Height: 820,
			Center: true,
			// IconId is not used — we apply the icon via WM_SETICON below.
		},
	})
	if wvWindow == nil {
		return
	}

	// Get the underlying HWND for subclassing and tray
	wvHwnd = uintptr(wvWindow.Window())
	trayHwnd = wvHwnd
	applyWindowTitleBarColors(wvHwnd)

	// Set window icon explicitly via WM_SETICON (ensures title bar + taskbar show it)
	pSendMessageW.Call(wvHwnd, wmSetIcon, uintptr(iconSmall), icon)
	pSendMessageW.Call(wvHwnd, wmSetIcon, uintptr(iconBig), icon)

	// Subclass the WebView window to intercept WM_CLOSE → hide to tray
	// GWLP_WNDPROC = -4; use ^uintptr(3) to represent it as unsigned.
	origWndProc, _, _ = pSetWindowLongPtrW.Call(
		wvHwnd,
		^uintptr(3),
		syscall.NewCallback(wvSubclassProc),
	)

	// Setup system tray icon
	setupTrayIcon(trayHwnd, icon)

	// Show a loading page instantly, then navigate to server once ready
	wvWindow.SetHtml(loadingHTML)

	// Wait for server in background, then navigate
	go func() {
		waitForServer()
		wvWindow.Dispatch(func() {
			wvWindow.Navigate(getServerURL() + "/ui")
		})
	}()

	// Blocks until Terminate() is called (from tray "Exit")
	wvWindow.Run()

	// Cleanup
	removeTrayIcon()
	wvWindow.Destroy()
}

// ════════════════════════════════════════════════════════════════════
// Window Subclass Procedure
// ════════════════════════════════════════════════════════════════════

// wvSubclassProc intercepts messages on the WebView's HWND.
// WM_CLOSE hides the window to tray instead of destroying it.
// WM_TRAYICON handles tray icon clicks.
// WM_COMMAND handles tray menu selections.
func wvSubclassProc(hwnd, msgID, wParam, lParam uintptr) uintptr {
	switch msgID {
	case wmClose:
		// Hide to tray instead of closing
		pShowWindow.Call(hwnd, swHide)
		return 0

	case wmTrayIcon:
		switch lParam & 0xFFFF {
		case wmLButtonUp:
			showWebViewWindow()
		case wmRButtonUp:
			showTrayMenu(hwnd)
		}
		return 0

	case wmCommand:
		handleMenuCommand(wParam & 0xFFFF)
		return 0
	}

	// Forward everything else to the original WebView window proc
	ret, _, _ := pCallWindowProcW.Call(origWndProc, hwnd, msgID, wParam, lParam)
	return ret
}

// ════════════════════════════════════════════════════════════════════
// System Tray
// ════════════════════════════════════════════════════════════════════

func setupTrayIcon(hwnd, hIcon uintptr) {
	trayNID = notifyIconData{
		cbSize:           uint32(unsafe.Sizeof(notifyIconData{})),
		hWnd:             hwnd,
		uID:              1,
		uFlags:           nifMessage | nifIcon | nifTip,
		uCallbackMessage: wmTrayIcon,
		hIcon:            hIcon,
	}
	tip, _ := syscall.UTF16FromString("TeleStream Bot")
	copy(trayNID.szTip[:], tip)

	pShellNotifyIconW.Call(nimAdd, uintptr(unsafe.Pointer(&trayNID)))
}

func removeTrayIcon() {
	pShellNotifyIconW.Call(nimDelete, uintptr(unsafe.Pointer(&trayNID)))
}

func showTrayMenu(hwnd uintptr) {
	hMenu, _, _ := pCreatePopupMenu.Call()

	appendMenu(hMenu, idOpenWebsite, "Open website in browser")
	appendMenuSep(hMenu)
	appendMenu(hMenu, idExit, "Exit")

	var pt point
	pGetCursorPos.Call(uintptr(unsafe.Pointer(&pt)))
	pSetForegroundWindow.Call(hwnd)
	pTrackPopupMenu.Call(hMenu, tpmBottomAlign|tpmLeftAlign|tpmRightButton,
		uintptr(pt.x), uintptr(pt.y), 0, hwnd, 0)
	pDestroyMenu.Call(hMenu)
}

func appendMenu(hMenu uintptr, id uint16, text string) {
	t, _ := syscall.UTF16PtrFromString(text)
	pAppendMenuW.Call(hMenu, mfString, uintptr(id), uintptr(unsafe.Pointer(t)))
}

func appendMenuSep(hMenu uintptr) {
	pAppendMenuW.Call(hMenu, mfSeparator, 0, 0)
}

// ════════════════════════════════════════════════════════════════════
// Menu Handlers
// ════════════════════════════════════════════════════════════════════

func handleMenuCommand(id uintptr) {
	switch id {
	case idOpenWebsite:
		openInBrowser(getServerURL() + "/ui")

	case idExit:
		// Terminate the WebView run loop, which unblocks runGUI
		if wvWindow != nil {
			wvWindow.Terminate()
		}
	}
}

func showWebViewWindow() {
	visible, _, _ := pIsWindowVisible.Call(wvHwnd)
	if visible == 0 {
		pShowWindow.Call(wvHwnd, swRestore)
	}
	applyWindowTitleBarColors(wvHwnd)
	pSetForegroundWindow.Call(wvHwnd)
}

// openInBrowser opens a URL in the user's default browser via ShellExecuteW.
func openInBrowser(url string) {
	verb, _ := syscall.UTF16PtrFromString("open")
	target, _ := syscall.UTF16PtrFromString(url)
	pShellExecuteW.Call(0,
		uintptr(unsafe.Pointer(verb)),
		uintptr(unsafe.Pointer(target)),
		0, 0, uintptr(swShow))
}

// ════════════════════════════════════════════════════════════════════
// Loading Page
// ════════════════════════════════════════════════════════════════════

const loadingHTML = `<!DOCTYPE html>
<html><head><style>
*{margin:0;padding:0;box-sizing:border-box}
body{background:#1a1a2e;color:#eaeaea;font-family:'Segoe UI',sans-serif;
display:flex;align-items:center;justify-content:center;height:100vh}
.wrap{text-align:center}
h1{font-size:1.8rem;margin-bottom:1rem;color:#e94560}
.spinner{width:48px;height:48px;margin:1.5rem auto;border:4px solid #2a2a4a;
border-top:4px solid #e94560;border-radius:50%;animation:spin 0.8s linear infinite}
@keyframes spin{to{transform:rotate(360deg)}}
p{color:#a0a0a0;font-size:0.95rem}
</style></head><body>
<div class="wrap">
<h1>TeleStream Bot</h1>
<div class="spinner"></div>
<p>Starting server…</p>
</div></body></html>`
