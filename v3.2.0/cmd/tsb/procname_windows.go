//go:build windows

package main

import (
	"syscall"
	"unsafe"
)

var (
	kernel32           = syscall.NewLazyDLL("kernel32.dll")
	user32             = syscall.NewLazyDLL("user32.dll")
	pSetConsoleTitle    = kernel32.NewProc("SetConsoleTitleW")
	pGetConsoleWindow   = kernel32.NewProc("GetConsoleWindow")
	pShowWindow         = user32.NewProc("ShowWindow")
	pCreateWindowExW    = user32.NewProc("CreateWindowExW")
	pRegisterClassExW   = user32.NewProc("RegisterClassExW")
	pDefWindowProcW     = user32.NewProc("DefWindowProcW")
	pGetModuleHandleW   = kernel32.NewProc("GetModuleHandleW")
)

const (
	swHide    = 0
	swShow    = 5
	swRestore = 9
)

// hideConsoleWindow hides the console window (for parent/GUI mode).
func hideConsoleWindow() {
	hwnd, _, _ := pGetConsoleWindow.Call()
	if hwnd != 0 {
		pShowWindow.Call(hwnd, swHide)
	}
}

// setConsoleTitle sets the console window title (for Task Manager visibility).
func setConsoleTitle(title string) {
	p, _ := syscall.UTF16PtrFromString(title)
	pSetConsoleTitle.Call(uintptr(unsafe.Pointer(p)))
}

// createNamedWindow creates a hidden window with the given title so the
// process appears in Task Manager with that name.
func createNamedWindow(title string) uintptr {
	className, _ := syscall.UTF16PtrFromString("TSB_" + title)
	windowName, _ := syscall.UTF16PtrFromString(title)

	hInst, _, _ := pGetModuleHandleW.Call(0)

	wc := wndClassExW{
		cbSize:    uint32(unsafe.Sizeof(wndClassExW{})),
		lpfnWndProc: syscall.NewCallback(defaultWndProc),
		hInstance: hInst,
		lpszClassName: uintptr(unsafe.Pointer(className)),
	}
	pRegisterClassExW.Call(uintptr(unsafe.Pointer(&wc)))

	hwnd, _, _ := pCreateWindowExW.Call(
		0,                                    // dwExStyle
		uintptr(unsafe.Pointer(className)),   // lpClassName
		uintptr(unsafe.Pointer(windowName)),  // lpWindowName
		0,                                    // dwStyle (invisible)
		0, 0, 0, 0,                           // x, y, w, h
		0,                                    // hWndParent
		0,                                    // hMenu
		hInst,                                // hInstance
		0,                                    // lpParam
	)
	return hwnd
}

func defaultWndProc(hwnd, msg, wParam, lParam uintptr) uintptr {
	ret, _, _ := pDefWindowProcW.Call(hwnd, msg, wParam, lParam)
	return ret
}

type wndClassExW struct {
	cbSize        uint32
	style         uint32
	lpfnWndProc   uintptr
	cbClsExtra    int32
	cbWndExtra    int32
	hInstance     uintptr
	hIcon         uintptr
	hCursor       uintptr
	hbrBackground uintptr
	lpszMenuName  uintptr
	lpszClassName uintptr
	hIconSm       uintptr
}
