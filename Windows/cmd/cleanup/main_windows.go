package main

import (
	"errors"
	"os"
	"path/filepath"
	"time"

	"golang.org/x/sys/windows"
)

func main() {
	if len(os.Args) != 2 || (os.Args[1] != "--full" && os.Args[1] != "--keep") {
		os.Exit(2)
	}
	base, err := os.UserConfigDir()
	if err != nil || !filepath.IsAbs(base) {
		os.Exit(3)
	}
	dir, err := windows.UTF16PtrFromString(filepath.Join(base, "toshell"))
	if err != nil {
		os.Exit(3)
	}
	attrs, err := windows.GetFileAttributes(dir)
	if err == nil && attrs&windows.FILE_ATTRIBUTE_REPARSE_POINT != 0 {
		os.Exit(4)
	}
	if err != nil && !os.IsNotExist(err) {
		os.Exit(4)
	}
	// WebView2 子进程退出时可能仍短暂占用缓存，不强制结束任何进程。
	for attempt := 0; attempt < 7; attempt++ {
		err = cleanProfile(base, os.Args[1] == "--full")
		if !errors.Is(err, windows.ERROR_SHARING_VIOLATION) && !errors.Is(err, windows.ERROR_ACCESS_DENIED) && !errors.Is(err, windows.ERROR_DIR_NOT_EMPTY) {
			break
		}
		time.Sleep(250 * time.Millisecond)
	}
	if err != nil {
		os.Exit(5)
	}
	if cleanMarkers(os.TempDir()) != nil {
		os.Exit(6)
	}
}
