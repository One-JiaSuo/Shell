package main

import (
	"os"
	"path/filepath"
	"strings"
	"testing"
)

func sample(t *testing.T, root, rel string) string {
	t.Helper()
	p := filepath.Join(root, rel)
	if e := os.MkdirAll(filepath.Dir(p), 0700); e != nil {
		t.Fatal(e)
	}
	if e := os.WriteFile(p, []byte("sample"), 0600); e != nil {
		t.Fatal(e)
	}
	return p
}
func verify(t *testing.T, path string, want bool) {
	t.Helper()
	_, e := os.Lstat(path)
	if (want && e != nil) || (!want && !os.IsNotExist(e)) {
		t.Fatalf("文件存在状态不符：%s %v", path, e)
	}
}
func TestFullRemovalAndRepeat(t *testing.T) {
	d := t.TempDir()
	sample(t, d, "toshell/state.json")
	sample(t, d, "toshell/WebView2/Default/Cache/item")
	sample(t, d, "toshell/.state-1234567")
	neighbor := sample(t, d, "another/state.json")
	for range 2 {
		if e := cleanProfile(d, true); e != nil {
			t.Fatal(e)
		}
	}
	verify(t, filepath.Join(d, "toshell"), false)
	verify(t, neighbor, true)
}
func TestPreserveAndAllowlist(t *testing.T) {
	d := t.TempDir()
	prefs := sample(t, d, "toshell/state.json")
	tmp := sample(t, d, "toshell/.state-12345")
	cache := sample(t, d, "toshell/WebView2/Cache/old")
	custom := sample(t, d, "toshell/notes.txt")
	extra := sample(t, d, "toshell/.state-personal")
	if e := cleanProfile(d, false); e != nil {
		t.Fatal(e)
	}
	verify(t, prefs, true)
	verify(t, tmp, false)
	verify(t, cache, false)
	if e := cleanProfile(d, true); e != nil {
		t.Fatal(e)
	}
	verify(t, prefs, false)
	verify(t, custom, true)
	verify(t, extra, true)
}
func TestLinksDoNotReachOtherFiles(t *testing.T) {
	d := t.TempDir()
	outside := t.TempDir()
	keep := sample(t, outside, "state.json")
	link := filepath.Join(d, "toshell")
	if err := os.Symlink(outside, link); err != nil {
		t.Skip(err)
	}
	if e := cleanProfile(d, true); e == nil {
		t.Fatal("不应接受重定向目录")
	}
	verify(t, keep, true)
	if e := os.Remove(link); e != nil {
		t.Fatal(e)
	}
	sample(t, d, "toshell/WebView2/item")
	if e := os.Symlink(outside, filepath.Join(link, "WebView2", "redirect")); e != nil {
		t.Fatal(e)
	}
	if e := cleanProfile(d, true); e != nil {
		t.Fatal(e)
	}
	verify(t, keep, true)
	verify(t, link, false)
}
func TestOnlyEmptyPauseMarkers(t *testing.T) {
	d := t.TempDir()
	name := "toshell-pause-" + strings.Repeat("A", 26)
	marker := filepath.Join(d, name)
	if e := os.Mkdir(marker, 0700); e != nil {
		t.Fatal(e)
	}
	keep := sample(t, d, name+".A-user-file")
	fallback := filepath.Join(d, name+"."+strings.Repeat("a0", 16))
	if err := os.Mkdir(fallback, 0700); err != nil {
		t.Fatal(err)
	}
	other := sample(t, d, name+".12345678-1234-1234-1234-123456789abc/note.txt")
	if e := cleanMarkers(d); e != nil {
		t.Fatal(e)
	}
	verify(t, marker, false)
	verify(t, fallback, false)
	verify(t, keep, true)
	verify(t, other, true)
}

func TestUnexpectedProfileContents(t *testing.T) {
	for _, unexpected := range []string{"toshell/WebView2", "toshell/state.json/project.txt", "toshell/.state-123/note"} {
		d := t.TempDir()
		personal := sample(t, d, unexpected)
		if err := cleanProfile(d, true); err == nil {
			t.Fatalf("异常项目应阻止清理：%s", unexpected)
		}
		verify(t, personal, true)
	}
	if cleanProfile(".", true) == nil || cleanMarkers(".") == nil {
		t.Fatal("不能将工作目录当作用户配置或临时目录")
	}
}
