package main

import (
	"encoding/json"
	"fmt"
	"io"
	"os"
	"path/filepath"
	"regexp"
	"sort"
	"strings"
)

type Request struct {
	ID          string
	Shell       string
	Dir         string
	Cols        int
	Rows        int
	Host        string
	Port        int
	Integration bool
}

var idPattern = regexp.MustCompile("^[a-zA-Z0-9_-]{1,60}$")
var hostPattern = regexp.MustCompile("^([a-zA-Z0-9_][a-zA-Z0-9_.-]*@)?[a-zA-Z0-9_][a-zA-Z0-9._-]*$")
var simple = regexp.MustCompile("^[a-zA-Z0-9_][a-zA-Z0-9_.:/-]{0,126}$")

func remoteArgs(req Request) ([]string, error) {
	if req.Port < 0 || req.Port > 65535 || len(req.Host) > 254 || !hostPattern.MatchString(req.Host) {
		return nil, fmt.Errorf("服务器地址或端口不合法")
	}
	args := []string{}
	if req.Port > 0 {
		key := "-p"
		if req.Shell == "sftp" {
			key = "-P"
		}
		args = append(args, key, fmt.Sprint(req.Port))
	}
	return append(args, req.Host), nil
}
func validSize(n, m int) bool { return n >= 2 && n <= 1200 && m >= 1 && m <= 800 }
func launchDirectory(dir string) (string, error) {
	if dir == "" {
		home, err := os.UserHomeDir()
		if err != nil {
			return "", fmt.Errorf("无法定位个人主目录")
		}
		dir = home
	}
	if filepath.IsAbs(dir) {
		if st, err := os.Stat(dir); err == nil && st.IsDir() {
			return filepath.Clean(dir), nil
		}
	}
	return "", fmt.Errorf("原工作目录不可用，请检查磁盘或重新选择目录")
}
func limited(path string, limit int64) ([]byte, error) {
	st, err := os.Lstat(path)
	if err != nil {
		return nil, err
	}
	if !st.Mode().IsRegular() || st.Size() > limit {
		return nil, fmt.Errorf("文件格式或大小不符合要求")
	}
	f, err := os.Open(path)
	if err != nil {
		return nil, err
	}
	defer f.Close()
	b, err := io.ReadAll(io.LimitReader(f, limit+1))
	if int64(len(b)) > limit {
		return nil, fmt.Errorf("文件过大")
	}
	return b, err
}
func projectScripts(dir string) []string {
	for i := 0; i < 6; i++ {
		data, err := limited(filepath.Join(dir, "package.json"), 524288)
		if err == nil {
			var p struct{ Scripts map[string]string }
			if json.Unmarshal(data, &p) != nil {
				return nil
			}
			var names []string
			for name := range p.Scripts {
				if simple.MatchString(name) {
					names = append(names, name)
				}
			}
			sort.Strings(names)
			return names
		}
		if !os.IsNotExist(err) {
			break
		}
		if _, err := os.Stat(filepath.Join(dir, ".git")); err == nil {
			break
		}
		parent := filepath.Dir(dir)
		if parent == dir {
			break
		}
		dir = parent
	}
	return nil
}
func localChoices(kind, dir, part string) []string {
	if !filepath.IsAbs(dir) || len(part) > 500 || strings.ContainsAny(part, "\r\n\x00") {
		return nil
	}
	if kind == "scripts" {
		return projectScripts(dir)
	}
	if kind == "branch" {
		dir = filepath.Join(dir, ".git", "refs", "heads")
		list := []string{}
		seen := 0
		filepath.WalkDir(dir, func(path string, d os.DirEntry, e error) error {
			if e != nil {
				return filepath.SkipDir
			}
			seen++
			if seen > 500 {
				return filepath.SkipAll
			}
			if d.Type().IsRegular() {
				name, _ := filepath.Rel(dir, path)
				s := filepath.ToSlash(name)
				if simple.MatchString(s) && !strings.HasSuffix(s, ".lock") {
					list = append(list, s)
				}
			}
			return nil
		})
		return list
	}
	if kind != "files" && kind != "folders" {
		return nil
	}
	if strings.HasPrefix(part, "\\\\") || strings.HasPrefix(part, "//") {
		return nil
	}
	base, leaf := filepath.Split(part)
	target := base
	if !filepath.IsAbs(base) {
		target = filepath.Join(dir, base)
	}
	f, err := os.Open(target)
	if err != nil {
		return nil
	}
	defer f.Close()
	entries, _ := f.ReadDir(1500)
	out := []string{}
	for _, it := range entries {
		if !strings.HasPrefix(strings.ToLower(it.Name()), strings.ToLower(leaf)) || (kind == "folders" && !it.IsDir()) {
			continue
		}
		name := base + it.Name()
		if it.IsDir() {
			name += "\\"
		}
		out = append(out, name)
		if len(out) >= 80 {
			break
		}
	}
	sort.Strings(out)
	return out
}
func writeJSON(dest, txt string) error {
	if len(txt) > 8<<20 || !json.Valid([]byte(txt)) {
		return fmt.Errorf("保存内容无效或超过 8 MiB")
	}
	f, err := os.CreateTemp(filepath.Dir(dest), ".state-*")
	if err != nil {
		return err
	}
	name := f.Name()
	defer os.Remove(name)
	if _, err = f.WriteString(txt); err == nil {
		err = f.Sync()
	}
	if closeErr := f.Close(); err == nil {
		err = closeErr
	}
	if err != nil {
		return err
	}
	return os.Rename(name, dest)
}
