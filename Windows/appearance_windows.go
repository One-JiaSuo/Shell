package main

import (
	"fmt"
	"os"
	"sync"
	"unsafe"

	"golang.org/x/sys/windows"
)

const windowClass = "ToshellWindow"
const exStyle = ^uintptr(19) // GWL_EXSTYLE = -20
const layered = 0x00080000

var (
	findWindow = userDLL.NewProc("FindWindowExW")
	getStyle   = userDLL.NewProc("GetWindowLongW")
	setStyle   = userDLL.NewProc("SetWindowLongW")
	setAlpha   = userDLL.NewProc("SetLayeredWindowAttributes")
)

func mainHandle() uintptr {
	name, _ := windows.UTF16PtrFromString(windowClass)
	var h uintptr
	for {
		h, _, _ = findWindow.Call(0, h, uintptr(unsafe.Pointer(name)), 0)
		if h == 0 {
			return 0
		}
		var pid uint32
		if _, e := windows.GetWindowThreadProcessId(windows.HWND(h), &pid); e == nil && pid == uint32(os.Getpid()) {
			return h
		}
	}
}

func shiftAtLaunch() bool {
	state, _, _ := userDLL.NewProc("GetAsyncKeyState").Call(0x10)
	return state&0x8000 != 0
}
func (a *Host) SkipRestore() bool { return a.skipRestore }

type opacityState struct {
	mu      sync.Mutex
	addedTo uintptr
}

// 对主窗口整体设置 alpha，不能用 WebView 内容的 CSS 淡化代替桌面透视。
func (a *Host) SetOpacity(percent int) error {
	if percent < 55 || percent > 100 {
		return fmt.Errorf("窗口不透明度应为 55%% 到 100%%")
	}
	state := &a.opacity
	state.mu.Lock()
	defer state.mu.Unlock()
	h := mainHandle()
	if h == 0 {
		return fmt.Errorf("无法定位本应用主窗口")
	}
	style, _, _ := getStyle.Call(h, exStyle)
	added := style&layered == 0
	if added {
		if percent == 100 {
			return nil
		}
		setStyle.Call(h, exStyle, style|layered)
		actual, _, _ := getStyle.Call(h, exStyle)
		if actual&layered == 0 {
			return fmt.Errorf("当前窗口不支持透明效果")
		}
		state.addedTo = h
	}
	alpha := uintptr((percent*255 + 50) / 100)
	applied, _, _ := setAlpha.Call(h, 0, alpha, 2) // LWA_ALPHA
	if state.addedTo == h && (percent == 100 || (added && applied == 0)) {
		latest, _, _ := getStyle.Call(h, exStyle)
		setStyle.Call(h, exStyle, latest&^layered)
		state.addedTo = 0
	}
	if applied == 0 {
		return fmt.Errorf("Windows 未能设置窗口透明度，已保留原值")
	}
	return nil
}
