package main

import (
	"errors"
	"io/fs"
	"os"
	"path/filepath"
	"strings"
)

// 只处理本程序拥有的数据，不读取项目目录、历史内容或系统 Shell 配置。
func cleanProfile(base string, full bool) error {
	if !filepath.IsAbs(base) {
		return errors.New("配置根目录无效")
	}
	parent, err := os.OpenRoot(base)
	if err != nil {
		return err
	}
	defer parent.Close()
	st, err := parent.Lstat("toshell")
	if errors.Is(err, fs.ErrNotExist) {
		return nil
	}
	if err != nil {
		return err
	}
	if !st.IsDir() || st.Mode()&os.ModeSymlink != 0 {
		return errors.New("配置目录不是普通目录")
	}
	root, err := parent.OpenRoot("toshell")
	if err != nil {
		return err
	}
	defer root.Close()
	entries, err := fs.ReadDir(root.FS(), ".")
	if err != nil {
		return err
	}
	var files []string
	for _, item := range entries {
		name := item.Name()
		if strings.EqualFold(name, "WebView2") && !item.IsDir() {
			return errors.New("缓存路径不是普通目录，已保留")
		}
		if !(full && strings.EqualFold(name, "state.json")) && !stateTemp(name) {
			continue
		}
		if !item.Type().IsRegular() {
			return errors.New("状态文件类型异常，已保留")
		}
		files = append(files, name)
	}
	// 先清理应用私有缓存。若 WebView2 尚未释放文件，保留用户状态以便重试。
	if err = root.RemoveAll("WebView2"); err != nil {
		return err
	}
	for _, name := range files {
		if err = root.Remove(name); err != nil && !errors.Is(err, fs.ErrNotExist) {
			return err
		}
	}
	remaining, err := fs.ReadDir(root.FS(), ".")
	if err != nil {
		return err
	}
	if len(remaining) != 0 {
		return nil
	}
	root.Close()
	if err = parent.Remove("toshell"); errors.Is(err, fs.ErrNotExist) {
		return nil
	}
	return err
}

func stateTemp(name string) bool {
	suffix, ok := strings.CutPrefix(name, ".state-")
	if !ok || len(suffix) == 0 || len(suffix) > 10 {
		return false
	}
	for _, c := range suffix {
		if c < '0' || c > '9' {
			return false
		}
	}
	return true
}

func pauseMarker(name string) bool {
	key, ok := strings.CutPrefix(name, "toshell-pause-")
	if !ok {
		return false
	}
	token, pane, hasPane := strings.Cut(key, ".")
	if len(token) != 26 {
		return false
	}
	for _, c := range token {
		if !(c >= 'A' && c <= 'Z' || c >= '2' && c <= '7') {
			return false
		}
	}
	if !hasPane {
		return true
	}
	// 对应前端 randomUUID 以及旧版 WebView2 上的 32 位十六进制备用标识。
	if len(pane) != 36 && len(pane) != 32 {
		return false
	}
	for i, c := range pane {
		if len(pane) == 36 && (i == 8 || i == 13 || i == 18 || i == 23) {
			if c != '-' {
				return false
			}
			continue
		}
		if !(c >= 'a' && c <= 'f' || c >= '0' && c <= '9') {
			return false
		}
	}
	return true
}

// 异常退出可能留下空的暂停标记。绝不递归清理临时目录或其中的非空文件夹。
func cleanMarkers(temp string) error {
	if !filepath.IsAbs(temp) {
		return errors.New("临时目录无效")
	}
	root, err := os.OpenRoot(temp)
	if err != nil {
		return err
	}
	defer root.Close()
	entries, err := fs.ReadDir(root.FS(), ".")
	if err != nil {
		return err
	}
	for _, entry := range entries {
		if !entry.IsDir() || !pauseMarker(entry.Name()) {
			continue
		}
		files, e := fs.ReadDir(root.FS(), entry.Name())
		if errors.Is(e, fs.ErrNotExist) {
			continue
		}
		if e != nil {
			return e
		}
		if len(files) == 0 {
			if e = root.Remove(entry.Name()); e != nil && !errors.Is(e, fs.ErrNotExist) {
				return e
			}
		}
	}
	return nil
}
